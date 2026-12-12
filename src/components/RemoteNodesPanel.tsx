import { useEffect, useMemo, useState } from 'react';
import { KeyRound, Monitor, RefreshCw } from 'lucide-react';
import { api } from '../api';
import type { WorkEnvironment, WorkNode, WorkPairingCode, WorkProject } from '../superagent';
import { AsyncRegion } from './AsyncRegion';

type Notify = (message: string, isError?: boolean) => void;

const shortId = (value: string) => value.length <= 8 ? value : value.slice(0, 8);

// P1-4：第二台电脑。节点在那边运行 desktop/node-host.mjs，注册后它的 CLI 会出现在执行器里；
// 项目可以绑定该节点上的目录，任务派发时自动换成那台电脑的路径。
export function RemoteNodesPanel({ notify, projects, onChanged }: { notify: Notify; projects: WorkProject[]; onChanged: () => void }) {
  const [nodes, setNodes] = useState<WorkNode[]>([]);
  const [environments, setEnvironments] = useState<WorkEnvironment[]>([]);
  const [environmentId, setEnvironmentId] = useState('local');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [pairing, setPairing] = useState<WorkPairingCode | null>(null);
  const [pairingBusy, setPairingBusy] = useState(false);
  const [mode, setMode] = useState<'import' | 'bind'>('import');
  const [nodeId, setNodeId] = useState('');
  const [projectId, setProjectId] = useState('');
  const [remotePath, setRemotePath] = useState('');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);

  const bound = useMemo(() => projects.filter(project => project.nodeId), [projects]);
  const selectedProject = projects.find(project => project.id === projectId);
  const selectedEnvironment = environments.find(item => item.id === environmentId);

  const load = async () => {
    setLoading(true);
    setLoadError('');
    try {
      const [result, environmentResult] = await Promise.all([
        api.workNodes(),
        api.workEnvironments().catch(() => ({ defaultEnvironmentId: 'local', environments: [] as WorkEnvironment[] }))
      ]);
      setNodes(result.nodes);
      setEnvironments(environmentResult.environments);
      setEnvironmentId(previous => environmentResult.environments.some(item => item.id === previous) ? previous : environmentResult.defaultEnvironmentId);
      setNodeId(previous => previous || result.nodes[0]?.nodeId || '');
    } catch (error) {
      const message = error instanceof Error ? error.message : '读取第二台电脑失败';
      setLoadError(message);
      notify(message, true);
    } finally { setLoading(false); }
  };

  useEffect(() => {
    void load();
    // 只在挂载时拉一次；之后用「刷新」或配对后重载。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const createPairing = async () => {
    setPairingBusy(true);
    try {
      setPairing(await api.workNodePair());
    } catch (error) { notify(error instanceof Error ? error.message : '生成配对码失败', true); }
    finally { setPairingBusy(false); }
  };

  const copyCode = async () => {
    if (!pairing) return;
    try { await navigator.clipboard.writeText(pairing.code); notify('配对码已复制'); }
    catch { notify('浏览器不允许自动复制，请手动选中配对码', true); }
  };

  const submit = async () => {
    if (!nodeId) { notify('请先连接一台远程电脑', true); return; }
    if (!remotePath.trim()) { notify('请填写那台电脑上的项目绝对路径', true); return; }
    if (mode === 'bind' && !projectId) { notify('请选择要绑定的项目', true); return; }
    setBusy(true);
    try {
      let created = true;
      if (mode === 'import') {
        const result = await api.workImportRemoteProject(nodeId, remotePath.trim(), name.trim() || undefined);
        created = result.created;
      } else {
        await api.workProjectBindRemote(projectId, { nodeId, path: remotePath.trim() });
      }
      notify(!created ? '该项目已在列表里' : mode === 'import' ? '远程项目已导入' : '项目已绑定到第二台电脑');
      setRemotePath('');
      setName('');
      onChanged();
    } catch (error) { notify(error instanceof Error ? error.message : '操作失败', true); }
    finally { setBusy(false); }
  };

  const unbind = async (project: WorkProject) => {
    setBusy(true);
    try {
      await api.workProjectUnbindRemote(project.id);
      notify('已解除远程绑定，派发回到本机路径');
      onChanged();
    } catch (error) { notify(error instanceof Error ? error.message : '解除绑定失败', true); }
    finally { setBusy(false); }
  };

  return <article className="sa-card sa-connector-card">
    <h2><Monitor size={16} />第二台电脑</h2>
    <p>在那台电脑运行 <code>node desktop/node-host.mjs</code>，用配对码接入；只有它声明过的目录才会接单。</p>
    <div className="sa-settings-actions">
      <button type="button" className="sa-button" onClick={() => void load()} disabled={loading}>{loading ? <RefreshCw size={14} className="sa-spin" /> : <RefreshCw size={14} />}刷新节点</button>
      <button type="button" className="sa-button" onClick={() => void createPairing()} disabled={pairingBusy}><KeyRound size={14} />{pairingBusy ? '生成中…' : '生成配对码'}</button>
    </div>
    {environments.length > 0 && <div className="sa-connector-repos sa-env-picker">
      <div className="sa-connector-repos-head"><strong>运行环境</strong><em>本机与远程节点共用一份能力状态；任务只会派给在线环境。</em></div>
      <div className="sa-policy-budgets">
        <label>环境<select value={environmentId} onChange={event => setEnvironmentId(event.target.value)}>
          {environments.map(item => <option key={item.id} value={item.id}>{item.name}{item.online ? '' : '（离线）'}</option>)}
        </select></label>
      </div>
      {selectedEnvironment && <p className="sa-inline-note sa-env-status">
        <span className={`sa-node-dot${selectedEnvironment.online ? ' is-online' : ''}`} aria-hidden="true" />
        {selectedEnvironment.online ? '在线' : '离线'} · {selectedEnvironment.capabilities.executorsAvailable} 个执行器 · {selectedEnvironment.projects} 个项目
        {selectedEnvironment.capabilities.workspaces?.length ? ` · ${selectedEnvironment.capabilities.workspaces.length} 个允许目录` : ''}
        {selectedEnvironment.capabilities.executors.length ? ` · ${selectedEnvironment.capabilities.executors.map(item => item.name).join('、')}` : ''}
      </p>}
    </div>}
    {pairing && <div className="sa-connector-repos">
      <div className="sa-connector-repos-head"><strong>配对码 <code>{pairing.code}</code></strong><em>{new Date(pairing.expiresAt).toLocaleString('zh-CN')} 前有效，最多使用 {pairing.maxUses} 次。</em></div>
      <p className="sa-inline-note">在第二台电脑上设置 <code>LAGENT_NODE_PAIRING_CODE={pairing.code}</code>，或写入节点状态目录的 <code>pairing-code.txt</code>；注册成功后会自动删除文件。</p>
      <div className="sa-settings-actions"><button type="button" className="sa-button" onClick={() => void copyCode()}>复制配对码</button></div>
    </div>}
    <div className="sa-connector-repos">
      <div className="sa-connector-repos-head"><strong>已连接的电脑</strong><em>90 秒没有心跳视为离线；离线期间排队的任务会保留 5 分钟。</em></div>
      <AsyncRegion loading={loading && !nodes.length} error={loadError} empty={!nodes.length} loadingText="正在读取已连接的电脑…" emptyText="还没有第二台电脑接入。先生成配对码，再到那台电脑上启动节点。" onRetry={() => void load()}>
        {nodes.map(node => <div className="sa-connector-repo-row sa-remote-node-row" key={node.nodeId}>
          <span className={`sa-node-dot${node.online ? ' is-online' : ''}`} aria-hidden="true" />
          <div>
            <strong>{shortId(node.nodeId)}</strong>
            <span className="sa-inline-note">{node.online ? '在线' : '离线'} · {node.agents.map(agent => agent.name).join('、') || '未检测到 CLI'}</span>
            {node.workspaces.length > 0 && <span className="sa-inline-note">允许目录：{node.workspaces.join('、')}</span>}
          </div>
        </div>)}
      </AsyncRegion>
    </div>
    <div className="sa-connector-repos">
      <div className="sa-connector-repos-head"><strong>项目与远程目录</strong><em>派给这台电脑时，工作目录换成下面填写的路径。</em></div>
      <div className="sa-settings-actions">
        <button type="button" className={`sa-button${mode === 'import' ? ' sa-primary' : ''}`} onClick={() => setMode('import')}>导入远程项目</button>
        <button type="button" className={`sa-button${mode === 'bind' ? ' sa-primary' : ''}`} onClick={() => setMode('bind')}>绑定现有项目</button>
      </div>
      <div className="sa-policy-budgets">
        <label>电脑<select value={nodeId} onChange={event => setNodeId(event.target.value)}>
          {!nodes.length && <option value="">暂无节点</option>}
          {nodes.map(node => <option key={node.nodeId} value={node.nodeId}>{shortId(node.nodeId)}{node.online ? '（在线）' : '（离线）'}</option>)}
        </select></label>
        {mode === 'bind' && <label>项目<select value={projectId} onChange={event => {
          const next = event.target.value;
          setProjectId(next);
          const project = projects.find(item => item.id === next);
          setRemotePath(project?.nodePath || (project?.remote ? project?.path : '') || '');
        }}>
          <option value="">选择项目…</option>
          {projects.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
        </select></label>}
        {mode === 'import' && <label>名称（可选）<input value={name} placeholder="默认用目录名" onChange={event => setName(event.target.value)} /></label>}
      </div>
      <label className="sa-connector-profile-field">那台电脑上的绝对路径
        <input value={remotePath} placeholder="例如 D:\\work\\project" onChange={event => setRemotePath(event.target.value)} />
      </label>
      <div className="sa-settings-actions"><button type="button" className="sa-button sa-primary" disabled={busy || !nodes.length} onClick={() => void submit()}>{busy ? '处理中…' : mode === 'import' ? '导入到项目列表' : '保存绑定'}</button></div>
      {bound.length > 0 && <div className="sa-connector-repos">
        <div className="sa-connector-repos-head"><strong>已绑定项目</strong><em>远程导入的项目不能解除绑定，只能删除后重新导入。</em></div>
        {bound.map(project => <div className="sa-connector-repo-row sa-remote-bound-row" key={project.id}>
          <span><strong>{project.name}</strong><em className="sa-inline-note">{shortId(project.nodeId || '')} · {project.nodePath || project.path}</em></span>
          {!project.remote && <button type="button" className="sa-link" disabled={busy} onClick={() => void unbind(project)}>解除绑定</button>}
        </div>)}
      </div>}
      {selectedProject?.remote && <p className="sa-inline-note">这是远程导入的项目；浏览器预览文件需要在那台电脑上打开。</p>}
    </div>
  </article>;
}