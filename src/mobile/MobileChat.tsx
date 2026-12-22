import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle, ArrowLeft, Check, ChevronRight, History, Menu, Mic, MoreHorizontal,
  Paperclip, RefreshCw, Send, SlidersHorizontal, Terminal, UserRound
} from 'lucide-react';
import { mobileApi, MobileApiError } from './mobile-api';
import { MobileCommand } from './MobileCommand';
import { AttachmentSheet, MobileAttachmentStrip, attachmentsMatchProject, useMobileAttachments } from './AttachmentSheet';
import { useUiFlag } from '../ui-flags';
import { MobileThinking } from './MobileThinking';
import { MobileMarkdown } from './MobileMarkdown';
import {
  assistantReport, collaboratorEfforts, conversationTitle, conversationWorkspace, lagentEfforts,
  mergeActivity, removeEffort, sanitizeEfforts, sanitizeSettings, setEffort, thinkingGroups, ticketIdsOfTurn,
  type ThinkingGroup
} from './mobile-chat-model';
import { effortLabel, isAgentKind } from './display';
import { dateKicker, relativeTime } from './mobile-format';
import { primaryNeedOption, type NeedItem, type NeedOption } from './needs-model';
import { mobileDraftKey, setDraftEntry } from '../composer-draft';
import { flushOfflineQueue, queueOfflineCapture, readOfflineQueue } from './mobile-offline';
import { ConfirmSheet, PromptSheet, Sheet, Skeleton } from './components/MobileUi';
import type {
  MobileAgent, MobileBootstrap, MobileChatSettings, MobileConversation, MobileEfforts, MobileEvent,
  MobileModelProfile, MobileProject, MobileReport, MobileThinkingStep, MobileTicketState, MobileTurn
} from './types';

const SETTINGS_KEY = (id: string) => `lagent:mobile:chatmodel:v1:${id}`;
const LAST_KEY = 'lagent:mobile:chatmodel:last:v1';
const PROJECT_KEY = 'lagent:mobile:newproject:v1';
const DRAFTS_KEY = 'lagent:mobile:drafts:v1';
const MAX_LENGTH = 3000;

function readJson<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) as T : null;
  } catch { return null; }
}
function writeJson(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* 存储不可用时只保留本次会话。 */ }
}

function mergeTurns(existing: MobileTurn[], incoming: MobileTurn[]): MobileTurn[] {
  const map = new Map(existing.map(turn => [turn.id, turn]));
  for (const turn of incoming) map.set(turn.id, turn);
  return [...map.values()].sort((left, right) => left.index - right.index);
}

type StoredModel = { profileId?: string; effort?: string; efforts?: MobileEfforts };

const HOME_TEMPLATES = [
  { label: '修 Bug', prompt: '帮我定位并修复一个 Bug' },
  { label: '写测试', prompt: '为这段代码补充测试' },
  { label: '做 PPT', prompt: '帮我做一份 PPT' },
  { label: '调研', prompt: '帮我调研一个主题' },
  { label: '代码评审', prompt: '帮我评审这段代码' }
];

