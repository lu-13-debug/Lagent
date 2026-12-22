import { useCallback, useEffect, useState } from 'react';
import { api } from '../api';
import type { WorkInboxDecisionCard, WorkInboxFailure, WorkInboxItem, WorkInboxList, WorkInboxPreset, WorkInboxRecoverResult, WorkInboxStatus } from '../api';

const TYPE_LABELS: Record<string, string> = {
  approval: '待审批',
  question: 'Agent 提问',
  review: '待验收',
  failure: '执行失败',
  budget: '预算告警'
};
const RISK_LABELS: Record<string, string> = { low: '低风险', medium: '中风险', high: '高风险' };
const ACTION_LABELS: Record<string, string> = { retry: '重试', switch_executor: '换执行器', split: '拆小', degrade: '降级', manual: '转人工', rework: '回派返工', skip: '跳过' };

export function InboxPanel({ notify }: { notify: (text: string, error?: boolean) => void }) {
  const [status, setStatus] = useState<WorkInboxStatus | null>(null);
  const [list, setList] = useState<WorkInboxList | null>(null);
  const [failures, setFailures] = useState<{ items: WorkInboxFailure[]; counts: Record<string, number> } | null>(null);
  const [presets, setPresets] = useState<WorkInboxPreset[]>([]);
  const [type, setType] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [card, setCard] = useState<WorkInboxDecisionCard | null>(null);
  const [recovery, setRecovery] = useState<WorkInboxRecoverResult | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const [nextStatus, nextList, nextFailures, nextPresets] = await Promise.all([
        api.workInbox(),
        api.workInboxItems({ type: type || undefined }),
        api.workInboxFailures(),
        api.workInboxPresets()
      ]);
      setStatus(nextStatus);
      setList(nextList);
      setFailures({ items: nextFailures.items, counts: nextFailures.counts });
      setPresets(nextPresets.presets || []);
      setError('');
    } catch (cause) {
      setError((cause as Error).message);
    }
  }, [type]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => { void load(); }, 15000);
    return () => clearInterval(timer);
  }, [load]);

  const approvedItems = (list?.items || []).filter(item => item.batchApprovable && selected.includes(item.id));

  const toggle = (id: string) => setSelected(previous => previous.includes(id) ? previous.filter(item => item !== id) : [...previous, id]);

  const openCard = async (item: WorkInboxItem) => {
    if (!item.approvalId) return;
    setBusy(`card:${item.id}`);
    try {
      const result = await api.workInboxCard(item.approvalId);
      setCard(result.card);
    } catch (cause) {
      notify((cause as Error).message, true);
    } finally {
      setBusy('');
    }
  };

  const decide = async (item: WorkInboxItem, decision: 'allow_once' | 'deny') => {
    if (!item.approvalId) return;
    setBusy(`decide:${item.id}`);
    try {
      const result = await api.workInboxResolve(item.approvalId, { decision, expectedPayloadHash: item.payloadHash });
      notify(result.idempotent ? '这条审批已处理过，返回原结果。' : decision === 'allow_once' ? '已批准（仅本次）。' : '已拒绝。');
      if (card?.approvalId === item.approvalId) setCard(null);
      await load();
    } catch (cause) {
      notify((cause as Error).message, true);
      await load();
    } finally {
      setBusy('');
    }
  };

  const decideCard = async (decision: 'allow_once' | 'deny') => {
    if (!card) return;
    setBusy(`card-decide:${card.approvalId}`);
    try {
      const result = await api.workInboxResolve(card.approvalId, { decision, expectedPayloadHash: card.payloadHash });
      notify(result.idempotent ? '这条审批已处理过，返回原结果。' : decision === 'allow_once' ? '已批准（仅本次）。' : '已拒绝。');
      setCard(null);
      await load();
    } catch (cause) {
      notify((cause as Error).message, true);
    } finally {
      setBusy('');
    }
  };

  const batchApprove = async () => {
    if (!approvedItems.length) return;
    setBusy('batch');
    try {
      const result = await api.workInboxBatchApprove(approvedItems.map(item => item.approvalId || item.id));
      const rejected = result.results.filter(item => !item.ok);
      notify(rejected.length ? `已批准 ${result.approved} 条，另有 ${rejected.length} 条未通过（命令/高风险需逐项处理）。` : `已批量批准 ${result.approved} 条低风险审批。`, rejected.length > 0);
      setSelected([]);
      await load();
    } catch (cause) {
      notify((cause as Error).message, true);
    } finally {
      setBusy('');
    }
  };

  const suggestRecovery = async (ticketId: string) => {
    setBusy(`recover:${ticketId}`);
    try {
      setRecovery(await api.workInboxRecover(ticketId, {}));
    } catch (cause) {
      notify((cause as Error).message, true);
    } finally {
      setBusy('');
    }
  };

  const confirmRecovery = async () => {
    if (!recovery) return;
    setBusy('recover-confirm');
    try {
      const result = await api.workInboxRecover(recovery.ticketId, { action: recovery.action, confirm: true });
      notify(result.applied ? `已执行「${result.actionLabel}」。` : result.note || `「${result.actionLabel}」需要你手动处理。`, !result.applied);
      setRecovery(result.applied ? null : result);
      await load();
    } catch (cause) {
      notify((cause as Error).message, true);
    } finally {
      setBusy('');
    }
  };

  const applyPreset = async (preset: WorkInboxPreset) => {
    setBusy(`preset:${preset.id}`);
    try {
      const result = await api.workInboxApplyPreset(preset.id);
      notify(`已应用「${preset.name}」预设配置档；${result.restartRequired.length ? `需设置环境变量并重启：${result.restartRequired.map(item => `${item.flag}=${item.desired}`).join('、')}` : '当前环境变量已符合该预设。'}`, result.restartRequired.length > 0);
      await load();
    } catch (cause) {
      notify((cause as Error).message, true);
    } finally {
      setBusy('');
    }
  };

  return (
    <section className="sa-page sa-inbox-page">
      <header className="sa-page-head">
        <div>
          <p className="sa-eyebrow">跨项目注意力</p>
          <h1>需要你</h1>
          <p>审批、Agent 提问、失败与预算告警集中在这里；只对需要你决策的事排序，不重复推送。</p>
        </div>
        <button type="button" className="sa-button" onClick={() => void load()}>刷新</button>
      </header>
      {error && <p className="sa-error-text" role="alert">{error}</p>}
      {status && !status.enabled && <div className="sa-inbox-off">
        <strong>注意力收件箱未开启</strong>
        <p>设置环境变量 <code>LAGENT_INBOX=1</code> 后重启服务即可使用；关闭时审批、工单与配置档的原有行为不变。</p>
      </div>}
      {status?.enabled && <>
        <div className="sa-inbox-toolbar">
          <label className="sa-field sa-inbox-filter"><span>类型</span>
            <select value={type} onChange={event => { setType(event.target.value); setSelected([]); }} aria-label="筛选收件箱类型">
              <option value="">全部</option>
              {Object.entries(TYPE_LABELS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select>
          </label>
          {(list?.counts ? Object.entries(list.counts) : []).map(([kind, count]) => <span className="sa-inbox-chip" key={kind}>{TYPE_LABELS[kind] || kind} {count}</span>)}
          {Boolean(list?.slaBreached) && <span className="sa-inbox-chip sa-inbox-chip-warn">超时升级 {list?.slaBreached}</span>}
          {approvedItems.length > 0 && <button type="button" className="sa-button sa-primary" disabled={busy === 'batch'} onClick={() => void batchApprove()}>{busy === 'batch' ? '批准中…' : `批量批准低风险（${approvedItems.length}）`}</button>}
        </div>
        {card && <section className="sa-inbox-card sa-inbox-decision" aria-label="审批决策卡">
          <header className="sa-inbox-card-head">
            <div><h2>{card.title}</h2><p>{card.summary}</p></div>
            <button type="button" className="sa-icon" aria-label="关闭决策卡" onClick={() => setCard(null)}>×</button>
          </header>
          <dl className="sa-inbox-dl">
            <dt>改了什么</dt><dd>{card.whatChanged || '无代码差异'}</dd>
            {card.command && <><dt>命令</dt><dd><code>{card.command}</code></dd></>}
            {card.files.length > 0 && <><dt>影响文件</dt><dd>{card.files.join('、')}</dd></>}
            <dt>影响</dt><dd>{card.impact}</dd>
            <dt>可逆</dt><dd>{card.reversible ? '可撤回或重试恢复' : card.reversibleNote}</dd>
            <dt>预计花费</dt><dd>{card.estimatedCostUsd === null ? '未估算' : `约 $${card.estimatedCostUsd.toFixed(4)}`}</dd>
            <dt>风险</dt><dd>{RISK_LABELS[card.risk] || card.risk}</dd>
          </dl>
          {card.history.length > 0 && <div className="sa-inbox-history">
            <span>同类历史</span>
            <ul>{card.history.map(item => <li key={item.id}>{item.title} · {item.decision === 'deny' ? '已拒绝' : item.decision === 'allow_once' ? '已批准' : item.status}</li>)}</ul>
          </div>}
          <div className="sa-inbox-actions">
            <button type="button" className="sa-button sa-primary" disabled={busy === 'card-decide' || card.status !== 'pending'} onClick={() => void decideCard('allow_once')}>批准（仅本次）</button>
            <button type="button" className="sa-button sa-danger" disabled={busy === 'card-decide' || card.status !== 'pending'} onClick={() => void decideCard('deny')}>拒绝</button>
          </div>
        </section>}

        <section className="sa-inbox-card" aria-label="需要你处理的事项">
          {!list?.items.length ? <p className="sa-inbox-empty">目前没有需要你处理的事项。</p> : <div className="sa-inbox-list">{list.items.map(item => <article className={`sa-inbox-item sa-inbox-${item.type}${item.escalated ? ' is-escalated' : ''}`} key={`${item.type}:${item.id}`}>
            <div className="sa-inbox-item-head">
              {item.type === 'approval' && item.batchApprovable && <input type="checkbox" checked={selected.includes(item.id)} onChange={() => toggle(item.id)} aria-label={`选择 ${item.title}`} />}
              <span className="sa-inbox-type">{TYPE_LABELS[item.type] || item.type}</span>
              {item.risk && <span className={`sa-inbox-risk sa-risk-${item.risk}`}>{RISK_LABELS[item.risk] || item.risk}</span>}
              {item.escalated && <span className="sa-inbox-chip sa-inbox-chip-warn">超时升级</span>}
              {item.priority >= 90 && !item.escalated && <span className="sa-inbox-chip">高优先</span>}
              <strong className="sa-inbox-title">{item.title}</strong>
            </div>
            {item.summary && <p className="sa-inbox-summary">{item.summary}</p>}
            <div className="sa-inbox-item-foot">
              <span>{item.categoryLabel ? `${item.categoryLabel} · 建议${ACTION_LABELS[item.defaultAction || ''] || item.defaultAction}` : item.approvalKind || ''}</span>
              {item.approvalId && <>
                <button type="button" className="sa-link" onClick={() => void openCard(item)} disabled={busy === `card:${item.id}`}>决策卡</button>
                <button type="button" className="sa-button sa-primary" onClick={() => void decide(item, 'allow_once')} disabled={Boolean(busy)}>批准</button>
                <button type="button" className="sa-button" onClick={() => void decide(item, 'deny')} disabled={Boolean(busy)}>拒绝</button>
              </>}
              {(item.type === 'failure' || item.type === 'budget') && item.ticketId && <button type="button" className="sa-link" onClick={() => void suggestRecovery(item.ticketId!)} disabled={busy === `recover:${item.ticketId}`}>恢复建议</button>}
            </div>
            {item.isCommand && item.type === 'approval' && <p className="sa-inline-note">命令类审批不支持批量批准，需逐项处理。</p>}
          </article>)}</div>}
        </section>

        <section className="sa-inbox-card" aria-label="失败诊断与局部恢复">
          <header className="sa-inbox-card-head"><div><h2>失败诊断</h2><p>按原因自动分类并给出保守的恢复建议；自动动作默认关闭，需要你确认。</p></div></header>
          {recovery && <div className="sa-inbox-recovery">
            <p><strong>建议：{recovery.actionLabel}</strong>（{recovery.category}）</p>
            {recovery.classification && <p className="sa-inline-note">{recovery.classification.label}：{recovery.classification.hint}</p>}
            {recovery.note && <p className="sa-inline-note">{recovery.note}</p>}
            {['retry', 'rework'].includes(recovery.action) && !recovery.applied && <div className="sa-inbox-actions">
              <button type="button" className="sa-button sa-primary" disabled={busy === 'recover-confirm'} onClick={() => void confirmRecovery()}>确认执行「{recovery.actionLabel}」</button>
              <button type="button" className="sa-button" onClick={() => setRecovery(null)}>关闭</button>
            </div>}
            {recovery.action === 'switch_executor' && !recovery.applied && <p className="sa-inline-note">换执行器请在工单详情里使用「换 Agent 重试」，并选择目标 Agent。</p>}
          </div>}
          {!failures?.items.length ? <p className="sa-inbox-empty">没有失败工单。</p> : <div className="sa-inbox-list">{failures.items.map(item => <article className="sa-inbox-item" key={item.ticketId}>
            <div className="sa-inbox-item-head"><span className="sa-inbox-type">{item.label}</span><strong className="sa-inbox-title">{item.title}</strong></div>
            <p className="sa-inbox-summary">{item.message || item.hint}</p>
            <div className="sa-inbox-item-foot">
              <span>建议{ACTION_LABELS[item.defaultAction] || item.defaultAction} · {item.code || '未归类'}</span>
              <button type="button" className="sa-link" onClick={() => void suggestRecovery(item.ticketId)} disabled={busy === `recover:${item.ticketId}`}>恢复建议</button>
            </div>
          </article>)}</div>}
        </section>

        <section className="sa-inbox-card" aria-label="一键预设">
          <header className="sa-inbox-card-head"><div><h2>一键预设</h2><p>写入命名配置档并立即应用；环境开关需按提示设置后重启才生效。</p></div></header>
          <div className="sa-inbox-presets">{presets.map(preset => <article className="sa-inbox-preset" key={preset.id}>
            <h3>{preset.name}</h3>
            <p>{preset.description}</p>
            {preset.restartRequired.length > 0 && <p className="sa-inline-note">需设置：{preset.restartRequired.map(item => `${item.flag}=${item.desired}`).join('、')}</p>}
            <button type="button" className="sa-button" disabled={Boolean(busy)} onClick={() => void applyPreset(preset)}>{busy === `preset:${preset.id}` ? '应用中…' : '应用预设'}</button>
          </article>)}</div>
        </section>
      </>}
    </section>
  );
}