export function MobileChat({
  token, bootstrap, event, refreshKey, initialConversationId, presetAgentId, onPresetConsumed,
  onConversationChange, chatRequest, onProjectChange, online, pendingNeeds, onResolveNeed, onOpenNeeds,
  onOpenMe, onOpenDrawer, onOpenHistory, onOpenTicket, onToast, onUnauthorized, onReload, onActiveChange
}: {
  token: string;
  bootstrap: MobileBootstrap | null;
  event: MobileEvent | null;
  refreshKey: number;
  initialConversationId?: string;
  presetAgentId?: string;
  onPresetConsumed?: () => void;
  onConversationChange?: (id: string) => void;
  chatRequest?: { id: number; projectId?: string } | null;
  onProjectChange?: (id: string) => void;
  online: boolean;
  pendingNeeds: NeedItem[];
  onResolveNeed: (need: NeedItem, option: NeedOption) => Promise<void>;
  onOpenNeeds: () => void;
  onOpenMe: () => void;
  onOpenDrawer: () => void;
  onOpenHistory: () => void;
  onOpenTicket: (id: string) => void;
  onToast: (message: string, error?: boolean) => void;
  onUnauthorized: () => void;
  onReload: () => void;
  onActiveChange?: (active: boolean) => void;
}) {
  const [activeId, setActiveId] = useState(initialConversationId || '');
  const [conversation, setConversation] = useState<MobileConversation | null>(null);
  const [ticketStates, setTicketStates] = useState<Record<string, MobileTicketState>>({});
  const [liveSteps, setLiveSteps] = useState<Record<string, MobileThinkingStep[]>>({});
  const [chatMenu, setChatMenu] = useState(false);
  const [sheet, setSheet] = useState<'' | 'model' | 'agents' | 'project' | 'settings'>('');
  const [tools, setTools] = useState(false);
  const [renameTarget, setRenameTarget] = useState<{ id: string; title: string } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<string>('');
  const [resolvingNeed, setResolvingNeed] = useState('');
  const [drafts, setDrafts] = useState<Record<string, string>>(() => {
    const stored = readJson<Record<string, string>>(DRAFTS_KEY);
    return stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
  });
  const [mode, setMode] = useState<'auto' | 'multi'>('auto');
  const [collaborators, setCollaborators] = useState<string[]>([]);
  const [efforts, setEfforts] = useState<MobileEfforts>({});
  const [settings, setSettings] = useState<MobileChatSettings | null>(null);
  const [projectId, setProjectId] = useState('');
  // 草稿按「会话 / 新会话+工作区」分桶并写入 localStorage：切换会话、进历史、切 tab 或重挂载都不丢。
  const draftsRef = useRef(drafts);
  draftsRef.current = drafts;
  const draftKey = mobileDraftKey(activeId, projectId);
  const draft = drafts[draftKey] || '';
  const setDraft = (value: string) => {
    const next = setDraftEntry(draftsRef.current, draftKey, value);
    if (next === draftsRef.current) return;
    draftsRef.current = next;
    setDrafts(next);
    writeJson(DRAFTS_KEY, next);
  };
  const [models, setModels] = useState<MobileModelProfile[]>([]);
  const [defaultProfileId, setDefaultProfileId] = useState<string | null>(null);
  const [modelNotice, setModelNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [acting, setActing] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [fullText, setFullText] = useState<Record<string, string>>({});
  const clientRequestId = useRef('');
  const lastLoaded = useRef('');
  const loadedTickets = useRef(new Set<string>());
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const voiceRef = useRef<{ stop: () => void } | null>(null);
  const [listening, setListening] = useState(false);
  const [offlineCount, setOfflineCount] = useState(() => readOfflineQueue().length);
  const voiceSupported = typeof window !== 'undefined' && Boolean(
    (window as unknown as { SpeechRecognition?: unknown; webkitSpeechRecognition?: unknown }).SpeechRecognition
    || (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition
  );
  const landing = !activeId && !conversation && !loading;

  useEffect(() => { onActiveChange?.(!landing); }, [landing, onActiveChange]);

  // 键盘弹起时把壳收缩到 visualViewport 高度，并让底栏让位。
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    const root = document.documentElement;
    const update = () => {
      root.style.setProperty('--mob-vv-height', `${Math.round(viewport.height)}px`);
      root.classList.toggle('mob-keyboard-open', viewport.height < window.innerHeight - 120);
    };
    update();
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    return () => {
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
      root.classList.remove('mob-keyboard-open');
      root.style.removeProperty('--mob-vv-height');
    };
  }, []);

  // 离线速记队列：联网时尝试同步到服务端（功能由服务端开关控制，未开启时只保留在本机）。
  useEffect(() => {
    let alive = true;
    const sync = async (announce: boolean) => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      const result = await flushOfflineQueue(token);
      if (!alive) return;
      setOfflineCount(result.pending);
      if (announce && result.synced > 0) onToast(`已同步 ${result.synced} 条离线速记`);
    };
    void sync(false);
    const onOnline = () => { void sync(true); };
    window.addEventListener('online', onOnline);
    return () => { alive = false; window.removeEventListener('online', onOnline); };
  }, [token, onToast]);

  // 附件按当前会话/工作文件夹分桶；切换会话或项目时清空，避免把 A 项目的文件发到 B 项目。
  const attachmentsEnabled = useUiFlag('attachments');
  const attachmentProjectId = conversation?.projectId || projectId || '';
  const attachments = useMobileAttachments({ token, projectId: attachmentProjectId, onToast });
  const [attachOpen, setAttachOpen] = useState(false);
  const holdAttachments = useRef(false);
  const lastAttachmentProject = useRef(attachmentProjectId);
  useEffect(() => {
    const projectChanged = lastAttachmentProject.current !== attachmentProjectId;
    lastAttachmentProject.current = attachmentProjectId;
    if (!projectChanged && holdAttachments.current) { holdAttachments.current = false; return; }
    holdAttachments.current = false;
    attachments.clear();
    setAttachOpen(false);
  }, [activeId, attachmentProjectId]);

  const agents = bootstrap?.agents || [];
  const projects = bootstrap?.projects || [];
  const agentNames = useMemo(() => Object.fromEntries(agents.map(agent => [agent.id, agent.name])), [agents]);

  useEffect(() => {
    const storedProject = readJson<string>(PROJECT_KEY);
    if (typeof storedProject === 'string' && storedProject) setProjectId(storedProject);
    const stored = readJson<StoredModel>(LAST_KEY);
    if (stored) { setSettings(sanitizeSettings(stored)); setEfforts(stored.efforts || {}); }
  }, []);

  useEffect(() => {
    if (sheet !== 'model' || models.length) return;
    let alive = true;
    mobileApi.models(token)
      .then(result => { if (!alive) return; setModels(result.profiles); setDefaultProfileId(result.defaultProfileId); })
      .catch(cause => { if (alive) onToast((cause as Error).message); });
    return () => { alive = false; };
  }, [sheet, models.length, token, onToast]);

  const applyStored = useCallback((id: string, next: MobileConversation | null) => {
    const stored = (id ? readJson<StoredModel>(SETTINGS_KEY(id)) : null) || readJson<StoredModel>(LAST_KEY);
    const nextSettings = sanitizeSettings(stored);
    if (nextSettings?.profileId && models.length) {
      const profile = models.find(item => item.id === nextSettings.profileId);
      if (!profile || !profile.available) {
        setSettings(nextSettings.effort ? { effort: nextSettings.effort } : null);
        setModelNotice('原模型不可用，已改用默认模型');
      } else setSettings(nextSettings);
    } else setSettings(nextSettings);
    setEfforts(stored?.efforts || {});
    if (!next) return;
    const last = next.turns[next.turns.length - 1];
    if (!last) return;
    if (last.mode === 'multi' || (last.agentIds || []).some(agentId => agentId !== 'model')) {
      setMode('multi');
      setCollaborators((last.agentIds || []).filter(agentId => agentId !== 'model').slice(0, 3));
    } else setMode('auto');
  }, [models]);

  const loadConversation = useCallback(async (id: string, options: { append?: boolean } = {}) => {
    if (!id) return;
    if (options.append) setLoadingMore(true); else setLoading(true);
    try {
      const result = await mobileApi.conversation(token, id, options.append && conversation?.nextBefore !== null
        ? { limit: 30, before: conversation?.nextBefore }
        : { limit: 30 });
      setConversation(previous => previous && previous.id === id
        ? {
          ...result.conversation,
          turns: options.append ? mergeTurns(previous.turns, result.conversation.turns) : mergeTurns(result.conversation.turns, previous.turns.filter(turn => !result.conversation.turns.some(fresh => fresh.id === turn.id))),
          hasMore: result.conversation.hasMore,
          nextBefore: result.conversation.nextBefore
        }
        : result.conversation);
      if (lastLoaded.current !== id) {
        lastLoaded.current = id;
        applyStored(id, result.conversation);
        if (result.conversation.projectId) setProjectId(result.conversation.projectId);
      }
      setError('');
    } catch (cause) {
      if (cause instanceof MobileApiError && cause.status === 401) { onUnauthorized(); return; }
      if (cause instanceof MobileApiError && cause.status === 404) {
        onToast('会话已不存在');
        setActiveId(''); setConversation(null);
        return;
      }
      setError((cause as Error).message);
    } finally {
      setLoading(false); setLoadingMore(false);
    }
  }, [applyStored, conversation?.nextBefore, onToast, onUnauthorized, token]);

  // 深链 ?conversation= 打开指定会话；当前会话变化时交回上层写地址栏。
  useEffect(() => {
    if (initialConversationId !== undefined && initialConversationId !== activeId) setActiveId(initialConversationId);
  }, [initialConversationId]);
  useEffect(() => { onConversationChange?.(activeId); }, [activeId, onConversationChange]);

  // 从 Agents 详情「用它开始」回到工作台：新会话并预选该 Agent。
  useEffect(() => {
    if (!presetAgentId) return;
    setMode('multi');
    setCollaborators([presetAgentId]);
    setActiveId(''); setConversation(null); setTicketStates({}); setLiveSteps({});
    setError('');
    lastLoaded.current = '';
    window.requestAnimationFrame(() => inputRef.current?.focus());
    onPresetConsumed?.();
  }, [presetAgentId, onPresetConsumed]);

  // 抽屉「新对话 / 切换工作区」：清空当前会话，必要时切换新会话的工作文件夹。
  const lastChatRequest = useRef(0);
  useEffect(() => {
    if (!chatRequest || chatRequest.id === lastChatRequest.current) return;
    lastChatRequest.current = chatRequest.id;
    setActiveId(''); setConversation(null); setTicketStates({}); setLiveSteps({});
    setError('');
    lastLoaded.current = '';
    if (chatRequest.projectId !== undefined) {
      setProjectId(chatRequest.projectId);
      writeJson(PROJECT_KEY, chatRequest.projectId);
    }
  }, [chatRequest]);

  useEffect(() => { onProjectChange?.(projectId); }, [projectId, onProjectChange]);

  useEffect(() => {
    if (!activeId) { setConversation(null); setTicketStates({}); setLiveSteps({}); loadedTickets.current.clear(); return; }
    void loadConversation(activeId); /* eslint-disable-next-line react-hooks/exhaustive-deps */
  }, [activeId]);

  useEffect(() => {
    if (!activeId || lastLoaded.current !== activeId) return;
    void loadConversation(activeId); /* eslint-disable-next-line react-hooks/exhaustive-deps */
  }, [refreshKey]);

  // 只拉最近 12 个 ticket 详情，避免一次打满限流；其余在展开时再取。
  const visibleTicketIds = useMemo(() => {
    const ids: string[] = [];
    for (const turn of conversation?.turns || []) {
      for (const id of ticketIdsOfTurn(turn)) if (!ids.includes(id)) ids.push(id);
    }
    return ids.slice(-12);
  }, [conversation]);
  const ticketKey = visibleTicketIds.join(',');

  useEffect(() => {
    if (!ticketKey) return;
    let alive = true;
    const missing = visibleTicketIds.filter(id => !loadedTickets.current.has(id));
    if (!missing.length) return;
    void Promise.all(missing.map(id => mobileApi.ticket(token, id)
      .then(detail => [id, detail] as const)
      .catch(() => null)))
      .then(entries => {
        if (!alive) return;
        setTicketStates(previous => {
          const next = { ...previous };
          for (const entry of entries) {
            if (!entry) continue;
            loadedTickets.current.add(entry[0]);
            next[entry[0]] = { ticket: entry[1].ticket, activity: entry[1].activity || [], reports: entry[1].reports || [] };
          }
          return next;
        });
      });
    return () => { alive = false; };
  }, [ticketKey, refreshKey, token]);

  useEffect(() => {
    const ticketId = event?.ticketId;
    const steps = event?.payload?.activity;
    if (!ticketId || !Array.isArray(steps)) return;
    if (!visibleTicketIds.includes(ticketId)) return;
    setLiveSteps(previous => ({
      ...previous,
      [ticketId]: mergeActivity(previous[ticketId] || [], steps.map(step => ({ ...step, ticketId })))
    }));
  }, [event, visibleTicketIds]);

  const persist = (nextSettings: MobileChatSettings | null, nextEfforts: MobileEfforts) => {
    const body: StoredModel = { ...(nextSettings || {}), efforts: nextEfforts };
    writeJson(LAST_KEY, body);
    if (activeId) writeJson(SETTINGS_KEY(activeId), body);
  };

  const chooseProfile = (profileId: string) => {
    const profile = models.find(item => item.id === profileId);
    const supported = lagentEfforts(profile);
    const effort = settings?.effort && supported.includes(settings.effort) ? settings.effort : 'default';
    const next: MobileChatSettings = { ...(profileId ? { profileId } : {}), ...(effort !== 'default' ? { effort } : {}) };
    setSettings(Object.keys(next).length ? next : null);
    setModelNotice('');
    persist(Object.keys(next).length ? next : null, efforts);
  };

  const chooseLagentEffort = (effort: string) => {
    const next: MobileChatSettings = { ...(settings || {}), ...(effort === 'default' ? {} : { effort }) };
    if (effort === 'default') delete next.effort;
    setSettings(Object.keys(next).length ? next : null);
    persist(Object.keys(next).length ? next : null, efforts);
  };

  const chooseProject = (id: string) => {
    setProjectId(id);
    writeJson(PROJECT_KEY, id);
    setSheet('');
  };

  const toggleAgent = (id: string) => {
    if (collaborators.includes(id)) {
      const next = collaborators.filter(item => item !== id);
      setCollaborators(next);
      setEfforts(previous => removeEffort(previous, id));
      return;
    }
    if (collaborators.length >= 3) { onToast('最多选择 3 个协作 Agent'); return; }
    setCollaborators([...collaborators, id]);
    setEfforts(previous => setEffort(previous, id, 'default'));
  };

  const chooseAgentEffort = (id: string, effort: string) => {
    setEfforts(previous => setEffort(previous, id, effort));
    persist(settings, setEffort(efforts, id, effort));
  };

  const toggleVoice = () => {
    const speechWindow = window as unknown as {
      SpeechRecognition?: new () => {
        lang: string; interimResults: boolean; continuous: boolean;
        onresult: (event: { results: ArrayLike<ArrayLike<{ transcript?: string }>> }) => void;
        onerror: () => void; onend: () => void; start: () => void; stop: () => void;
      };
      webkitSpeechRecognition?: new () => {
        lang: string; interimResults: boolean; continuous: boolean;
        onresult: (event: { results: ArrayLike<ArrayLike<{ transcript?: string }>> }) => void;
        onerror: () => void; onend: () => void; start: () => void; stop: () => void;
      };
    };
    const Recognition = speechWindow.SpeechRecognition || speechWindow.webkitSpeechRecognition;
    if (!Recognition) { onToast('当前浏览器不支持语音输入'); return; }
    if (listening) { try { voiceRef.current?.stop(); } catch { /* 忽略停止失败。 */ } setListening(false); return; }
    try {
      const recognition = new Recognition();
      recognition.lang = 'zh-CN'; recognition.interimResults = false; recognition.continuous = false;
      recognition.onresult = event => {
        const transcript = Array.from({ length: event.results.length }, (_, index) =>
          Array.from(event.results[index] || []).map(item => item?.transcript || '').join('')).join('').trim();
        if (!transcript) return;
        const current = draftsRef.current[draftKey] || '';
        setDraft(`${current}${current ? ' ' : ''}${transcript}`.slice(0, MAX_LENGTH));
      };
      recognition.onerror = () => { setListening(false); onToast('语音输入不可用，请检查麦克风权限'); };
      recognition.onend = () => { setListening(false); voiceRef.current = null; };
      voiceRef.current = recognition;
      recognition.start();
      setListening(true);
      onToast('正在听写，说完后会自动填入输入框');
    } catch { setListening(false); onToast('无法启动语音输入'); }
  };

  const send = async () => {
    const text = draft.trim();
    if (!text || busy) return;
    if (text.length > MAX_LENGTH) { setError(`消息不能超过 ${MAX_LENGTH} 字`); return; }
    if (attachmentsEnabled && attachments.pendingCount > 0) { setError('还有附件没上传完成，请重试或移除后再发送'); return; }
    if (attachmentsEnabled && attachments.items.length && !attachmentsMatchProject(attachments.items, attachmentProjectId)) {
      setError('附件是在另一个工作文件夹下添加的，请移除后重新选择'); return;
    }
    const attachmentIds = attachmentsEnabled ? attachments.readyIds : [];
    if (mode === 'multi' && collaborators.length === 0) { setError('多 Agent 模式至少选择一个协作 Agent'); return; }
    if (bootstrap?.lagent && !bootstrap.lagent.ready) { setError('Lagent 尚未配置模型，请到电脑端设置'); return; }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      const saved = queueOfflineCapture({ type: 'note', text, projectId: projectId || conversation?.projectId || '' });
      if (saved) {
        setDraft('');
        setOfflineCount(readOfflineQueue().length);
        onToast('当前离线，已存为离线速记，联网后自动同步');
      }
      return;
    }
    if (!clientRequestId.current) clientRequestId.current = `mobile-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    setBusy(true); setError('');
    try {
      let id = activeId;
      if (!id) {
        const created = await mobileApi.createConversation(token, {
          goal: text,
          ...(mode === 'multi' ? { agentIds: collaborators } : {}),
          ...(projectId ? { projectId } : {})
        });
        id = created.conversation.id;
        holdAttachments.current = true;
        setActiveId(id);
        lastLoaded.current = id;
        setConversation({ ...created.conversation, turns: [], hasMore: false, nextBefore: null });
      }
      const agentIds = mode === 'multi' ? ['model', ...collaborators] : ['model'];
      const effortMap = sanitizeEfforts(agentIds, mode === 'multi'
        ? { ...efforts, ...(settings?.effort ? { model: settings.effort } : {}) }
        : (settings?.effort ? { model: settings.effort } : undefined));
      const result = await mobileApi.sendMessage(token, id, {
        text, mode,
        ...(mode === 'multi' ? { agentIds: collaborators } : {}),
        ...(settings ? { settings } : {}),
        ...(effortMap ? { efforts: effortMap } : {}),
        ...(attachmentIds.length ? { attachments: attachmentIds } : {}),
        clientRequestId: clientRequestId.current
      });
      setDraft('');
      attachments.clear();
      setAttachOpen(false);
      clientRequestId.current = '';
      setConversation(previous => previous && previous.id === id
        ? { ...previous, ...result.conversation, turns: mergeTurns(previous.turns, [result.turn]) }
        : { ...result.conversation, turns: [result.turn], hasMore: false, nextBefore: null });
      setTicketStates(previous => {
        const next = { ...previous };
        for (const ticket of result.tickets || []) next[ticket.id] = next[ticket.id] || { ticket, activity: [], reports: [] };
        return next;
      });
      onReload();
      window.setTimeout(() => { void loadConversation(id); }, 600);
    } catch (cause) {
      setError((cause as Error).message);
    } finally { setBusy(false); }
  };

  const decidePermission = async (ticketId: string, requestId: string, decision: 'allow' | 'deny') => {
    if (acting) return;
    setActing(`${ticketId}:${requestId}`);
    try {
      await mobileApi.permission(token, ticketId, requestId, decision);
      setTicketStates(previous => {
        const state = previous[ticketId];
        if (!state) return previous;
        return { ...previous, [ticketId]: { ...state, activity: state.activity.map(step => step.requestId === requestId ? { ...step, decided: true } : step) } };
      });
      setLiveSteps(previous => ({
        ...previous,
        [ticketId]: (previous[ticketId] || []).map(step => step.requestId === requestId ? { ...step, decided: true } : step)
      }));
      onToast('已提交确认');
      const detail = await mobileApi.ticket(token, ticketId);
      setTicketStates(previous => ({ ...previous, [ticketId]: { ticket: detail.ticket, activity: detail.activity || [], reports: detail.reports || [] } }));
    } catch (cause) {
      onToast((cause as Error).message || '这次确认已失效', true);
    } finally { setActing(''); }
  };

  const loadFullText = async (report: MobileReport) => {
    try {
      const result = await mobileApi.reportText(token, report.id);
      setFullText(previous => ({ ...previous, [report.id]: result.text }));
    } catch (cause) { onToast((cause as Error).message, true); }
  };

  const confirmRename = async (id: string, title: string) => {
    try {
      await mobileApi.renameConversation(token, id, title);
      setRenameTarget(null);
      onToast('已重命名');
      onReload();
      if (id === activeId) void loadConversation(id);
    } catch (cause) { onToast((cause as Error).message, true); }
  };

  const confirmDelete = async (id: string) => {
    try {
      await mobileApi.deleteConversation(token, id);
      setDeleteTarget('');
      setChatMenu(false);
      onToast('会话已删除');
      if (id === activeId) { setActiveId(''); setConversation(null); setTicketStates({}); setLiveSteps({}); }
      onReload();
    } catch (cause) { onToast((cause as Error).message, true); }
  };

  const newConversation = () => {
    setActiveId(''); setConversation(null); setTicketStates({}); setLiveSteps({});
    setError(''); setMode('auto'); setCollaborators([]);
    lastLoaded.current = '';
  };

  const openConversation = (id: string) => {
    setActiveId(id);
    setChatMenu(false);
  };

  const handleResolveNeed = async (need: NeedItem, option: NeedOption) => {
    const key = `${need.key}:${option.action}`;
    if (resolvingNeed) return;
    setResolvingNeed(key);
    try { await onResolveNeed(need, option); } finally { setResolvingNeed(''); }
  };

  const applyTemplate = (prompt: string) => {
    setDraft(prompt);
    setError('');
    window.requestAnimationFrame(() => {
      inputRef.current?.focus();
      inputRef.current?.setSelectionRange(prompt.length, prompt.length);
    });
  };

  const projectName = (id?: string | null) => id ? (projects.find(project => project.id === id)?.name || '项目') : '';
  const workspaceLabel = (id?: string | null) => conversationWorkspace({ projectId: id }, projects);
  const activeProfile = settings?.profileId ? models.find(item => item.id === settings.profileId) : null;
  const modelLabel = activeProfile?.name || '默认模型';
  const effortSuffix = settings?.effort && settings.effort !== 'default' ? ` · ${effortLabel(settings.effort)}` : '';
  const canSend = Boolean(draft.trim() && draft.trim().length <= MAX_LENGTH && !busy && (mode === 'auto' || collaborators.length > 0));

  const modeSummary = mode === 'multi' ? `多 Agent (${collaborators.length})` : '单 Agent';
  const contextRow = <div className="mob-context-row" role="group" aria-label="对话设置">
    {conversation
      ? <>
          <span className="mob-chip" title="会话工作区">{workspaceLabel(conversation.projectId)}</span>
          <button type="button" className="mob-icon" aria-label="本次对话设置" onClick={() => setSheet('settings')}><SlidersHorizontal size={18} /></button>
        </>
      : <button type="button" className="mob-context-summary" aria-label="本次对话设置" onClick={() => setSheet('settings')}>
          <span className="mob-context-summary-text">{modeSummary} · {modelLabel}{effortSuffix} · {projectId ? projectName(projectId) : '默认工作区'}</span>
          <ChevronRight size={16} aria-hidden="true" />
        </button>}
  </div>;

  const composerInput = <div className="mob-composer-input">
    {attachmentsEnabled && <button type="button" className="mob-attach-button" aria-label="添加附件" title="拍照、相册或文件" onClick={() => setAttachOpen(true)}><Paperclip size={18} /></button>}
    <textarea
      ref={inputRef}
      value={draft} rows={1} aria-label="消息"
      onChange={input => setDraft(input.target.value)}
      placeholder={mode === 'multi' ? '描述任务，按分工执行…' : '输入消息…'}
    />
    {voiceSupported && <button type="button" className="mob-attach-button" aria-label="语音输入" aria-pressed={listening} title={listening ? '停止语音输入' : '语音输入'} onClick={toggleVoice}><Mic size={18} /></button>}
    <button type="button" className="mob-send" aria-label="发送" disabled={!canSend} onClick={() => void send()}>
      {busy ? <RefreshCw size={17} className="mob-spin" /> : <Send size={17} />}
    </button>
  </div>;

  const composerNotices = <>
    {offlineCount > 0 && <p className="mob-hint mob-offline-note">离线：发送会存为速记，联网后同步 · 待同步 <span className="mob-num">{offlineCount}</span></p>}
    {draft.length > MAX_LENGTH && <p className="mob-error">已超过 {MAX_LENGTH} 字，请删减后再发送。</p>}
    {mode === 'multi' && collaborators.length === 0 && <p className="mob-hint">多 Agent 模式至少选择一个协作 Agent。</p>}
  </>;

  const now = new Date();
  const recentConversations = [...(bootstrap?.conversations || [])]
    .sort((left, right) => new Date(right.updatedAt || 0).getTime() - new Date(left.updatedAt || 0).getTime())
    .slice(0, 5);
  const runningCount = (bootstrap?.tickets || []).filter(ticket => ticket.status === 'working' || ticket.status === 'queued').length;
  const activePlanCount = (bootstrap?.plans || []).filter(plan => plan.status === 'active').length;
  const completedToday = (bootstrap?.tickets || []).filter(ticket => ticket.status === 'completed' && ticket.updatedAt && new Date(ticket.updatedAt).toDateString() === now.toDateString()).length;

  return <div className={`mob-chat${landing ? ' is-landing' : ''}`}>
    {landing ? <header className="mob-chat-head">
      <button type="button" className="mob-icon" aria-label="打开导航" onClick={onOpenDrawer}><Menu size={18} /></button>
      <span className="mob-brand"><span className="brand-dot" aria-hidden="true" /><strong>Lagent</strong></span>
      <div className="mob-topbar-actions">
        <span className={`mob-online${online ? ' is-online' : ''}`}><i className="online-dot" aria-hidden="true" />{online ? '在线' : '重连中'}</span>
        <button type="button" className="mob-icon" aria-label="更多操作" onClick={() => setChatMenu(true)}><MoreHorizontal size={18} /></button>
        <button type="button" className="mob-avatar" aria-label="我的" onClick={onOpenMe}><UserRound size={18} /></button>
      </div>
    </header> : <header className="mob-chat-head">
      <button type="button" className="mob-icon" aria-label="返回工作台" onClick={newConversation}><ArrowLeft size={18} /></button>
      <div className="mob-chat-title">
        <strong>{conversation ? conversationTitle(conversation) : '新对话'}</strong>
        <span className="mob-chat-meta">
          <span className="mob-chat-meta-text">{modelLabel}{effortSuffix} · {workspaceLabel(conversation?.projectId || projectId)}</span>
          <span className={`mob-online${online ? ' is-online' : ''}`}><i className="online-dot" aria-hidden="true" />{online ? '在线' : '重连中'}</span>
        </span>
      </div>
      <button type="button" className="mob-icon" aria-label="会话列表" onClick={onOpenDrawer}><History size={18} /></button>
      <button type="button" className="mob-icon" aria-label="更多操作" onClick={() => setChatMenu(true)}><MoreHorizontal size={18} /></button>
    </header>}
    {modelNotice && <p className="mob-banner">{modelNotice}</p>}
    {bootstrap?.lagent && !bootstrap.lagent.ready && <p className="mob-banner">Lagent 尚未配置模型，请到电脑端设置</p>}
    <main className={`mob-chat-body${landing ? ' is-landing' : ''}`}>
      {landing ? <div className="mob-home">
        <header className="mob-home-head">
          <p className="mob-kicker">{dateKicker(now)}</p>
          <h1>今天要做什么？</h1>
          <p className="mob-lead">发一条指令，Lagent 会分派给合适的 Agent。</p>
        </header>
        <div className="mob-stat-grid" role="group" aria-label="工作台概览">
          <div className={`mob-stat${pendingNeeds.length ? ' is-warn' : ''}`}><span>待你决定</span><strong className="mob-num">{pendingNeeds.length}</strong><small>需要你拍板</small></div>
          <div className="mob-stat"><span>运行中</span><strong className="mob-num">{runningCount}</strong><small>正在执行</small></div>
          <div className="mob-stat"><span>进行中计划</span><strong className="mob-num">{activePlanCount}</strong><small>多步计划</small></div>
          <div className={`mob-stat${completedToday ? ' is-ok' : ''}`}><span>今日完成</span><strong className="mob-num">{completedToday}</strong><small>已结束任务</small></div>
        </div>
        {pendingNeeds.length > 0 && <section className="mob-home-section" aria-label="需要你确认">
          <div className="mob-home-section-head">
            <h2>需要你</h2>
            <button type="button" className="mob-home-more" aria-label="查看全部需要你确认" onClick={onOpenNeeds}>全部<ChevronRight size={14} /></button>
          </div>
          <div className="mob-attention-list">{pendingNeeds.slice(0, 2).map(need => {
            const primary = primaryNeedOption(need.options);
            const resolving = primary ? resolvingNeed === `${need.key}:${primary.action}` : false;
            return <article className="mob-attention" key={need.key}>
              <div className="mob-attention-head">
                <AlertTriangle size={15} />
                <div><strong>{need.title}</strong><p>{need.summary}</p></div>
                <time className="mob-num">{relativeTime(need.createdAt, now)}</time>
              </div>
              <div className="mob-attention-actions">
                {primary && <button type="button" className="mob-primary" disabled={Boolean(resolvingNeed)} onClick={() => void handleResolveNeed(need, primary)}>{resolving ? '正在处理…' : primary.label}</button>}
                {need.ticketId && <button type="button" className="mob-secondary" onClick={() => onOpenTicket(need.ticketId!)}>查看<ChevronRight size={14} /></button>}
              </div>
            </article>;
          })}</div>
        </section>}
        <div className="mob-landing-composer">
          <div className="mob-composer-card">
            {attachmentsEnabled && <MobileAttachmentStrip items={attachments.items} onOpen={() => setAttachOpen(true)} />}
            {composerInput}
            {contextRow}
          </div>
          {composerNotices}
        </div>
        <section className="mob-home-section">
          <div className="mob-home-section-head"><h2>模板</h2></div>
          <div className="mob-template-row">{HOME_TEMPLATES.map(template => <button type="button" key={template.label} onClick={() => applyTemplate(template.prompt)}>{template.label}</button>)}</div>
        </section>
        <section className="mob-home-section">
          <div className="mob-home-section-head"><h2>最近对话</h2><button type="button" className="mob-home-more" onClick={onOpenHistory}>全部</button></div>
          {!bootstrap ? <Skeleton count={2} card /> : recentConversations.length ? <div className="mob-conv-list">{recentConversations.map(item => <button type="button" key={item.id} className="mob-conv-row" onClick={() => openConversation(item.id)}>
            <span className={`mob-dot mob-dot-${item.status}`} aria-hidden="true" />
            <span className="mob-conv-main">
              <strong className="mob-conv-title">{conversationTitle(item)}</strong>
              <span className="mob-conv-meta"><span>{conversationWorkspace(item, projects)}</span><time className="mob-num">{relativeTime(item.updatedAt, now)}</time></span>
            </span>
            <ChevronRight size={16} />
          </button>)}</div> : <p className="mob-hint">还没有会话。发出第一条消息就会创建。</p>}
        </section>
      </div> : <>
        {conversation?.hasMore && <button type="button" className="mob-load-more" disabled={loadingMore} onClick={() => void loadConversation(activeId, { append: true })}>{loadingMore ? '正在加载…' : '加载更早'}</button>}
        {!conversation && !loading && <div className="mob-chat-empty"><h1>今天想让我做什么？</h1><p>选择工作文件夹，或直接开始；需要时再切换多 Agent。</p></div>}
        {loading && !conversation && <p className="mob-loading"><RefreshCw size={16} className="mob-spin" />正在载入会话…</p>}
        {conversation?.turns.map(turn => {
          const groups: ThinkingGroup[] = thinkingGroups(turn, ticketStates, liveSteps, agentNames);
          const running = groups.some(group => group.status === 'working' || group.status === 'queued');
          const open = expanded[turn.id] ?? running;
          const report = assistantReport(turn, ticketStates);
          const body = report ? (fullText[report.id] ?? report.text ?? report.summary ?? '') : '';
          const truncated = Boolean(report?.truncated && fullText[report.id] === undefined);
          return <article className="mob-turn" key={turn.id}>
            <p className="mob-msg user">{turn.prompt}</p>
            <MobileThinking
              groups={groups} running={running} open={open}
              onToggle={() => setExpanded(previous => ({ ...previous, [turn.id]: !open }))}
              busy={Boolean(acting)} onDecide={decidePermission}
            />
            {body && <div className="mob-msg assistant">
              <div className="mob-md"><MobileMarkdown text={body} /></div>
              <div className="mob-msg-actions">
                <button type="button" className="mob-tiny" onClick={() => { void navigator.clipboard?.writeText(body); onToast('已复制'); }}>复制</button>
                {truncated && <button type="button" className="mob-tiny" onClick={() => void loadFullText(report!)}>展开全文</button>}
              </div>
            </div>}
          </article>;
        })}
        {error && <p className="mob-error" role="alert">{error}</p>}
      </>}
    </main>
    {!landing && <div className="mob-composer-bar">
      {attachmentsEnabled && <MobileAttachmentStrip items={attachments.items} onOpen={() => setAttachOpen(true)} />}
      {composerInput}
      {contextRow}
      {composerNotices}
    </div>}

    {chatMenu && <Sheet title={activeId ? '会话' : '更多'} onClose={() => setChatMenu(false)}>
      {activeId && <button type="button" className="mob-sheet-option" onClick={() => { setChatMenu(false); if (conversation) setRenameTarget({ id: conversation.id, title: conversationTitle(conversation) }); else setRenameTarget({ id: activeId, title: '' }); }}>
        <span>重命名<small>{conversation ? conversationTitle(conversation) : '当前会话'}</small></span>
      </button>}
      {activeId && <button type="button" className="mob-sheet-option" onClick={() => { setChatMenu(false); setDeleteTarget(activeId); }}>
        <span>删除会话<small>只删记录，已派出的任务继续在电脑端执行</small></span>
      </button>}
      <button type="button" className="mob-sheet-option" onClick={() => { setChatMenu(false); setTools(true); }}>
        <span>工具指令<small>只执行一次具体操作</small></span>
      </button>
    </Sheet>}

    {sheet === 'settings' && <Sheet title="本次对话设置" subtitle={conversation ? conversationTitle(conversation) : '新对话'} onClose={() => setSheet('')}>
      {!conversation && <div className="mob-sheet-section">
        <p className="mob-drawer-group">协作方式</p>
        <div className="mob-effort-row" role="radiogroup" aria-label="协作方式">
          <button type="button" role="radio" aria-checked={mode === 'auto'} className={mode === 'auto' ? 'active' : ''} onClick={() => setMode('auto')}>单 Agent</button>
          <button type="button" role="radio" aria-checked={mode === 'multi'} className={mode === 'multi' ? 'active' : ''} onClick={() => setMode('multi')}>多 Agent</button>
        </div>
      </div>}
      <button type="button" className="mob-sheet-option" onClick={() => setSheet('model')}>
        <span>模型<small>{modelLabel}{effortSuffix}</small></span>
      </button>
      {(!conversation ? mode === 'multi' : true) && <button type="button" className="mob-sheet-option" onClick={() => setSheet('agents')}>
        <span>协作 Agent<small>{collaborators.length ? `已选 ${collaborators.length} 个` : '至少选择一个协作 Agent'}</small></span>
      </button>}
      {!conversation && <button type="button" className="mob-sheet-option" onClick={() => setSheet('project')}>
        <span>工作文件夹<small>{projectId ? projectName(projectId) : '不绑定项目（默认工作区）'}</small></span>
      </button>}
      <button type="button" className="mob-sheet-option" onClick={() => { setSheet(''); setTools(true); }}>
        <span>工具指令<small>只执行一次具体操作</small></span>
      </button>
    </Sheet>}

    {sheet === 'model' && <ModelSheet
      profiles={models} settings={settings} defaultProfileId={defaultProfileId} onClose={() => setSheet('settings')}
      onProfile={chooseProfile} onEffort={chooseLagentEffort} running={conversation?.status === 'working'}
    />}
    {sheet === 'agents' && <AgentsSheet
      agents={agents} allowed={bootstrap?.policy?.allowedExecutors || []} selected={collaborators} efforts={efforts}
      onClose={() => setSheet('settings')} onToggle={toggleAgent} onEffort={chooseAgentEffort}
    />}
    {sheet === 'project' && <ProjectSheet projects={projects} selected={projectId} onClose={() => setSheet('settings')} onChoose={chooseProject} />}

    {tools && <Sheet title="工具指令" subtitle="只执行一次具体操作" full onClose={() => setTools(false)}>
      <MobileCommand
        token={token} bootstrap={bootstrap} loading={false} error="" allowed={bootstrap?.policy?.allowedExecutors || []} agents={agents}
        onSent={ticket => { setTools(false); onToast('指令已提交'); onOpenTicket(ticket.id); onReload(); }}
      />
    </Sheet>}

    {attachmentsEnabled && <AttachmentSheet
      open={attachOpen} items={attachments.items} onAdd={attachments.addFiles}
      onRemove={attachments.remove} onRetry={key => attachments.retry(key)} onCancel={attachments.cancel}
      onMove={attachments.move} onConfirm={key => attachments.retry(key, true)} onClose={() => setAttachOpen(false)}
    />}

    {renameTarget && <PromptSheet
      title="重命名会话" label="会话标题" initialValue={renameTarget.title} maxLength={80} confirmLabel="保存"
      onConfirm={value => confirmRename(renameTarget.id, value)} onClose={() => setRenameTarget(null)}
    />}
    {deleteTarget && <ConfirmSheet
      title="删除会话" message="只删除会话记录，已派出的任务会继续在电脑端执行。确定删除？"
      confirmLabel="删除" danger onConfirm={() => confirmDelete(deleteTarget)} onClose={() => setDeleteTarget('')}
    />}
  </div>;
}

function ModelSheet({ profiles, settings, defaultProfileId, onProfile, onEffort, onClose, running }: {
  profiles: MobileModelProfile[]; settings: MobileChatSettings | null; defaultProfileId: string | null;
  onProfile: (id: string) => void; onEffort: (effort: string) => void; onClose: () => void; running: boolean;
}) {
  const active = profiles.find(profile => profile.id === settings?.profileId);
  const options = lagentEfforts(active || null);
  return <Sheet title="Lagent 模型" subtitle="只作用于主控 Lagent" onClose={onClose}>
    <button type="button" className="mob-sheet-option" disabled={!profiles.length} onClick={() => onProfile('')}>
      <span className="mob-radio">{settings?.profileId ? '' : <Check size={13} />}</span>
      <span>默认模型<small>{!profiles.length ? '尚未配置模型中心' : '跟随桌面默认配置'}</small></span>
    </button>
    {profiles.map(profile => <button type="button" key={profile.id} className="mob-sheet-option" disabled={!profile.available} onClick={() => onProfile(profile.id)}>
      <span className="mob-radio">{settings?.profileId === profile.id ? <Check size={13} /> : ''}</span>
      <span>{profile.name}<small>{profile.model}{profile.id === defaultProfileId ? ' · 桌面默认' : ''}{!profile.available ? ' · 当前不可用' : ''}</small></span>
    </button>)}
    <div className="mob-sheet-section">
      <p className="mob-drawer-group">Lagent 思考强度</p>
      <div className="mob-effort-row">
        {options.map(effort => <button type="button" key={effort} className={settings?.effort === effort || (effort === 'default' && !settings?.effort) ? 'active' : ''} onClick={() => onEffort(effort)}>{effortLabel(effort)}</button>)}
      </div>
      {running && <p className="mob-hint">运行中切换会在下一轮生效。</p>}
      {!active?.efforts?.length && <p className="mob-hint">当前模型没有声明强度档位，只显示标准档并标注「未验证」。</p>}
    </div>
  </Sheet>;
}

function AgentsSheet({ agents, allowed, selected, efforts, onToggle, onEffort, onClose }: {
  agents: MobileAgent[]; allowed: string[]; selected: string[]; efforts: MobileEfforts;
  onToggle: (id: string) => void; onEffort: (id: string, effort: string) => void; onClose: () => void;
}) {
  const list = agents.filter(agent => isAgentKind(agent.kind) && agent.id !== 'model' && (!allowed.length || allowed.includes(agent.id)));
  return <Sheet title="协作 Agent" subtitle="最多 3 个；模型沿用电脑端默认" onClose={onClose}>
    {list.map(agent => {
      const checked = selected.includes(agent.id);
      const available = agent.status === 'available';
      return <div className="mob-agent-row" key={agent.id}>
        <label className="mob-agent-main">
          <input type="checkbox" checked={checked} disabled={!available} onChange={() => onToggle(agent.id)} />
          <span>{agent.name}{!available ? '（不可用）' : ''}</span>
        </label>
        <select
          aria-label={`${agent.name} 思考强度`} value={efforts[agent.id] || 'default'} disabled={!checked}
          onChange={event => onEffort(agent.id, event.target.value)}
        >
          {collaboratorEfforts().map(effort => <option key={effort} value={effort}>{effortLabel(effort)}</option>)}
        </select>
      </div>;
    })}
    {!list.length && <p className="mob-hint">没有可协作的 Agent。请确认电脑端已启用并允许外部 Agent。</p>}
    <p className="mob-hint">外部 Agent 没有能力声明，强度档位标为「未验证」；被拒时会回落到模型默认。</p>
  </Sheet>;
}

function ProjectSheet({ projects, selected, onChoose, onClose }: {
  projects: MobileProject[]; selected: string; onChoose: (id: string) => void; onClose: () => void;
}) {
  const tail = (path?: string) => (path || '').replaceAll('\\', '/').split('/').filter(Boolean).slice(-2).join('/');
  return <Sheet title="工作文件夹" subtitle="只包含电脑端已导入的项目" onClose={onClose}>
    <button type="button" className="mob-sheet-option" onClick={() => onChoose('')}>
      <span className="mob-radio">{selected ? '' : <Check size={13} />}</span>
      <span>不绑定项目<small>使用默认工作区</small></span>
    </button>
    {projects.map(project => <button type="button" key={project.id} className="mob-sheet-option" onClick={() => onChoose(project.id)}>
      <span className="mob-radio">{selected === project.id ? <Check size={13} /> : ''}</span>
      <span>{project.name}<small>{tail(project.path)}{project.gitBranch ? ` · ${project.gitBranch}` : ''}</small></span>
    </button>)}
    {!projects.length && <p className="mob-hint">电脑端还没有导入项目。先开始对话，之后再绑定也可以。</p>}
  </Sheet>;
}
