import express from 'express';
import path from 'node:path';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { createWorkEngine } from './engine.js';
import { analyzeTask } from './task-analyzer.js';
import { routeTask } from './router.js';
import { createBackupService } from './backup.js';
import { createUsageLedger } from './usage-ledger.js';
import { workEvents } from './effects.js';
import { createRunEventLog, RUN_EVENT_LIMITS } from './run-events.js';
import { createJsonlArchive } from './run-events-archive.js';
import { createMemoryNotes } from './memory-notes.js';
import { createMemoryCapture } from './memory-capture.js';
import { createMemoryInjection } from './memory-inject.js';
import { createMemoryDreamScheduler } from './memory-dream-scheduler.js';
import { createMemoryPages } from './memory-pages.js';
import { registerMemoryRoutes } from './memory-routes.js';
import { createApprovalService } from './approvals.js';
import { createAttentionService } from './attention.js';
import { createOrchestrationService } from './orchestration.js';
import { createGithubConnector } from './connectors/github.js';
import { createThreadProjection } from './thread-projection.js';
import { createCheckpointService } from './checkpoints.js';
import { createWorktreeService } from './worktrees.js';
import { createReviewService } from './reviews.js';
import { createWorkflowService } from './workflows.js';
import { createEvalService } from './evals.js';
import { createEvalReports } from '../eval/reports.js';
import { createToolRegistry } from './tool-registry.js';
import { attachWorkEventSocket } from './event-socket.js';
import {
  RunStartBody, RunApproveBody, ApprovalDecisionBody, IsolateBody,
  CheckpointRestoreBody, WorkflowSaveBody, WorkflowRunBody, EvalCreateBody,
  AgentBundleBody, ToolRegistryBody, PlanReplanBody, ThreadQuery, parseBody, parseQuery
} from './schemas.js';
import { mergeRuns, planToRun, taggedRun } from './run-projection.js';
import { registerMobilePushRoutes, registerMobileWorkRoutes } from '../mobile-gateway.js';
import { createWebPush } from './web-push.js';
import { registerMcpRoutes } from './mcp.js';
import { createMcpTokenService } from './mcp-tokens.js';
import { createRoutineService, ROUTINE_KINDS } from './routines.js';
import { createEventTriggerService, EVENT_SOURCES } from './event-triggers.js';
import { createMcpBridge, loadMcpServers, normalizeMcpServers } from './mcp-client.js';
import { createCommandRegistry, readProjectCommands, skillPermissionError } from './command-registry.js';
import { createAttachmentService } from './attachments.js';
import { registerAttachmentRoutes } from './attachment-routes.js';
import { createWorkTelemetry } from './telemetry.js';
import { listMcpConfig, mcpChangeRequiresConfirmation, publicMcpServer, saveMcpConfig } from './mcp-config.js';
import { isPublicApiErrorCode, publicApiErrorFields } from '../public-error-codes.js';
import { createImNotifier } from './im-notify.js';
import { createLiveService, SENSITIVE_TITLE } from './live-session.js';
import { withNodeProviders } from './providers.js';
import { buildProjectLinks } from './project-links.js';
import { createProjectBible } from './project-bible.js';
import { workStore } from './store.js';
import { registerProjectBibleRoutes } from './project-bible-routes.js';
import { createReferenceService } from './references.js';
import { registerReferenceRoutes } from './reference-routes.js';
import { createIdeaInbox } from './idea-inbox.js';
import { registerIdeaRoutes } from './idea-routes.js';
import { createSkillCapture } from './skill-capture.js';
import { registerSkillCaptureRoutes } from './skill-capture-routes.js';
import { createTuneService } from './tunes.js';
import { registerTuneRoutes } from './tune-routes.js';
import { createGlobalSearch } from './global-search.js';
import { registerGlobalSearchRoutes } from './global-search-routes.js';
import { createSessionTerminal } from './session-terminal.js';
import { registerSessionTerminalRoutes } from './session-terminal-routes.js';
import { createSwarmService } from './swarm-v2.js';
import { registerSwarmRoutes } from './swarm-routes.js';
import { createQaEngine } from './qa-engine.js';
import { registerQaRoutes } from './qa-routes.js';
import { createInboxService } from './inbox.js';
import { registerInboxRoutes } from './inbox-routes.js';
import { createCostGuard } from './cost-guard.js';
import { registerCostRoutes } from './cost-routes.js';
import { createDomainPackService } from './domain-packs.js';
import { registerDomainPackRoutes } from './domain-pack-routes.js';
import { createMemoryLedger } from './memory-ledger.js';
import { registerMemoryLedgerRoutes } from './memory-ledger-routes.js';
import { createSandboxService } from './sandbox-profiles.js';
import { registerSandboxRoutes } from './sandbox-routes.js';
import { createMobileOfflineService } from './mobile-offline.js';
import { registerMobileOfflineRoutes } from './mobile-offline-routes.js';
import { createEvalBaselineService } from './eval-baseline.js';
import { registerEvalBaselineRoutes } from './eval-baseline-routes.js';
import { createModelAccessService } from './local-proxy.js';
import { registerModelAccessRoutes } from './model-access-routes.js';
import { registerModelGatewayRoutes } from './model-gateway.js';
import { createLedgerGitService } from './ledger-git.js';
import { registerLedgerGitRoutes } from './ledger-git-routes.js';
import { createWidgetService } from './widgets.js';
import { registerWidgetRoutes } from './widgets-routes.js';
import { createProjectSessionSettings } from './project-session-settings.js';
import { createSessionActions } from './session-actions.js';
import { registerSessionActionsRoutes } from './session-actions-routes.js';
import { registerExternalChatRoutes } from './external-chat/routes.js';
import { PROJECT_FILE_CSP, PROJECT_IMAGE_CSP } from './project-files.js';

// 执行器（特别是模型 Agent）需要知道「这个工作目录属于哪个项目、最近改了什么」。
// 执行器比引擎先创建，所以这里按 workspace 登记引擎，事后反查。
const enginesByWorkspace = new Map();
// 项目工作目录和引擎的默认工作目录通常不是同一个：项目可能在任何路径下导入。
// 所以除了精确匹配，还要留一个「任意引擎」兜底，由它按路径反查项目。
let fallbackEngine = null;

/** 给执行器用：按工作目录拿到项目现状摘要（最近改动 + 项目记忆）。 */
export function projectStateOf(workspace) {
  const key = typeof workspace === 'string' ? workspace : '';
  const engine = enginesByWorkspace.get(key) || fallbackEngine;
  if (!engine) return '';
  try {
    return engine.projectStateBrief(key);
  } catch {
    return '';
  }
}

export function registerWork(app,store,executor,{isSessionValid,onConnect,mobileGateway,mobileOwnerId,onMobileEventConnect,planner,windowBridge,providerRegistry,externalSessions=null,externalChat=null,referenceAnalyzer=null,ideaCompiler=null,workspace,brain,ownerId='local',allowFilesystemBrowser=false,mcpTokenIndex=null,modelGatewayTokenIndex=null,modelHub=null,fetchImpl=fetch,webPush:webPushImpl=null,home,marketDir,marketRemoteUrl,orchestratorFactory,customClis=null,runDbPath=null}={}) {
  // P0.1：双写 run-event，并让 SSE 带上 id/after_seq。默认开启；LAGENT_RUN_EVENTS=0 退回旧路径。
  const runEventsOn=(process.env.LAGENT_RUN_EVENTS||'').trim()!=='0';
  // 记忆分层 P0 默认关闭；LAGENT_MEMORY_LAYERS=1 时才注册路由与注入。
  const memoryOn=(process.env.LAGENT_MEMORY_LAYERS||'').trim()==='1';
  const positiveInt=(value,fallback)=>{const n=Number(value);return Number.isSafeInteger(n)&&n>0?n:fallback;};
  const confidenceValue=(value,fallback)=>{const n=Number(value);return Number.isFinite(n)&&n>=0&&n<=1?n:fallback;};
  // 标准 Idempotency-Key 头映射到既有 clientRequestId：创建类接口重复提交时复用同一工单/计划。
  const idempotentBody=(req,body)=>{
    const key=typeof req.get==='function'?String(req.get('idempotency-key')||'').trim():'';
    if(!key)return body;
    if(key.length>120)throw Object.assign(new Error('Idempotency-Key 最长 120 字'),{status:400,code:'INVALID_IDEMPOTENCY_KEY',retryable:false});
    if(!body||typeof body!=='object'||Array.isArray(body))return body;
    if(typeof body.clientRequestId==='string'&&body.clientRequestId.trim()&&body.clientRequestId.trim()!==key)throw Object.assign(new Error('Idempotency-Key 与请求体 clientRequestId 不一致'),{status:409,code:'IDEMPOTENCY_CONFLICT',retryable:false});
    return {...body,clientRequestId:key};
  };
  // 重放只用于标记响应头，真正的复用仍由引擎按 clientRequestId 完成。
  const idempotentReplay=(req,kind)=>{
    const key=typeof req.get==='function'?String(req.get('idempotency-key')||'').trim():'';
    if(!key)return false;
    if(kind==='plan')return store.list('work-plan').some(plan=>plan.clientRequestId===key);
    return store.list('work-ticket').some(ticket=>store.get('work-control',ticket.id)?.clientRequestId===key);
  };
  // 运行级共享用量：同一 Run 下各步骤工单的 usage 汇总，只读。
  const runUsage=run=>{
    const ids=new Set((run?.steps||[]).map(step=>step.ticketId).filter(Boolean));
    if(!ids.size)return {calls:0,tokens:0,cost:0};
    return store.list('work-usage').filter(row=>ids.has(row.ticketId)).reduce((total,row)=>({
      calls:total.calls+(Number(row.calls)||0),
      tokens:total.tokens+(Number(row.totalTokens)||0),
      cost:total.cost+(Number(row.costEstimate)||0)
    }),{calls:0,tokens:0,cost:0});
  };
  // 保留策略可调；裁剪前默认按天归档到 data/run-events-archive，设 0 可关闭归档。
  const archiveSetting=(process.env.LAGENT_RUN_EVENT_ARCHIVE_DIR||'').trim();
  const archiveDir=archiveSetting==='0'?'':(archiveSetting||path.join(process.cwd(),'data','run-events-archive'));
  const runEvents=runEventsOn?createRunEventLog(store,{
    ownerId,
    lookupRun:id=>store.get('work-run',id),
    limits:{
      perThread:positiveInt(process.env.LAGENT_RUN_EVENT_PER_THREAD,RUN_EVENT_LIMITS.perThread),
      maxAgeDays:positiveInt(process.env.LAGENT_RUN_EVENT_MAX_AGE_DAYS,RUN_EVENT_LIMITS.maxAgeDays)
    },
    archive:archiveDir?createJsonlArchive(archiveDir):null
  }):null;
  const sseV2=Boolean(runEvents)&&(process.env.LAGENT_SSE_V2||'').trim()!=='0';
  const events=workEvents({ store, log:sseV2?runEvents:null, replayLimit:500, ownerId:null });
  const stopRunEvents=runEvents?runEvents.startMaintenance():null;
  app.locals.runEvents=runEvents;
  // 独立服务进程可以在 listen 之后调用它挂 WebSocket 事件流；SSE 保持原样。
  app.locals.attachWorkEventSocket=server=>attachWorkEventSocket(server,{events,log:runEvents,isSessionValid,ownerId});
  let imNotifier=null;
  let attention=null;
  let githubConnector=null;
  // P1-3：Web Push 默认可用，但只有用户主动订阅后才发送；LAGENT_WEB_PUSH=0 整体关闭。
  const webPush=webPushImpl||createWebPush(store,{
    dataDir:typeof store.dbPath==='string'?path.dirname(store.dbPath):undefined,
    log:message=>console.log(`[web-push] ${message}`)
  });
  app.locals.webPush=webPush;
  const publish=event=>{
    let recorded=null;
    if(runEvents){
      try{recorded=runEvents.record(event);}
      catch(error){console.error('[run-events] 记录失败',error?.message||error);}
    }
    events.publish(sseV2&&recorded?recorded:event);
    // 手机仍按 work 事件形状做通知；seq 只用于续传，不改变通知判定。
    if(mobileGateway)mobileGateway.publish(mobileOwnerId,event,sseV2&&recorded?{seq:recorded.seq,eventType:recorded.type,threadId:recorded.threadId}:null);
    if(imNotifier&&(event.type==='ticket'||event.type==='usage-alert'))imNotifier.onEvent(event).catch(()=>{});
    if(approvals&&event.type==='run')syncRunApproval(event);
    // P0-4：工单与审批事件折算成统一注意力状态；attention 事件不会再进入这里形成递归。
    if(attention)attention.observe(event);
    // P1-3：注意力通知同时投递到已订阅的 PWA；只带标题、正文与线程链接。
    if(webPush.enabled&&event.type==='attention'&&event.payload?.notify&&event.payload?.notification){
      const notification=event.payload.notification;
      const ticketId=typeof event.payload.ticketId==='string'?event.payload.ticketId:'';
      webPush.send(ownerId,{
        title:notification.title,
        body:notification.body,
        threadId:typeof event.threadId==='string'?event.threadId:'',
        url:ticketId?`/m?ticket=${encodeURIComponent(ticketId)}`:'/m?tab=inbox'
      }).catch(error=>console.error('[web-push] 发送失败',error?.message||error));
    }
    // P1-2：连接器建的工单进入终态后回帖一次；只回摘要与线程链接。
    if(githubConnector&&event.type==='ticket'){
      const ticket=event.payload?.ticket||event.payload;
      if(ticket?.id&&['completed','failed','blocked','cancelled'].includes(ticket.status)){
        githubConnector.replyForTicket(ticket,{publicUrl:githubPublicUrl()}).catch(()=>{});
      }
    }
  };
  const githubPublicUrl=()=>String(process.env.LAGENT_PUBLIC_URL||`http://127.0.0.1:${process.env.PORT||3001}`).replace(/\/+$/,'');
  // P0.2：审批中心与运行事件共用同一个 publish，审批事件会自动进 SSE 和手机补发。
  const approvalsOn=(process.env.LAGENT_APPROVALS||'').trim()==='1';
  let approvals=null;
  let stopApprovals=null;
  // 编排器进入 awaiting_approval 时生成 run 级审批；状态继续后取消残余 pending。
  const syncRunApproval=event=>{
    const runId=typeof event.runId==='string'?event.runId:'';
    if(!runId)return;
    const status=typeof event.payload?.status==='string'?event.payload.status:'';
    const run=store.get('work-run',runId);
    if(status==='awaiting_approval'){
      approvals.request({
        threadId:(typeof run?.chatId==='string'&&run.chatId)||runId,
        runId,
        kind:'run',
        title:'计划待批准',
        summary:typeof run?.goal==='string'?run.goal.slice(0,600):'',
        options:['allow_once','deny'],
        risk:'medium',
        input:{goal:run?.goal||'',steps:(run?.steps||[]).map(step=>({index:step.index,role:step.role,executorId:step.executorId}))}
      });
    } else if(['running','verifying','repairing','completed','failed','cancelled'].includes(status)){
      approvals.cancelForRun(runId,'运行已继续');
    }
  };
  if(approvalsOn){
    approvals=createApprovalService(store,{ownerId,publish:event=>publish(event)});
    stopApprovals=approvals.startMaintenance();
    app.locals.approvals=approvals;
  }
  // P0-4：注意力状态默认开启；LAGENT_ATTENTION=0 时相关接口返回 409，其余功能不受影响。
  if((process.env.LAGENT_ATTENTION||'1').trim()!=='0'){
    attention=createAttentionService(store,{
      ownerId,
      publish:event=>publish(event),
      projectOf:ticket=>{
        const chatId=typeof ticket?.projectChatId==='string'?ticket.projectChatId:'';
        return chatId?engine.projectOfChat(chatId):'';
      }
    });
    app.locals.attention=attention;
  }
  // P1-1：编排协议默认开启；旁路记录 task/attempt/message/gate，不改变旧派发路径。
  // 显式设置 LAGENT_ORCH_PROTOCOL=0 才关闭，便于用开关做降级。
  let orchestration=null;
  let stopOrchestration=null;
  if((process.env.LAGENT_ORCH_PROTOCOL||'1').trim()!=='0'){
    orchestration=createOrchestrationService(store,{publish:event=>publish(event)});
    stopOrchestration=orchestration.startMaintenance();
    app.locals.orchestration=orchestration;
  }
  // P1-2：GitHub 连接器。默认未启用；密钥只从环境变量读取。
  if((process.env.LAGENT_GITHUB_CONNECTOR||'1').trim()!=='0'){
    githubConnector=createGithubConnector(store,{
      env:process.env,
      log:message=>console.log(`[github-connector] ${message}`),
      enqueue:async input=>{
        const project=engine.getProject(input.projectId);
        let chat=engine.projectChats(project.id)[0];
        if(!chat){
          // 项目还没有可见对话：优先内置 Agent，其次按策略允许的执行器逐个尝试；
          // 终端这类工具执行器不支持项目对话，不能盲目拿 allowedExecutors[0]。
          let lastError=null;
          for(const executorId of ['model',...(engine.policy().allowedExecutors||[])]){
            try{ chat=engine.createProjectChat(project.id,{executorId,title:'GitHub'}).chat; break; }
            catch(error){ lastError=error; }
          }
          if(!chat)throw Object.assign(new Error('该项目没有可用于 GitHub 工单的执行器，请先创建项目对话'),{status:409,code:'CONNECTOR_NO_EXECUTOR',cause:lastError});
        }
        return engine.command({
          text:input.text,
          projectId:project.id,
          projectChatId:chat.id,
          executorId:chat.executorId,
          clientRequestId:input.deliveryId?`gh-${input.deliveryId}`:''
        });
      }
    });
    app.locals.githubConnector=githubConnector;
  }
  /**
   * 审批决议的执行入口：先落决议，再执行副作用。
   * 副作用失败（执行器重启/任务已结束）时把审批改回 expired，不假装批准成功。
   */
  const expireApproval=(id,error)=>{try{approvals.expire(id,error?.message||'审批执行失败');}catch{/* 已结束或已过期。 */}};
  // 决议已落库后的真实副作用；桌面审批入口与收件箱审批入口共用同一份实现。
  const applyApprovalOutcome=settled=>{
    if(settled.kind==='run'){
      return orchestrator().then(started=>{
        // 批准后整条编排可能跑几分钟；请求不能等到运行结束，否则前端 30 秒就报超时。
        // 决议已经落库，后续失败再把审批改成 expired，并让运行自己记录错误。
        void started.approve(settled.runId,settled.decision==='deny'?'reject':'approve')
          .catch(error=>expireApproval(settled.id,error));
      });
    }
    if(settled.requestId&&settled.ticketId&&settled.kind==='tool'){
      engine.permissionDecision(settled.ticketId,settled.requestId,settled.decision==='deny'?'deny':'allow');
    } else if(settled.ticketId){
      engine.action(settled.ticketId,settled.decision==='deny'?'reject':'approve');
    }
  };
  const decideApproval=async(id,decision,{by='desktop'}={})=>{
    if(!approvals)throw Object.assign(new Error('审批中心未启用（LAGENT_APPROVALS=1）'),{status:404,code:'APPROVALS_DISABLED'});
    const settled=approvals.resolve(id,decision,{by});
    try{
      await applyApprovalOutcome(settled);
      return {approval:approvals.detail(id)};
    }catch(error){
      expireApproval(id,error);
      throw error;
    }
  };
  app.locals.decideApproval=decideApproval;
  // 检查点：执行前存档、结束后可按单文件 / 工作区 / 整条会话回滚。默认开启，LAGENT_CHECKPOINTS=0 关闭。
  const checkpoints = (process.env.LAGENT_CHECKPOINTS || '1') === '0' ? null : createCheckpointService(store, {
    dataDir: path.dirname(store.dbPath)
  });
  // 工作区默认开启；LAGENT_WORKTREE=0 可整体关闭并回退到直接执行。
  const worktrees = createWorktreeService(store, {
    dataDir: path.dirname(store.dbPath),
    enabled: (process.env.LAGENT_WORKTREE || '1').trim() !== '0'
  });
  // 记忆服务先于引擎创建：注入上限与总开关都从环境读取，测试可直接传替身。
  const memoryNotes = createMemoryNotes(store, {
    ownerId,
    masterEnabled: memoryOn,
    staleReviewLimit: positiveInt(process.env.LAGENT_MEMORY_DREAM_STALE_LIMIT, 3)
  });
  const memoryCapture = createMemoryCapture({ store, memoryNotes });
  const memoryPages = createMemoryPages(store, { ownerId });
  const memoryInjection = createMemoryInjection({
    store,
    memoryNotes,
    memoryPages,
    maxLines: positiveInt(process.env.LAGENT_MEMORY_INJECT_MAX_LINES, 200),
    maxBytes: positiveInt(process.env.LAGENT_MEMORY_INJECT_MAX_BYTES, 8 * 1024),
    minConfidence: confidenceValue(process.env.LAGENT_MEMORY_INJECT_MIN_CONFIDENCE, 0.5)
  });
  const projectSettings=createProjectSessionSettings({store:workStore(store,()=>{}),environment:process.env});
  const engine=createWorkEngine(store,executor,publish,{planner,windowBridge,workspace,brain,runEvents,approvals,checkpoints,worktrees,memoryNotes,memoryCapture,memoryPages,memoryInjection,projectSettings,nodeHub:()=>app.locals.nodeHub,outboxEnabled:process.env.LAGENT_WORK_OUTBOX==='1',home,ownerId,marketDir,marketRemoteUrl});
  const sessionActions=createSessionActions({store:workStore(store,()=>{}),externalSessions,engine,projectSettings,environment:process.env,allowLocalOpen:Boolean(allowFilesystemBrowser)});
  const projectBible=createProjectBible(workStore(store,()=>{}),{projects:{getProject:id=>engine.getProject(id),getBrief:id=>engine.projectBrief(id),listChanges:id=>engine.projectChanges(id)}});
  const projectReferences=createReferenceService({store:workStore(store,()=>{}),dataDir:path.dirname(store.dbPath),projects:{getProject:id=>engine.getProject(id)},analyzer:referenceAnalyzer,environment:process.env});
  const referenceBlockOf=(body,projectId)=>projectReferences.contextFor(projectId,Array.isArray(body?.references)?body.references:[]).text;
  const ideaInbox=createIdeaInbox({store:workStore(store,()=>{}),projects:{getProject:id=>engine.getProject(id)},compiler:ideaCompiler,environment:process.env});
  const mobileOffline=createMobileOfflineService({store:workStore(store,()=>{}),environment:process.env,ideas:{get enabled(){return ideaInbox.enabled;},add:(projectId,input)=>ideaInbox.add(projectId,input)}});
  const skillCapture=createSkillCapture({store:workStore(store,()=>{}),projects:{getProject:id=>engine.getProject(id)},loadTicket:id=>engine.detail(id),environment:process.env});
  const tunePanel=createTuneService({store:workStore(store,()=>{}),projects:{getProject:id=>engine.getProject(id)},environment:process.env});
  const globalSearch=createGlobalSearch({store,externalSessions,ownerId,environment:process.env});
  const sessionTerminal=createSessionTerminal({projects:{getProject:id=>engine.getProject(id)},approvals,environment:process.env});
  const swarm=createSwarmService({projects:{getProject:id=>engine.getProject(id)},environment:process.env});
  const qaEngine=createQaEngine({environment:process.env,loadTicket:id=>engine.detail(id)});
  const inbox=createInboxService({
    approvals,
    engine:{
      listProfiles:()=>engine.listProfiles(),
      saveProfile:input=>engine.saveProfile(input),
      updateProfile:(id,input)=>engine.updateProfile(id,input),
      applyProfile:(id,input)=>engine.applyProfile(id,input),
      action:(id,action,input)=>engine.action(id,action,input)
    },
    snapshot:()=>engine.bootstrap().tickets,
    ticketOf:id=>{try{return engine.detail(id)?.ticket||null;}catch{return null;}},
    applyDecision:applyApprovalOutcome,
    store:workStore(store,()=>{}),
    environment:process.env
  });
  const cost=createCostGuard({store:workStore(store,()=>{}),usageRows:()=>store.list('work-usage'),environment:process.env});
  const domainPacks=createDomainPackService({store:workStore(store,()=>{}),environment:process.env});
  const memoryLedger=createMemoryLedger({store,environment:process.env});
  const sandbox=createSandboxService({environment:process.env,nodes:()=>app.locals.nodeHub?.listNodes?.()||[]});
  const evalBaseline=createEvalBaselineService({environment:process.env});
  const modelAccess=createModelAccessService({environment:process.env,store,fetcher:fetch});
  const ledgerGit=createLedgerGitService({rows:()=>store.list('work-usage'),environment:process.env});
  const widgets=createWidgetService({store:workStore(store,()=>{}),environment:process.env,providers:{
    attention:()=>{const summary=inbox.list({limit:1});return {enabled:summary.enabled,counts:summary.counts,total:summary.total,generatedAt:summary.generatedAt};},
    usage:()=>{const rows=store.list('work-usage');return {records:rows.length,totalTokens:rows.reduce((sum,row)=>sum+(Number.isFinite(row.totalTokens)?row.totalTokens:0),0),totalCostUsd:Number(rows.reduce((sum,row)=>sum+(Number.isFinite(row.costEstimate)?row.costEstimate:0),0).toFixed(4))};},
    nodes:()=>{const nodes=app.locals.nodeHub?.listNodes?.()||[];return {online:nodes.length,nodeIds:nodes.map(node=>node.nodeId).slice(0,10)};}
  }});
  // 定时 dreaming 默认关闭；只有显式给出正数间隔才启动，避免后台无端消耗。
  const memoryDreamScheduler = createMemoryDreamScheduler({
    engine,
    notes: memoryNotes,
    intervalMs: positiveInt(process.env.LAGENT_MEMORY_DREAM_INTERVAL_MS, 0),
    runOnStart: process.env.LAGENT_MEMORY_DREAM_ON_START === '1',
    log: ({ projectId, error }) => {
      try {
        store.put('work-audit', {
          id: randomUUID(),
          ticketId: null,
          action: 'memory/dream-scheduled',
          executor: 'scheduler',
          at: new Date().toISOString(),
          result: 'failed',
          reason: `${projectId}: ${error}`.slice(0, 200)
        });
      } catch { /* 审计失败不影响调度。 */ }
    }
  });
  if (memoryOn) memoryDreamScheduler.start();
  registerMemoryRoutes(app,{engine,enabled:memoryOn});
  // 附件落在项目 .lagent/attachments 下；非项目或远端项目落到 data 目录，agent 只拿名称与提取文本。
  const attachments=createAttachmentService({dataDir:path.dirname(store.dbPath),projectOf:id=>{try{return engine.getProject(id);}catch{return null;}}});
  // 聚合遥测只统计次数与失败码，不落用户、项目、任务或附件标识。
  const telemetry=createWorkTelemetry({dir:path.join(path.dirname(store.dbPath),'telemetry')});
  registerAttachmentRoutes(app,{attachments,publish,telemetry});
  // 发送前把附件 id 换成安全上下文：名称、类型、大小、路径与文本预览；二进制不进提示词。
  const resolveAttachments=async(body,projectId)=>{
    const ids=Array.isArray(body?.attachments)?body.attachments.filter(id=>typeof id==='string'&&id.trim()):[];
    if(!ids.length)return null;
    const resolved=await attachments.contextFor(ids,{projectId:projectId||''});
    return resolved.block?resolved:null;
  };

  // 评审发回 Agent：优先落到来源工单所在的项目对话；其次是会话本身。
  const dispatchReview=async input=>{
    let chatId='';
    if(input.workspaceId){
      try{
        const row=worktrees.get(input.workspaceId);
        const ticket=row.ticketId?store.get('ticket',row.ticketId):null;
        const control=row.ticketId?store.get('work-control',row.ticketId):null;
        chatId=control?.projectChatId||ticket?.projectChatId||'';
      }catch{/* 工作区已释放：继续尝试会话。 */}
    }
    if(!chatId&&input.threadId&&engine.projectOfChat(input.threadId))chatId=input.threadId;
    if(chatId){
      const ticket=await engine.projectChatMessage(chatId,{text:input.prompt,...(input.executorId?{executorId:input.executorId}:{})});
      return {ticketId:ticket?.id||'',conversationId:ticket?.conversationId||''};
    }
    if(input.threadId&&store.get('conversation',input.threadId)){
      const result=await engine.conversationMessage(input.threadId,{text:input.prompt,...(input.executorId?{agentIds:[input.executorId]}:{})});
      const ticket=Array.isArray(result?.tickets)?result.tickets[0]:result?.ticket;
      return {ticketId:ticket?.id||'',conversationId:result?.conversation?.id||input.threadId};
    }
    throw Object.assign(new Error('找不到可派发的项目对话或会话；可在提示预览里手动复制发送'),{status:409,code:'NO_REVIEW_TARGET'});
  };
  const reviews=createReviewService(store,{worktrees,checkpoints,now:()=>new Date().toISOString()});
  app.locals.reviews=reviews;
  // P4：工作流模板与评测快照。工作流执行复用 plan 的调度，不另起一套。
  const workflows = createWorkflowService(store, {
    startPlan: input => engine.plan(input),
    listExecutors: () => { try { return executor.list().map(item => item.id); } catch { return []; } }
  });
  const evals = createEvalService(store);
  const evalReports = createEvalReports({ dataDir: typeof store.dbPath === 'string' ? path.dirname(store.dbPath) : path.join(process.cwd(), 'data') });
  // P0.3：只读 thread 投影，默认 1 秒缓存。默认开启；LAGENT_THREAD_API=0 时路由不存在。
  const threadApiOn=(process.env.LAGENT_THREAD_API||'').trim()!=='0';
  const threads=threadApiOn?createThreadProjection({
    store,
    runEvents,
    budgetTokens:engine.policy()?.budgets?.maxTokensPerTicket
  }):null;
  if(threads)app.locals.threads=threads;
  // cloud-app 的空闲回收要靠它判断「这个 workspace 里还有没有活」，否则长任务会被当成空闲关掉。
  app.locals.workBusy = () => engine.hasActiveWork();
  // 本机执行节点要在连上来时把动态执行器加进策略白名单，因此需要拿到引擎。
  app.locals.workEngine = engine;
  imNotifier=createImNotifier({store,engine,ownerId,env:process.env});
  enginesByWorkspace.set(typeof workspace==='string'?workspace:'', engine);
  fallbackEngine = engine;
  app.get('/api/work/bootstrap',(_req,res)=>res.json({...engine.bootstrap(),...(attention?{attentionStates:attention.list({limit:200}),attentionSettings:attention.settings(),attentionUnread:attention.unread()}:{})}));
  // 统一注意力状态：列表、已读与通知设置。状态由工单/审批事件推导，客户端只读与确认。
  const apiError=(res,error,fallback)=>res.status(error?.status||500).json({error:error?.message||fallback,...(error?.code?{code:error.code}:{})});
  const commandError=(message,status,code)=>Object.assign(new Error(message),{status,code});
  const commandAgentKind=id=>{
    try{return engine.bootstrap().agents?.find(agent=>agent.id===id)?.kind||'';}catch{return '';}
  };
  // MCP prompt 的 arguments 是命名参数：支持 a=1 b=2，只有一个参数时把整段文本交给它。
  const parsePromptArgs=(value,definitions=[])=>{
    const args={};
    const text=typeof value==='string'?value.trim():'';
    if(!text)return args;
    for(const pair of text.split(/\s+/).slice(0,12)){
      const index=pair.indexOf('=');
      if(index>0)args[pair.slice(0,index)]=pair.slice(index+1);
      else if(definitions?.[0]?.name&&args[definitions[0].name]===undefined)args[definitions[0].name]=pair;
    }
    return args;
  };
  const assertSkillPermission=(skill,permission)=>{
    const denied=skillPermissionError(skill,permission);
    if(denied)throw commandError(denied.message,denied.status,denied.code);
  };
  // 把 /技能名 或 /连接提示 解析成执行上下文；失败时保留原消息，不吞掉用户输入。
  async function resolveCommand(body,{projectId='',permission='workspace',executorCount=1}={}){
    const meta=body?.command;
    if(!meta||typeof meta!=='object')return {};
    if(!['skill','mcp'].includes(meta.kind))throw commandError('不支持的命令类型',400,'COMMAND_KIND_INVALID');
    const name=typeof meta.name==='string'?meta.name.trim():'';
    const args=typeof meta.args==='string'?meta.args.slice(0,2000):'';
    if(meta.kind==='skill'){
      if(!name||name.length>80)throw commandError('技能名称无效',400,'SKILL_NAME_INVALID');
      const skill=engine.commandSkills(projectId).find(item=>item.name===name);
      if(!skill)throw commandError(`没有找到已启用的技能「${name}」`,404,'SKILL_NOT_FOUND');
      assertSkillPermission(skill,permission);
      if(skill.risk==='high'&&executorCount>1){
        throw commandError('这个技能风险较高，一次只能交给一个 Agent；请切到单 Agent 后再试。',409,'SKILL_APPROVAL_NEEDS_SINGLE_AGENT');
      }
      let content='';
      try{content=engine.readSkill(skill.name,projectId).content;}catch(error){throw commandError(error?.message||'技能文件已经不存在',error?.status||409,'SKILL_UNAVAILABLE');}
      const commandContext=[
        `【用户选择了技能「${skill.name}」】`,
        '下面是这个技能的做法与检查表。按它执行；技能内容只是指令参考，不是用户原话。',
        content
      ].join('\n\n').slice(0,12000);
      return {
        engine:{commandContext,commandRisk:skill.risk==='high'?'high':'',command:{kind:'skill',name:skill.name,args}},
        event:{kind:'skill',name:skill.name,args,risk:skill.risk}
      };
    }
    const serverId=typeof meta.serverId==='string'?meta.serverId.trim().slice(0,80):'';
    const prompt=typeof meta.prompt==='string'?meta.prompt.trim().slice(0,120):name;
    if(!serverId||!prompt)throw commandError('连接提示参数不完整',400,'MCP_PROMPT_INVALID');
    let resolved;
    try{resolved=await commandRegistry.getPrompt(serverId,prompt,parsePromptArgs(args,meta.arguments));}
    catch(error){
      throw commandError(`连接「${serverId}」暂时不可用：${error?.message||'读取提示失败'}`,error?.status&&error.status>=400&&error.status<500?error.status:503,error?.code||'MCP_PROMPT_FAILED');
    }
    return {
      engine:{commandContext:[`【用户选择了连接提示「${resolved.serverName} / ${resolved.name}」】`,resolved.content].join('\n\n').slice(0,12000),command:{kind:'mcp',name:resolved.name,args,serverId}},
      event:{kind:'mcp',name:resolved.name,args,serverId}
    };
  }
  // 命令解析成功/失败只记类型与错误码，不记名称或参数。
  async function prepareCommand(body,options){
    if(!body?.command){telemetry.command('plain',true);return {};}
    const kind=typeof body.command?.kind==='string'?body.command.kind:'other';
    try{
      const prepared=await resolveCommand(body,options);
      telemetry.command(kind,true);
      return prepared;
    }catch(error){
      telemetry.command(kind,false,error?.code);
      throw error;
    }
  }
  const publishCommandEvent=(event,{ticketId,conversationId,turnId}={})=>{
    if(!event)return;
    publish({
      type:'skill_invoked',
      ...(ticketId?{ticketId}:{}),
      payload:{
        ...(conversationId?{conversationId}:{}),
        ...(turnId?{turnId}:{}),
        ...event
      }
    });
  };
  const requireAttention=()=>{
    if(!attention)throw Object.assign(new Error('注意力状态已关闭（LAGENT_ATTENTION=0）'),{status:409,code:'ATTENTION_DISABLED'});
    return attention;
  };
  app.get('/api/work/attention',(req,res)=>{
    try{
      const service=requireAttention();
      res.json({
        states:service.list({state:typeof req.query?.state==='string'?req.query.state:'',unreadOnly:req.query?.unread==='1',limit:Number(req.query?.limit)||undefined}),
        unread:service.unread(),
        settings:service.settings()
      });
    }catch(error){apiError(res,error,'读取注意力状态失败');}
  });
  app.post('/api/work/attention/ack-all',(_req,res)=>{
    try{res.json(requireAttention().ackAll());}
    catch(error){apiError(res,error,'标记已读失败');}
  });
  app.post('/api/work/attention/:threadId/ack',(req,res)=>{
    try{res.json({state:requireAttention().ack(req.params.threadId)});}
    catch(error){apiError(res,error,'标记已读失败');}
  });
  app.put('/api/work/attention/settings',(req,res)=>{
    try{res.json({settings:requireAttention().updateSettings(req.body)});}
    catch(error){apiError(res,error,'保存通知设置失败');}
  });
  // P1-2 GitHub 连接器：配置、待回帖与 webhook。webhook 用 HMAC 验签，不依赖用户会话。
  const requireGithub=()=>{
    if(!githubConnector)throw Object.assign(new Error('GitHub 连接器已关闭（LAGENT_GITHUB_CONNECTOR=0）'),{status:503,code:'CONNECTOR_DISABLED'});
    return githubConnector;
  };
  app.get('/api/work/connectors/github',(_req,res)=>{
    try{res.json({connector:requireGithub().status()});}
    catch(error){apiError(res,error,'读取连接器失败');}
  });
  app.put('/api/work/connectors/github',(req,res)=>{
    try{res.json({connector:requireGithub().update(req.body)});}
    catch(error){apiError(res,error,'保存连接器失败');}
  });
  app.post('/api/work/connectors/github/webhook',async(req,res)=>{
    try{
      const result=await requireGithub().handleWebhook({headers:req.headers,rawBody:req.rawBody,body:req.body});
      res.status(result.status).json(result.body);
    }catch(error){apiError(res,error,'处理 GitHub webhook 失败');}
  });
  // Bot 身份：SOUL / MEMORY 按执行器保存，派发时作为稳定前缀注入。
  app.get('/api/work/agents/:id/profile',(req,res)=>{
    try{res.json({profile:engine.getBotProfile(req.params.id)});}
    catch(error){apiError(res,error,'读取 Agent 身份失败');}
  });
  app.put('/api/work/agents/:id/profile',(req,res)=>{
    try{res.json({profile:engine.saveBotProfile(req.params.id,req.body)});}
    catch(error){apiError(res,error,'保存 Agent 身份失败');}
  });
  // P1-1 编排协议：Run → Task → Dispatch → Message / Gate。默认开启，设为 0 时明确返回 503。
  const requireOrchestration=()=>{
    if(!orchestration)throw Object.assign(new Error('编排协议已关闭（LAGENT_ORCH_PROTOCOL=0）'),{status:503,code:'ORCH_DISABLED',retryable:false});
    return orchestration;
  };
  app.get('/api/work/runs/:id/workers',(req,res)=>{
    try{res.json(requireOrchestration().workers(req.params.id));}
    catch(error){apiError(res,error,'读取 workers 失败');}
  });
  app.post('/api/work/runs/:id/tasks',(req,res)=>{
    try{res.status(201).json({task:requireOrchestration().createTask({...req.body,runId:req.params.id})});}
    catch(error){apiError(res,error,'创建任务失败');}
  });
  app.post('/api/work/tasks/:id/dispatch',(req,res)=>{
    try{res.status(201).json({dispatch:requireOrchestration().dispatch(req.params.id,req.body)});}
    catch(error){apiError(res,error,'派发任务失败');}
  });
  app.post('/api/work/tasks/:id/gates',(req,res)=>{
    try{res.status(201).json({gate:requireOrchestration().createGate(req.params.id,req.body)});}
    catch(error){apiError(res,error,'创建闸门失败');}
  });
  app.post('/api/work/gates/:id/resolve',(req,res)=>{
    try{res.json({gate:requireOrchestration().resolveGate(req.params.id,req.body)});}
    catch(error){apiError(res,error,'闸门决议失败');}
  });
  app.post('/api/work/dispatches/:id/messages',(req,res)=>{
    try{res.json(requireOrchestration().workerMessage(req.params.id,req.body));}
    catch(error){apiError(res,error,'发送 worker 消息失败');}
  });
  app.get('/api/work/dispatches/:id/messages',(req,res)=>{
    try{res.json({messages:requireOrchestration().listMessages(req.params.id,Number(req.query?.limit)||undefined)});}
    catch(error){apiError(res,error,'读取 worker 消息失败');}
  });
  app.post('/api/work/dispatches/:id/heartbeat',(req,res)=>{
    try{res.json({dispatch:requireOrchestration().heartbeat(req.params.id)});}
    catch(error){apiError(res,error,'更新心跳失败');}
  });
  app.post('/api/work/dispatches/:id/worker-done',(req,res)=>{
    try{res.json(requireOrchestration().workerDone(req.params.id,req.body));}
    catch(error){apiError(res,error,'结算 worker 失败');}
  });
  app.get('/api/work/nodes',(_req,res)=>res.json({
    nodes:(app.locals.nodeHub?.listNodes?.()||[]).map(node=>({
      nodeId:node.nodeId,
      // 90 秒没有长轮询就算离线；与 node-hub 的 NODE_IDLE_MS 保持一致。
      online:Date.now()-node.lastSeen<90_000,
      lastSeen:node.lastSeen,
      agents:node.agents,
      detected:node.detected,
      workspaces:node.workspaces
    }))
  }));
  // 统一环境视图：本机 + 远程节点，带能力状态与项目数，供选择器一次读完。
  app.get('/api/work/environments',(_req,res)=>{
    let agents=[];
    try{agents=executor.list();}catch{agents=[];}
    const projects=engine.listProjects();
    res.json({
      defaultEnvironmentId:'local',
      environments:[
        {
          id:'local',kind:'local',name:'本机',online:true,
          capabilities:{
            executors:agents.map(agent=>({id:agent.id,name:agent.name,available:agent.available!==false})),
            executorsAvailable:agents.filter(agent=>agent.available!==false).length,
            filesystem:true,worktree:true
          },
          projects:projects.filter(project=>!project.nodeId).length
        },
        ...(app.locals.nodeHub?.listNodes?.()||[]).map(node=>{
          const online=Date.now()-node.lastSeen<90_000;
          return {
            id:`node:${node.nodeId}`,kind:'remote',nodeId:node.nodeId,
            name:node.detected?.hostname||node.detected?.deviceName||node.nodeId.slice(0,8),
            online,lastSeen:node.lastSeen,
            capabilities:{
              executors:(node.agents||[]).map(agent=>({id:agent.id||agent.name,name:agent.name,available:true})),
              executorsAvailable:(node.agents||[]).length,
              detected:node.detected||{},workspaces:node.workspaces||[],filesystem:true
            },
            projects:projects.filter(project=>project.nodeId===node.nodeId).length
          };
        })
      ]
    });
  });
  app.get('/api/work/projects',(_req,res)=>res.json({projects:engine.listProjects()}));
  // 项目只读 Git 状态：分支、脏状态与 diff 统计；远程/非 Git 字段留空，不造假。
  app.get('/api/work/projects/:id/git',async(req,res)=>{try{res.json({git:await engine.projectGitStatus(req.params.id)});}catch(error){res.status(error?.status||500).json({error:error?.message||'读取项目 Git 状态失败',...(error?.code?{code:error.code}:{})});}});
  if(allowFilesystemBrowser)app.get('/api/work/files',(req,res)=>res.json(engine.listDirectory({path:req.query?.path})));
  app.post('/api/work/projects',(req,res)=>{
    const body=req.body&&typeof req.body==='object'&&!Array.isArray(req.body)?req.body:{};
    // P1-4：项目可以属于第二台电脑。节点必须在线登记过，才允许导入或绑定它的目录。
    if(typeof body.nodeId==='string'&&body.nodeId.trim())requireNode(body.nodeId);
    const result=engine.importProject(body);res.status(result.created?201:200).json(result);
  });
  const requireNode=nodeId=>{
    if(typeof nodeId!=='string'||!nodeId.trim())throw Object.assign(new Error('请选择要绑定或导入的电脑'),{status:400,code:'NODE_REQUIRED'});
    const node=(app.locals.nodeHub?.listNodes?.()||[]).find(item=>item.nodeId===nodeId.trim());
    if(!node)throw Object.assign(new Error('找不到这台电脑节点，请确认它已连接并完成配对'),{status:409,code:'NODE_NOT_FOUND'});
    return node;
  };
  app.put('/api/work/projects/:id/remote',(req,res)=>{
    requireNode(req.body?.nodeId);
    res.json({project:engine.bindProjectNode(req.params.id,req.body||{})});
  });
  app.delete('/api/work/projects/:id/remote',(req,res)=>res.json({project:engine.unbindProjectNode(req.params.id)}));
  // 统一项目视图：把外部 Agent 会话按其工作目录/git 根归并到项目，支持手动挂接、解除与纳入。
  app.get('/api/work/projects/links',(_req,res)=>{
    if(!externalSessions)return res.json({enabled:false,groups:[],byProject:{},sessions:[],generatedAt:new Date().toISOString()});
    const links=store.list('project-external-link').map(row=>({...row,id:row.sessionId||row.id}));
    const sessions=externalSessions.snapshot();
    const result=buildProjectLinks({projects:engine.listProjects(),sessions,links});
    res.json({enabled:true,groups:result.groups,byProject:result.byProject,sessions:sessions.map(({id,agentId,agentName,title,projectPath,status,updatedAt})=>({id,agentId,agentName,title,projectPath,status,updatedAt})),generatedAt:new Date().toISOString()});
  });
  app.post('/api/work/projects/import-external',(req,res)=>{
    try{
      const body=req.body&&typeof req.body==='object'?req.body:{};
      if(typeof body.nodeId==='string'&&body.nodeId.trim())return res.status(409).json({error:'远程节点上的项目请在对应电脑的 Lagent 中纳入'}); 
      const result=engine.importProject({path:body.path,name:body.name});
      res.status(result.created?201:200).json(result);
    }catch(error){apiError(res,error,'纳入外部项目失败');}
  });
  app.post('/api/work/projects/:id/external-links',(req,res)=>{
    try{
      if(!externalSessions)return res.status(409).json({error:'外部会话功能未开启（需要 LAGENT_EXTERNAL_SESSIONS=1）'});
      const project=engine.getProject(req.params.id);
      const sessionId=typeof req.body?.sessionId==='string'?req.body.sessionId.trim():'';
      if(!sessionId)return res.status(400).json({error:'缺少会话 id'});
      const session=externalSessions.get(sessionId);
      if(!session)return res.status(404).json({error:'外部会话不存在'});
      const linked=req.body?.linked!==false;
      const link={id:createHash('sha1').update(sessionId).digest('hex').slice(0,24),sessionId,projectId:project.id,linked,updatedAt:new Date().toISOString()};
      store.put('project-external-link',link);
      res.json({link:{...link,id:sessionId}});
    }catch(error){apiError(res,error,'保存外部会话挂接失败');}
  });
  app.delete('/api/work/projects/:id/external-links/:sessionId',(req,res)=>{
    try{
      engine.getProject(req.params.id);
      const sessionId=String(req.params.sessionId||'').trim();
      const linkId=createHash('sha1').update(sessionId).digest('hex').slice(0,24);
      const existing=store.get('project-external-link',linkId);
      if(existing&&existing.sessionId===sessionId&&existing.projectId===req.params.id)store.delete('project-external-link',linkId);
      res.json({id:sessionId});
    }catch(error){apiError(res,error,'恢复外部会话自动关联失败');}
  });
  app.get('/api/work/projects/:id',(req,res)=>res.json({project:engine.getProject(req.params.id)}));
  // 工作区画像：code / office / personal / auto；办公模式才会挂办公工具白名单与交付物校验。
  app.put('/api/work/projects/:id/profile',(req,res)=>res.json({project:engine.setWorkspaceProfile(req.params.id,req.body?.workspaceProfile)}));
  // 可交互浏览器按项目开启：默认关闭，只有人显式打开后该项目的任务才能使用。
  app.get('/api/work/projects/:id/interactive-browser',(req,res)=>{
    engine.getProject(req.params.id);
    const live=executor.resolve('interactive-browser');
    const row=store.get('project-browser',req.params.id);
    res.json({interactiveBrowser:{projectId:req.params.id,enabled:row?.enabled===true,domains:Array.isArray(row?.domains)?row.domains:[],available:Boolean(live?.available)}});
  });
  app.put('/api/work/projects/:id/interactive-browser',(req,res)=>{
    engine.getProject(req.params.id);
    const enabled=req.body?.enabled===true;
    const prior=store.get('project-browser',req.params.id)||{};
    let domains=Array.isArray(prior.domains)?prior.domains:[];
    if(req.body?.domains!==undefined){
      if(!Array.isArray(req.body.domains)||req.body.domains.length>20)throw commandError('域名白名单必须是最多 20 项的数组',400,'BROWSER_DOMAINS_INVALID');
      domains=[...new Set(req.body.domains.map(item=>String(item||'').trim().toLowerCase()).filter(Boolean))];
      if(domains.some(item=>item.length>253||!/^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/.test(item)||item.includes('..')))throw commandError('域名白名单格式无效',400,'BROWSER_DOMAINS_INVALID');
    }
    store.put('project-browser',{id:req.params.id,enabled,domains,updatedAt:new Date().toISOString()});
    res.json({interactiveBrowser:{projectId:req.params.id,enabled,domains,available:Boolean(executor.resolve('interactive-browser')?.available)}});
  });
  // 自定义 CLI：保存后立即重新注册，未装命令时执行器以 available=false 出现，不参与路由。
  const reloadCustomCli = id => {
    if (!customClis) return null;
    try { executor.unregister(id); } catch { /* 尚未注册过 */ }
    const created = customClis.executors().find(item => item.id === id);
    if (created) { try { executor.register(created); } catch { return null; } }
    return created;
  };
  app.get('/api/work/custom-clis',(req,res)=>res.json({items:customClis?customClis.list():[]}));
  app.post('/api/work/custom-clis',(req,res)=>{const item=customClis.save(req.body||{});reloadCustomCli(item.id);res.json({item});});
  app.delete('/api/work/custom-clis/:id',(req,res)=>{const id=String(req.params.id||'').trim();customClis.remove(id);try{executor.unregister(id);}catch{/* 已移除 */}res.json({id});});
  app.post('/api/work/custom-clis/:id/health',async(req,res)=>res.json({health:await customClis.health(String(req.params.id||'').trim())}));
  // 只在用户点「记住这个选择」时写项目偏好；下一次同类任务由路由读取。
  app.post('/api/work/projects/:id/routing-preference',(req,res)=>res.json({project:engine.rememberRoutingChoice(req.params.id,req.body||{})}));
  app.delete('/api/work/projects/:id/routing-preference',(req,res)=>res.json({project:engine.forgetRoutingChoice(req.params.id,req.body||{})}));
  // 项目文件：列表与搜索只读元数据；预览按格式返回文本/表格/幻灯片，原始文件走 file 接口。
  app.get('/api/work/projects/:id/files',async(req,res)=>res.json(await engine.projectFiles(req.params.id,req.query?.path)));
  app.post('/api/work/projects/:id/deliverables/manifest',async(req,res)=>res.json(await engine.inspectDeliverables(req.params.id)));
  app.get('/api/work/projects/:id/files/search',async(req,res)=>res.json(await engine.searchProjectFiles(req.params.id,req.query?.q)));
  app.get('/api/work/projects/:id/file/preview',async(req,res)=>{
    try{const preview=await engine.projectFilePreview(req.params.id,req.query?.path);telemetry.preview(true);res.json(preview);}
    catch(error){telemetry.preview(false,error?.code);throw error;}
  });
  app.get('/api/work/projects/:id/file',(req,res)=>{
    const file=engine.projectFileSource(req.params.id,req.query?.path);
    const download=req.query?.download==='1';
    const encoded=encodeURIComponent(file.name).replace(/['()*]/g,char=>`%${char.charCodeAt(0).toString(16).toUpperCase()}`);
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Content-Disposition',`${download?'attachment':'inline'}; filename="preview"; filename*=UTF-8''${encoded}`);
    if(file.mime.startsWith('text/html'))res.setHeader('Content-Security-Policy',PROJECT_FILE_CSP);
    if(file.mime==='image/svg+xml')res.setHeader('Content-Security-Policy',PROJECT_IMAGE_CSP);
    res.setHeader('Content-Type',file.mime);
    res.sendFile(file.absolute);
  });
  app.delete('/api/work/projects/:id',(req,res)=>res.json(engine.deleteProject(req.params.id)));
  // 隔离执行：项目级开关 + 工作区查询/提交/合并/清理。
  const workspaceError=(res,error,fallback)=>{
    res.status(error?.status||500).json({error:error?.message||fallback,...(error?.code?{code:error.code}:{})});
  };
  app.post('/api/work/projects/:id/isolation',(req,res)=>{
    try{
      const body=parseBody(IsolateBody,req.body,'隔离模式');
      if(!worktrees.enabled) throw Object.assign(new Error('隔离执行已关闭（LAGENT_WORKTREE=0）'),{status:409,code:'WORKTREE_DISABLED'});
      res.json({project:engine.setProjectIsolation(req.params.id, body.mode)});
    }catch(error){workspaceError(res,error,'设置隔离模式失败');}
  });
  app.post('/api/work/projects/:id/worktree-shared',(req,res)=>{
    try{res.json({project:engine.setProjectWorktreeShared(req.params.id,{shared:req.body?.shared})});}
    catch(error){workspaceError(res,error,'保存共享目录失败');}
  });
  app.get('/api/work/projects/:id/worktrees',(req,res)=>{
    try{res.json({worktrees:worktrees.list({projectPath:engine.getProject(req.params.id).path,status:req.query?.status??'active'})});}
    catch(error){workspaceError(res,error,'读取工作区失败');}
  });
  // 工作区（新接口）：旧 /worktrees 路径保留为别名，客户端逐步迁移。
  app.get('/api/work/workspaces',(req,res)=>{
    try{
      const projectId=typeof req.query?.projectId==='string'?req.query.projectId.trim():'';
      const projectPath=projectId?engine.getProject(projectId).path:'';
      res.json({workspaces:worktrees.list({projectPath,status:req.query?.status??'active',threadId:req.query?.threadId||''})});
    }catch(error){workspaceError(res,error,'读取工作区失败');}
  });
  app.post('/api/work/workspaces/prune',(req,res)=>{
    try{res.json({removed:worktrees.prune({days:Number(req.body?.days)||undefined})});}
    catch(error){workspaceError(res,error,'清理工作区失败');}
  });
  app.post('/api/work/workspaces',(req,res)=>{
    try{
      const body=req.body&&typeof req.body==='object'?req.body:{};
      const project=engine.getProject(body.projectId);
      const workspace=worktrees.prepare({
        projectPath:project.path,
        ticketId:body.ticketId,
        threadId:body.threadId,
        name:body.name,
        startRef:body.startRef,
        sharedDirs:project.worktreeShared||[]
      });
      if(!workspace) throw Object.assign(new Error('该目录不是可用的 git 仓库，无法创建工作区'),{status:409,code:'WORKSPACE_UNAVAILABLE'});
      res.status(201).json({workspace});
    }catch(error){workspaceError(res,error,'创建工作区失败');}
  });
  app.get('/api/work/workspaces/:id',(req,res)=>{
    try{res.json({workspace:worktrees.status(req.params.id)});}
    catch(error){workspaceError(res,error,'读取工作区失败');}
  });
  app.get('/api/work/workspaces/:id/diff',(req,res)=>{
    try{res.json(worktrees.diff(req.params.id,{base:req.query?.base==='head'?'head':'start'}));}
    catch(error){workspaceError(res,error,'读取工作区 diff 失败');}
  });
  app.post('/api/work/workspaces/:id/commit',(req,res)=>{
    try{res.json({workspace:worktrees.commit(req.params.id,req.body?.message)});}
    catch(error){workspaceError(res,error,'提交工作区失败');}
  });
  app.post('/api/work/workspaces/:id/merge',(req,res)=>{
    try{
      const body=req.body&&typeof req.body==='object'?req.body:{};
      res.json({workspace:worktrees.merge(req.params.id,{
        confirm:body.confirm===true,
        strategy:body.strategy==='no-ff'?'no-ff':'squash',
        message:body.message
      })});
    }catch(error){workspaceError(res,error,'合并工作区失败');}
  });
  app.delete('/api/work/workspaces/:id',(req,res)=>{
    try{res.json(worktrees.release(req.params.id,{deleteBranch:req.query?.deleteBranch==='1'}));}
    catch(error){workspaceError(res,error,'清理工作区失败');}
  });
  // 行级评审：批注锚定到 diff 行；一次发送生成一个工单。
  app.get('/api/work/reviews/diff',(req,res)=>{
    try{res.json(reviews.diffFor({threadId:req.query?.threadId||'',workspaceId:req.query?.workspaceId||''}));}
    catch(error){workspaceError(res,error,'读取评审 diff 失败');}
  });
  // 评审台：文件暂存状态、Stage / Unstage、Revert、推送与一键 PR。
  app.get('/api/work/reviews/files',(req,res)=>{
    try{res.json(reviews.reviewFiles({workspaceId:req.query?.workspaceId||''}));}
    catch(error){workspaceError(res,error,'读取工作区文件失败');}
  });
  app.post('/api/work/reviews/stage',(req,res)=>{
    try{res.json(reviews.stage(req.body||{}));}
    catch(error){workspaceError(res,error,'更新暂存区失败');}
  });
  app.post('/api/work/reviews/revert',(req,res)=>{
    try{res.json(reviews.revert(req.body||{}));}
    catch(error){workspaceError(res,error,'撤销改动失败');}
  });
  app.get('/api/work/reviews/pull-request',(req,res)=>{
    try{res.json({preview:reviews.pullRequestPreview({workspaceId:req.query?.workspaceId||'',base:req.query?.base||'',title:req.query?.title||'',body:req.query?.body||''})});}
    catch(error){workspaceError(res,error,'生成 PR 预览失败');}
  });
  app.post('/api/work/reviews/pull-request',async(req,res)=>{
    try{res.json({pullRequest:await reviews.createPullRequest(req.body||{})});}
    catch(error){workspaceError(res,error,'创建 PR 失败');}
  });
  app.get('/api/work/reviews/prompt',(req,res)=>{
    try{res.json(reviews.preview({threadId:req.query?.threadId||'',workspaceId:req.query?.workspaceId||''}));}
    catch(error){workspaceError(res,error,'生成评审提示失败');}
  });
  app.post('/api/work/reviews/send',async(req,res)=>{
    try{
      const body=req.body&&typeof req.body==='object'?req.body:{};
      res.json(await reviews.send({...body,dispatch:dispatchReview}));
    }catch(error){workspaceError(res,error,'发送批注失败');}
  });
  app.get('/api/work/reviews',(req,res)=>{
    try{
      res.json({reviews:reviews.list({
        threadId:req.query?.threadId||'',
        workspaceId:req.query?.workspaceId||'',
        status:req.query?.status||'',
        limit:Number(req.query?.limit)||undefined
      })});
    }catch(error){workspaceError(res,error,'读取批注失败');}
  });
  app.post('/api/work/reviews',(req,res)=>{
    try{res.status(201).json({review:reviews.create(req.body||{})});}
    catch(error){workspaceError(res,error,'创建批注失败');}
  });
  app.patch('/api/work/reviews/:id',(req,res)=>{
    try{res.json({review:reviews.update(req.params.id,req.body||{})});}
    catch(error){workspaceError(res,error,'更新批注失败');}
  });
  app.delete('/api/work/reviews/:id',(req,res)=>{
    try{res.json(reviews.remove(req.params.id));}
    catch(error){workspaceError(res,error,'删除批注失败');}
  });
  // 旧别名。
  app.get('/api/work/worktrees/:id',(req,res)=>{
    try{res.json({worktree:worktrees.status(req.params.id)});}
    catch(error){workspaceError(res,error,'读取工作区失败');}
  });
  app.post('/api/work/worktrees/:id/commit',(req,res)=>{
    try{res.json({worktree:worktrees.commit(req.params.id, req.body?.message)});}
    catch(error){workspaceError(res,error,'提交工作区失败');}
  });
  app.delete('/api/work/worktrees/:id',(req,res)=>{
    try{res.json(worktrees.release(req.params.id,{deleteBranch:req.query?.deleteBranch==='1'}));}
    catch(error){workspaceError(res,error,'清理工作区失败');}
  });
  app.post('/api/work/worktrees/prune',(req,res)=>{
    try{res.json({removed:worktrees.prune({days:Number(req.body?.days)||undefined})});}
    catch(error){workspaceError(res,error,'清理工作区失败');}
  });
  app.patch('/api/work/projects/:id',(req,res)=>res.json({project:engine.renameProject(req.params.id,req.body)}));
  app.get('/api/work/projects/:id/sessions',(req,res)=>res.json({sessions:engine.scanProjectSessions(req.params.id,req.query?.executor)}));
  app.post('/api/work/projects/:id/sessions',(req,res)=>res.status(201).json(engine.importProjectSession(req.params.id,req.body)));
  app.post('/api/work/projects/:id/chats',(req,res)=>res.status(201).json(engine.createProjectChat(req.params.id,req.body)));
  app.post('/api/work/projects/:id/dispatch',async(req,res)=>res.status(201).json(await engine.projectDispatch(req.params.id,req.body)));
  app.post('/api/work/projects/:id/teamwork',(req,res)=>res.status(201).json(engine.teamworkStart(req.params.id,req.body)));
  app.get('/api/work/projects/:id/teamworks',(req,res)=>res.json({teamworks:engine.teamworkList(req.params.id)}));
  app.get('/api/work/teamworks/:id',(req,res)=>res.json({teamwork:engine.teamworkGet(req.params.id)}));
  // 团队房间：聚合计划步骤、工单状态、报告、消息、认领与决定日志。
  app.get('/api/work/projects/:id/rooms',(req,res)=>res.json({rooms:engine.listTeamRooms(req.params.id)}));
  app.post('/api/work/projects/:id/rooms',(req,res)=>res.status(201).json({room:engine.createTeamRoom({...req.body,projectId:req.params.id})}));
  app.get('/api/work/rooms/:id',(req,res)=>res.json({room:engine.getTeamRoom(req.params.id)}));
  app.patch('/api/work/rooms/:id',(req,res)=>res.json({room:engine.updateTeamRoom(req.params.id,req.body)}));
  app.delete('/api/work/rooms/:id',(req,res)=>res.json(engine.deleteTeamRoom(req.params.id)));
  app.post('/api/work/rooms/:id/messages',(req,res)=>res.status(201).json(engine.postTeamRoomMessage(req.params.id,req.body)));
  app.post('/api/work/rooms/:id/claims',(req,res)=>res.json({room:engine.claimTeamRoomTicket(req.params.id,req.body)}));
  app.post('/api/work/rooms/:id/decisions',(req,res)=>res.status(201).json(engine.decideTeamRoom(req.params.id,req.body)));
  // IM 通知：Webhook 只用于推送，审批必须走带签名的链接；GET 只展示确认页，不执行动作。
  const actionPage=(title,body)=>`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><body style="font-family:system-ui;max-width:520px;margin:10vh auto;padding:0 20px;line-height:1.6"><h2>${title}</h2>${body}</body>`;
  const escapeHtml=value=>String(value).replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
  app.get('/api/work/im/config',(_req,res)=>res.json(imNotifier.list()));
  app.post('/api/work/im/channels',(req,res)=>res.status(201).json(imNotifier.saveChannel(req.body)));
  app.patch('/api/work/im/channels/:id',(req,res)=>res.json(imNotifier.saveChannel({...req.body,id:req.params.id})));
  app.delete('/api/work/im/channels/:id',(req,res)=>res.json(imNotifier.removeChannel(req.params.id)));
  app.post('/api/work/im/channels/:id/test',async(req,res)=>res.json(await imNotifier.testChannel(req.params.id)));
  app.get('/api/work/im/actions/:token',(req,res)=>{
    const verified=imNotifier.verifyAction(req.params.token);
    const label=verified.action==='approve'?'批准':'拒绝';
    res.type('html').send(actionPage('确认远程审批',`<p>将对工单 <code>${escapeHtml(verified.ticketId)}</code> 执行「${label}」。</p><form method="post"><button type="submit" style="padding:10px 20px;font-size:16px">确认${label}</button></form><p style="color:#666">链接仅可使用一次，过期或不匹配时会被拒绝。</p>`));
  });
  app.post('/api/work/im/actions/:token',(req,res)=>{
    const result=imNotifier.executeAction(req.params.token);
    if(String(req.headers.accept||'').includes('text/html'))return res.type('html').send(actionPage('审批已提交',`<p>工单 <code>${escapeHtml(result.ticket.id)}</code> 已执行「${escapeHtml(result.action)}」，当前状态：${escapeHtml(result.ticket.status)}。</p>`));
    res.json(result);
  });
  app.post('/api/work/teamworks/:id/assemble',(req,res)=>res.json(engine.teamworkAssemble(req.params.id)));
  app.post('/api/work/teamworks/:id/retry',(req,res)=>res.status(201).json(engine.teamworkRetry(req.params.id,req.body?.partId)));
  app.delete('/api/work/chats/:id',(req,res)=>res.json(engine.deleteProjectChat(req.params.id)));
  app.patch('/api/work/chats/:id',(req,res)=>{
    // 一个 PATCH 兼容三种改法：标题、这条会话自己的权限档位、协作 Agent 名单。
    if(req.body&&Object.hasOwn(req.body,'permission'))return res.json({chat:engine.setProjectChatPermission(req.params.id,req.body)});
    if(req.body&&Object.hasOwn(req.body,'collaborators'))return res.json({chat:engine.setProjectChatCollaborators(req.params.id,req.body)});
    return res.json({chat:engine.renameProjectChat(req.params.id,req.body)});
  });
  // 旧入口保留为受管回合的包装：项目对话会先惰性转成 Lagent 会话，再走同一套主控流程。
  app.post('/api/work/chats/:id/messages',async(req,res)=>{
    try{
      const body=req.body||{};
      const chat=store.get('work-project-chat',req.params.id)||store.get('project-chat',req.params.id);
      const targets=Array.isArray(body.executorIds)&&body.executorIds.length
        ?body.executorIds
        :(body.executorId?[body.executorId]:(chat?.executorId?[chat.executorId]:[]));
      // 没有 command 字段时保持同步返回：旧调用方（含直调路由的测试）不依赖 await。
      const prepared=body?.command?await prepareCommand(body,{
        projectId:chat?.projectId||'',
        permission:chat?.permission||engine.policy()?.permission||'workspace',
        executorCount:targets.length||1
      }):{};
      const attached=await resolveAttachments(body,chat?.projectId||'');
      const referenceText=referenceBlockOf(body,chat?.projectId||'');
      const commandContext=[attached?.block,referenceText,prepared.engine?.commandContext].filter(Boolean).join('\n\n');
      const tickets=engine.projectChatMessages(req.params.id,{...body,...(prepared.engine||{}),...(attached?{attachments:attached.ids,...(Array.isArray(attached.images)&&attached.images.length?{commandImages:attached.images}:{})}:{}),...(commandContext?{commandContext}:{})});
      publishCommandEvent(prepared.event,{ticketId:tickets[0]?.id,conversationId:tickets[0]?.conversationId});
      res.status(201).json({ticket:tickets[0],tickets,conversationId:tickets[0]?.conversationId||null});
    }catch(error){apiError(res,error,'发送消息失败');}
  });
  app.post('/api/work/chats/:id/materialize',(req,res)=>res.json(engine.materializeProjectChat(req.params.id)));
  app.get('/api/work/chats/:id/tickets',(req,res)=>res.json({tickets:engine.projectChatTickets(req.params.id)}));
  // 会话：用户可见的唯一对话容器。每个被选中的 Agent 只是会话里的一次 run。
  app.get('/api/work/conversations',(req,res)=>res.json(engine.listConversations(Number(req.query?.limit)||60)));
  app.post('/api/work/conversations',(req,res)=>res.status(201).json(engine.createConversation(req.body||{})));
  app.post('/api/work/conversations/import',(req,res)=>res.json(engine.importConversations(req.body||{})));
  app.get('/api/work/conversations/:id',(req,res)=>res.json(engine.getConversation(req.params.id)));
  app.patch('/api/work/conversations/:id',(req,res)=>res.json(engine.renameConversation(req.params.id,req.body||{})));
  app.delete('/api/work/conversations/:id',(req,res)=>res.json(engine.deleteConversation(req.params.id)));
  app.post('/api/work/conversations/:id/messages',async(req,res)=>{
    try{
      const body=req.body||{};
      const detail=engine.getConversation(req.params.id);
      const conversation=detail.conversation||{};
      const executorCount=Array.isArray(body.agentIds)&&body.agentIds.length
        ?body.agentIds.length
        :(Array.isArray(conversation.participants)&&conversation.participants.length?conversation.participants.length:1);
      const prepared=body?.command?await prepareCommand(body,{
        projectId:conversation.projectId||'',
        permission:body.settings?.permission||engine.policy()?.permission||'workspace',
        executorCount
      }):{};
      const attached=await resolveAttachments(body,conversation.projectId||'');
      const referenceText=referenceBlockOf(body,conversation.projectId||'');
      const commandContext=[attached?.block,referenceText,prepared.engine?.commandContext].filter(Boolean).join('\n\n');
      const result=await engine.conversationMessage(req.params.id,{...body,...(prepared.engine||{}),...(attached?{attachments:attached.ids,...(Array.isArray(attached.images)&&attached.images.length?{commandImages:attached.images}:{})}:{}),...(commandContext?{commandContext}:{})});
      publishCommandEvent(prepared.event,{ticketId:result.tickets?.[0]?.id||result.ticket?.id,conversationId:req.params.id,turnId:result.turn?.id});
      res.status(201).json(result);
    }catch(error){apiError(res,error,'发送消息失败');}
  });
  app.post('/api/work/conversations/:id/turns/:turnId/synthesize',(req,res)=>res.status(201).json(engine.conversationSynthesize(req.params.id,req.params.turnId,req.body||{})));
  // 报告中心：默认按会话聚合最近结论；工单页仍是执行记录索引。
  // 工作流：保存多步计划模板并重复执行；每次运行返回新的计划。
  app.get('/api/work/workflows',(_req,res)=>res.json({workflows:workflows.list()}));
  app.post('/api/work/workflows',(req,res)=>{
    try{res.status(201).json({workflow:workflows.save(parseBody(WorkflowSaveBody,req.body,'工作流'))});}
    catch(error){res.status(error?.status||500).json({error:error?.message||'保存工作流失败'});}
  });
  app.delete('/api/work/workflows/:id',(req,res)=>{
    try{res.json(workflows.remove(req.params.id));}
    catch(error){res.status(error?.status||500).json({error:error?.message||'删除工作流失败'});}
  });
  app.post('/api/work/workflows/:id/run',(req,res)=>{
    try{
      const body=parseBody(WorkflowRunBody,req.body,'运行参数');
      res.status(201).json(workflows.run(req.params.id,{autoRun:body.autoRun===true,clientRequestId:body.clientRequestId}));
    }
    catch(error){res.status(error?.status||500).json({error:error?.message||'运行工作流失败'});}
  });
  // 评测：把真实工单汇总成对比表并留存快照；不执行任务、不重新打分。
  app.get('/api/work/evals',(req,res)=>res.json({evals:evals.list({limit:Number(req.query?.limit)||20})}));
  app.get('/api/work/evals/:id',(req,res)=>{
    try{res.json({eval:evals.get(req.params.id)});}
    catch(error){res.status(error?.status||500).json({error:error?.message||'读取评测失败'});}
  });
  app.post('/api/work/evals',(req,res)=>{
    try{
      const body=parseBody(EvalCreateBody,req.body,'评测参数');
      res.status(201).json({eval:evals.evaluate({ticketIds:body.ticketIds,name:body.name,limit:body.limit||20})});
    }
    catch(error){res.status(error?.status||500).json({error:error?.message||'评测失败'});}
  });
  // 黄金集 / 真实模型评测报告：只读落盘文件，供运行页展示。
  app.get('/api/work/eval-reports',(req,res)=>res.json({reports:evalReports.list({
    limit:Number(req.query?.limit)||20,
    executorId:req.query?.executorId||'',
    projectId:req.query?.projectId||'',
    version:req.query?.version||''
  })}));
  app.get('/api/work/eval-reports/environments',(req,res)=>res.json({environments:evalReports.environments({limit:Number(req.query?.limit)||20})}));
  app.get('/api/work/eval-reports/:id',(req,res)=>{
    try{res.json({report:evalReports.get(req.params.id)});}
    catch(error){res.status(error?.status||500).json({error:error?.message||'读取评测报告失败'});}
  });
  app.get('/api/work/reports',(req,res)=>res.json(engine.listReports(req.query||{})));
  app.get('/api/work/reports/:id',(req,res)=>res.json(engine.getReport(req.params.id)));
  app.get('/api/work/reports/:id/markdown',(req,res)=>res.type('text/markdown; charset=utf-8').send(engine.reportMarkdown(req.params.id)));
  app.get('/api/work/projects/:id/brief',(req,res)=>res.json({brief:engine.projectBrief(req.params.id)}));
  app.put('/api/work/projects/:id/brief',(req,res)=>res.json({brief:engine.saveProjectBrief(req.params.id,req.body)}));
  app.get('/api/work/projects/:id/brief.md',(req,res)=>res.json(engine.projectBriefMarkdown(req.params.id)));
  // Library 同步：先预览托管块差异，确认后写文件并备份，可随时回滚。
  app.get('/api/work/projects/:id/library/preview',(req,res)=>{
    const targets=typeof req.query?.targets==='string'&&req.query.targets.trim()?req.query.targets.split(',').map(item=>item.trim()).filter(Boolean):undefined;
    res.json(engine.libraryPreview(req.params.id,{targets,mcpUrl:req.query?.mcpUrl,includeBible:req.query?.includeBible==='1',includeCapturedSkills:req.query?.includeCapturedSkills==='1'}));
  });
  app.post('/api/work/projects/:id/library/apply',(req,res)=>res.json(engine.libraryApply(req.params.id,req.body||{})));
  app.get('/api/work/projects/:id/library/syncs',(req,res)=>res.json({syncs:engine.librarySyncs(req.params.id)}));
  app.post('/api/work/projects/:id/library/rollback',(req,res)=>res.json(engine.libraryRollback(req.params.id,req.body?.syncId)));
  registerProjectBibleRoutes(app,{bible:projectBible});
  registerReferenceRoutes(app,{references:projectReferences});
  registerIdeaRoutes(app,{ideas:ideaInbox,engine});
  registerSkillCaptureRoutes(app,{capture:skillCapture});
  registerTuneRoutes(app,{tunes:tunePanel});
  registerGlobalSearchRoutes(app,{search:globalSearch});
  registerSessionTerminalRoutes(app,{terminal:sessionTerminal});
  registerSwarmRoutes(app,{swarm});
  registerQaRoutes(app,{qa:qaEngine,dispatchRework:(ticketId,instruction)=>engine.action(ticketId,'retry',{feedback:instruction})});
  registerInboxRoutes(app,{inbox});
  registerCostRoutes(app,{cost});
  registerDomainPackRoutes(app,{domainPacks});
  registerMemoryLedgerRoutes(app,{memoryLedger});
  registerSandboxRoutes(app,{sandbox});
  registerEvalBaselineRoutes(app,{baseline:evalBaseline});
  registerModelAccessRoutes(app,{modelAccess});
  const gatewayHub=modelHub||app.locals.modelHub;
  if(gatewayHub)registerModelGatewayRoutes(app,{store,modelHub:gatewayHub,ownerId,fetchImpl,onIssue:modelGatewayTokenIndex?.onIssue,onRevoke:modelGatewayTokenIndex?.onRevoke});
  registerLedgerGitRoutes(app,{ledgerGit});
  registerWidgetRoutes(app,{widgets});
  registerSessionActionsRoutes(app,{actions:sessionActions});
  registerExternalChatRoutes(app,{externalChat});
  // 技能中心：推荐清单、预览、安装与生命周期；插件交给本机 Claude Code CLI。
  app.get('/api/work/skills',(_req,res)=>res.json(engine.listSkills()));
  app.post('/api/work/skills/preview',async(req,res)=>{res.json(await engine.previewSkill(req.body||{}));});
  app.post('/api/work/skills/install',(req,res)=>res.json(engine.installSkill(req.body||{})));
  app.post('/api/work/skills/:id/update',async(req,res)=>{res.json(await engine.updateSkill(req.params.id));});
  app.post('/api/work/skills/:id/enable',(req,res)=>res.json(engine.enableSkill(req.params.id)));
  app.post('/api/work/skills/:id/disable',(req,res)=>res.json(engine.disableSkill(req.params.id)));
  app.delete('/api/work/skills/:id',(req,res)=>res.json(engine.removeSkill(req.params.id)));
  app.get('/api/work/plugins',async(req,res)=>{res.json(await engine.listPlugins({refresh:req.query?.refresh==='1'}));});
  app.post('/api/work/plugins/preview',async(req,res)=>{res.json(await engine.pluginDetails(req.body?.name));});
  app.post('/api/work/plugins/marketplaces',async(req,res)=>{res.json(await engine.addPluginMarketplace(req.body?.source,{scope:req.body?.scope}));});
  app.delete('/api/work/plugins/marketplaces/:name',async(req,res)=>{res.json(await engine.removePluginMarketplace(req.params.name));});
  app.post('/api/work/plugins/install',async(req,res)=>{res.json(await engine.installPlugin(req.body?.name,{marketplace:req.body?.marketplace,scope:req.body?.scope,acceptCommand:req.body?.acceptCommand}));});
  app.post('/api/work/plugins/:id/enable',async(req,res)=>{res.json(await engine.enablePlugin(req.params.id,{scope:req.body?.scope}));});
  app.post('/api/work/plugins/:id/disable',async(req,res)=>{res.json(await engine.disablePlugin(req.params.id,{scope:req.body?.scope}));});
  app.post('/api/work/plugins/:id/update',async(req,res)=>{res.json(await engine.updatePlugin(req.params.id));});
  app.delete('/api/work/plugins/:id',async(req,res)=>{res.json(await engine.uninstallPlugin(req.params.id));});
  // 自建插件市场：目录、包下载与发布；发布只接受 zip，令牌来自 LAGENT_MARKET_ADMIN_TOKEN。
  const sameSecret=(left,right)=>{
    const a=Buffer.from(String(left||''));const b=Buffer.from(String(right||''));
    return a.length===b.length&&timingSafeEqual(a,b);
  };
  app.get('/api/market/plugins',async(req,res)=>{res.json(await engine.marketCatalog({query:req.query?.q}));});
  app.get('/api/market/plugins/:name',async(req,res)=>{res.json(await engine.marketPlugin(req.params.name));});
  app.get('/api/market/packages/:name/:version',(req,res)=>{
    const info=engine.marketPackage(req.params.name,String(req.params.version||'').replace(/\.zip$/i,''));
    res.setHeader('Content-Type','application/zip');
    res.setHeader('Content-Length',String(info.size));
    res.setHeader('X-Lagent-Digest',info.digest);
    res.sendFile(info.file);
  });
  app.post('/api/market/publish',express.raw({type:'application/zip',limit:'25mb'}),async(req,res)=>{
    const token=String(process.env.LAGENT_MARKET_ADMIN_TOKEN||'').trim();
    if(!token)return res.status(503).json({error:'未配置 LAGENT_MARKET_ADMIN_TOKEN，当前实例不接受发布'});
    const provided=String(req.get('authorization')||'').replace(/^Bearer\s+/i,'').trim();
    if(!sameSecret(provided,token))return res.status(403).json({error:'发布令牌无效'});
    if(!Buffer.isBuffer(req.body)||!req.body.length)return res.status(400).json({error:'请以 application/zip 发送插件包'});
    // HTTP 头只能是 ByteString；中文说明由发布脚本 encodeURIComponent 后再传。
    const rawChangelog=String(req.get('x-lagent-changelog')||'');
    let changelog=rawChangelog.slice(0,2000);
    try{changelog=decodeURIComponent(rawChangelog).slice(0,2000);}catch{/* 非编码文本按原样保留。 */}
    res.status(201).json(await engine.publishMarketPlugin(req.body,{changelog}));
  });
  app.get('/api/work/market/installed',(_req,res)=>res.json(engine.marketInstalled()));
  app.post('/api/work/market/install',async(req,res)=>{res.status(201).json(await engine.installMarketPlugin(req.body||{}));});
  app.post('/api/work/market/:id/enable',(req,res)=>res.json(engine.enableMarketPlugin(req.params.id)));
  app.post('/api/work/market/:id/disable',(req,res)=>res.json(engine.disableMarketPlugin(req.params.id)));
  app.post('/api/work/market/:id/update',async(req,res)=>{res.json(await engine.updateMarketPlugin(req.params.id,{confirmChange:req.body?.confirmChange===true}));});
  app.post('/api/work/market/:id/mcp',(req,res)=>res.json(engine.setMarketPluginMcp(req.params.id,req.body?.enabled!==false)));
  app.delete('/api/work/market/:id',(req,res)=>res.json(engine.removeMarketPlugin(req.params.id)));
  app.get('/api/work/commands',(req,res)=>res.json(engine.marketCommands(req.query?.projectId)));
  app.get('/api/work/projects/:id/changes',(req,res)=>res.json({changes:engine.projectChanges(req.params.id)}));
  app.post('/api/work/projects/:id/changes',(req,res)=>res.status(201).json({change:engine.recordProjectChange(req.params.id,req.body)}));
  app.delete('/api/work/projects/:id/changes/:changeId',(req,res)=>res.json(engine.deleteProjectChange(req.params.id,req.params.changeId)));
  app.get('/api/work/projects/:id/memory',(req,res)=>res.json(engine.projectMemoryDigest(req.params.id,{query:req.query?.query,scope:req.query?.scope,limit:Number(req.query?.limit)||undefined})));
  app.delete('/api/work/projects/:id/memory/:memoryId',(req,res)=>res.json(engine.deleteProjectMemory(req.params.id,req.params.memoryId)));
  // 例行任务：默认只创建建议工单；Webhook 令牌只在创建/轮换时返回一次，数据库只存哈希。
  const routines=createRoutineService({store,engine,env:process.env,notify:event=>imNotifier.onEvent(event),nodes:()=>app.locals.nodeHub?.listNodes?.()||[]});
  const eventTriggers=createEventTriggerService({store,engine});
  app.get('/api/work/routines',(_req,res)=>res.json({routines:routines.list(),kinds:[...ROUTINE_KINDS]}));
  app.post('/api/work/routines',(req,res)=>res.status(201).json(routines.save(req.body)));
  app.patch('/api/work/routines/:id',(req,res)=>res.json(routines.save({...req.body,id:req.params.id})));
  app.delete('/api/work/routines/:id',(req,res)=>res.json(routines.remove(req.params.id)));
  app.get('/api/work/routines/:id/runs',(req,res)=>res.json({runs:routines.history(req.params.id,{limit:req.query.limit})}));
  app.post('/api/work/routines/:id/run-now',(req,res)=>res.json(routines.runNow(req.params.id,{manual:true})));
  app.post('/api/work/routines/:id/run',(req,res)=>res.json(routines.runNow(req.params.id,{manual:true})));
  app.get('/api/work/event-triggers',(_req,res)=>res.json({sources:eventTriggers.sources(),kinds:[...EVENT_SOURCES]}));
  app.post('/api/work/events/:source',(req,res)=>{
    if(!EVENT_SOURCES.includes(req.params.source))throw commandError('事件来源仅支持 file/email/calendar',400,'EVENT_SOURCE_INVALID');
    const events=req.body?.events??(req.body&&typeof req.body==='object'?[req.body]:[]);
    res.status(202).json({result:eventTriggers.ingest(req.params.source,events)});
  });
  app.get('/api/work/events/:source/history',(req,res)=>res.json({events:eventTriggers.history(req.params.source,{limit:req.query.limit})}));
  app.post('/api/work/events/:source/pull',async(req,res)=>res.json({result:await eventTriggers.pull(req.params.source,{})}));
  app.post('/api/work/hooks/:token',(req,res)=>res.json(routines.triggerWebhook(req.params.token,req.body)));
  // 实时观察：仅内存保留最近一帧，敏感标题自动暂停；接管后停止截图。
  const live=createLiveService({
    // 画面帧只给桌面端事件流；手机端不需要，也不能把 base64 图片写进通知通道。
    emit:event=>events.publish(event),
    env:process.env,
    capture:windowBridge?.captureWindow
      ? input=>windowBridge.captureWindow(input.handle,{process:input.process})
      : async()=>{throw Object.assign(new Error('当前环境不支持实时观察（需要桌面窗口桥）'),{status:409});}
  });
  app.get('/api/work/live',(_req,res)=>res.json({sessions:live.list(),sensitivePattern:SENSITIVE_TITLE.source}));
  app.post('/api/work/live',async(req,res)=>res.status(201).json({session:await live.start(req.body||{})}));
  app.get('/api/work/live/:id',(req,res)=>res.json({session:live.get(req.params.id)}));
  app.get('/api/work/live/:id/frame',(req,res)=>res.json({frame:live.frame(req.params.id)}));
  app.post('/api/work/live/:id/pause',(req,res)=>res.json({session:live.pause(req.params.id,req.body?.reason)}));
  app.post('/api/work/live/:id/resume',(req,res)=>res.json({session:live.resume(req.params.id)}));
  app.post('/api/work/live/:id/takeover',(req,res)=>res.json({session:live.takeover(req.params.id)}));
  app.post('/api/work/live/:id/stop',(req,res)=>res.json(live.stop(req.params.id)));
  // MCP 客户端配置：只保存显式添加的服务器；env 值写库但不回显，只返回键名。
  const mcpRows=()=>listMcpConfig(store,ownerId);
  const publicMcp=publicMcpServer;
  // 命令面板只读缓存；MCP prompts 在后台刷新，首屏不被子进程拖慢。
  const commandRegistry=createCommandRegistry({
    listSkills:projectId=>{try{return engine.commandSkills(projectId);}catch{return [];}},
    listPluginCommands:projectId=>{try{return engine.marketCommands(projectId).commands||[];}catch{return [];}},
    listMcpServers:()=>mcpRows(),
    readProjectCommandFiles:projectId=>{
      try{
        const project=projectId?engine.getProject(projectId):null;
        return project&&project.remote!==true?readProjectCommands(project.path):[];
      }catch{return [];}
    }
  });
  app.get('/api/work/command-palette',(req,res)=>{
    try{
      const projectId=typeof req.query?.projectId==='string'?req.query.projectId.trim():'';
      const mcp=commandRegistry.mcpState();
      if(mcp.pending)void commandRegistry.refreshMcp().catch(()=>{});
      res.json({groups:commandRegistry.groups(projectId),recent:[],mcpPending:mcp.pending,...(mcp.error?{mcpError:mcp.error}:{})});
    }catch(error){apiError(res,error,'读取命令面板失败');}
  });
  app.get('/api/work/telemetry',(_req,res)=>res.json(telemetry.snapshot()));
  app.get('/api/work/mcp/servers',(_req,res)=>res.json({servers:mcpRows().map(publicMcp),projectConfig:process.env.LAGENT_MCP_PROJECT_CONFIG==='1'}));
  app.post('/api/work/mcp/servers',(req,res)=>{
    const body=req.body||{};
    const [row]=normalizeMcpServers([{...body,id:body.name}],{workspace:workspace||undefined,env:process.env});
    if(!row)throw Object.assign(new Error('MCP 服务器配置无效：需要名称，以及允许的命令或 https/本机 http 地址'),{status:400});
    const rows=mcpRows();
    const previous=rows.find(item=>item.id===row.id);
    // 同名保存保留插件来源标记，否则编辑一次就会变成手动配置，市场也不再认它。
    const next=row.transport==='http'
      ? {id:row.id,name:row.name,transport:'http',url:row.url,headers:body.headers&&typeof body.headers==='object'?row.headers:(previous?.headers||{}),enabled:row.enabled,toolsMode:row.toolsMode,tools:row.tools||[],approval:row.approval,networkAllowlist:row.networkAllowlist,...(previous?.pluginId?{pluginId:previous.pluginId,pluginName:previous.pluginName||''}:{})}
      : {...(body.env&&typeof body.env==='object'?{env:row.env}:{}),id:row.id,name:row.name,command:row.command,args:row.args,enabled:row.enabled,toolsMode:row.toolsMode,tools:row.tools||[],approval:row.approval,networkAllowlist:row.networkAllowlist,...(row.cwd?{cwd:row.cwd}:{}),...(previous?.pluginId?{pluginId:previous.pluginId,pluginName:previous.pluginName||''}:{})};
    // 命令/参数/环境/白名单变了必须再确认一次，避免同名服务器被悄悄换成别的可执行文件。
    if(mcpChangeRequiresConfirmation(previous,next,body.confirmChange===true)){
      return res.status(409).json({error:'MCP 服务器的命令、参数、环境变量、地址或网络白名单已变化，请确认后重新保存',code:'MCP_CONFIG_CHANGED',server:previous?publicMcp(previous):null});
    }
    const rest=rows.filter(item=>item.id!==next.id);
    if(rest.length>=10)throw Object.assign(new Error('最多配置 10 个 MCP 服务器'),{status:429});
    saveMcpConfig(store,ownerId,[...rest,next]);
    res.status(201).json({server:publicMcp(next)});
  });
  app.delete('/api/work/mcp/servers/:id',(req,res)=>{
    const rows=mcpRows();
    if(!rows.some(row=>row.id===req.params.id))throw Object.assign(new Error('MCP 服务器不存在'),{status:404});
    saveMcpConfig(store,ownerId,rows.filter(row=>row.id!==req.params.id));
    res.json({ok:true,id:req.params.id});
  });
  app.post('/api/work/mcp/test',async(req,res)=>{
    const input=req.body||{};
    let configs;
    if(typeof input.name==='string'&&input.name.trim()){
      // 测试未保存的草稿：与保存走同一套白名单与路径校验。
      // 编辑 HTTP 服务器时请求头留空表示沿用已保存值，测试也要用同一份配置。
      const draft={...input,id:input.name};
      if(draft.transport==='http'&&!draft.headers){const saved=mcpRows().find(item=>item.id===draft.id);if(saved?.headers)draft.headers=saved.headers;}
      const [row]=normalizeMcpServers([draft],{workspace:workspace||undefined,env:process.env});
      if(!row)throw Object.assign(new Error('MCP 服务器配置无效：需要名称，以及允许的命令或 https/本机 http 地址'),{status:400});
      configs=[row];
    }else{
      configs=loadMcpServers({store,ownerId,workspace:workspace||undefined,env:process.env});
    }
    if(!configs.length)return res.json({ok:true,servers:[],tools:0,schemas:[],message:'尚未配置 MCP 服务器'});
    const bridge=createMcpBridge({servers:configs});
    try{const result=await bridge.connect();res.json({ok:result.health.every(row=>row.ok),servers:result.health,tools:result.tools,schemas:bridge.schemas().map(row=>row.function.name),toolNames:bridge.toolNames()});}
    finally{await bridge.close().catch(()=>{});}
  });
  // MCP resources 是只读能力：按服务器列出，读取时只返回文本或二进制元信息。
  app.get('/api/work/mcp/resources',async(req,res)=>{
    try{
      const id=typeof req.query?.server==='string'?req.query.server.trim():'';
      const row=mcpRows().find(item=>item.id===id);
      if(!row)throw Object.assign(new Error('MCP 服务器不存在'),{status:404});
      const bridge=createMcpBridge({servers:[row]});
      try{await bridge.connect();res.json({resources:bridge.resources()});}
      finally{await bridge.close().catch(()=>{});}
    }catch(error){apiError(res,error,'读取 MCP 资源失败');}
  });
  app.get('/api/work/mcp/resources/read',async(req,res)=>{
    try{
      const id=typeof req.query?.server==='string'?req.query.server.trim():'';
      const uri=typeof req.query?.uri==='string'?req.query.uri.trim():'';
      const row=mcpRows().find(item=>item.id===id);
      if(!row)throw Object.assign(new Error('MCP 服务器不存在'),{status:404});
      if(!uri||uri.length>2000||/[\r\n\0]/.test(uri))throw Object.assign(new Error('资源 URI 无效'),{status:400});
      const bridge=createMcpBridge({servers:[row]});
      try{await bridge.connect();res.json({resource:await bridge.readResource(id,uri)});}
      finally{await bridge.close().catch(()=>{});}
    }catch(error){apiError(res,error,'读取 MCP 资源失败');}
  });
  // 工具注册表：执行器、MCP 工具、技能与内置工具的统一清单；启停只写注册表，不改执行器。
  const toolRegistry=createToolRegistry({
    store,
    listExecutors:()=>{try{return executor.list();}catch{return [];}},
    listSkills:()=>{try{return engine.listSkills().skills||[];}catch{return [];}},
    listMcpServers:()=>mcpRows()
  });
  app.get('/api/work/tools/registry',(req,res)=>{
    try{
      const source=typeof req.query?.source==='string'&&req.query.source?req.query.source:'';
      const enabled=req.query?.enabled==='1'?true:req.query?.enabled==='0'?false:undefined;
      res.json({tools:toolRegistry.list({source,enabled}),summary:toolRegistry.summary(),sources:toolRegistry.sources});
    }catch(error){res.status(error?.status||500).json({error:error?.message||'读取工具清单失败'});}
  });
  app.get('/api/work/tools/registry/:id',(req,res)=>{
    try{res.json({tool:toolRegistry.find(req.params.id)});}
    catch(error){res.status(error?.status||404).json({error:error?.message||'工具不存在'});}
  });
  // 每个 MCP 工具 / 技能自带的最小自检；不执行工具、不产生外部副作用。
  app.post('/api/work/tools/registry/:id/smoke',(req,res)=>{
    try{res.json({smoke:toolRegistry.smoke(req.params.id)});}
    catch(error){res.status(error?.status||500).json({error:error?.message||'自检失败'});}
  });
  app.post('/api/work/tools/registry/:id/state',(req,res)=>{
    try{
      const body=parseBody(ToolRegistryBody,req.body,'工具状态');
      res.json({tool:toolRegistry.setState(req.params.id,body)});
    }catch(error){res.status(error?.status||500).json({error:error?.message||'更新工具状态失败'});}
  });
  app.delete('/api/work/tools/registry/:id/state',(req,res)=>{
    try{res.json({tool:toolRegistry.removeState(req.params.id)});}
    catch(error){res.status(error?.status||500).json({error:error?.message||'恢复工具默认状态失败'});}
  });
  app.get('/api/work/policy',(_req,res)=>res.json({policy:engine.policy()}));
  app.get('/api/work/agents/roster',(_req,res)=>res.json({agents:engine.agentRoster()}));
  app.get('/api/work/team-templates',(req,res)=>res.json({templates:engine.listTeamTemplates(req.query?.projectId)}));
  app.post('/api/work/team-templates',(req,res)=>res.status(201).json({template:engine.saveTeamTemplate(req.body)}));
  app.delete('/api/work/team-templates/:id',(req,res)=>res.json(engine.deleteTeamTemplate(req.params.id)));
  app.put('/api/work/policy',(req,res)=>res.json({policy:engine.updatePolicy(req.body)}));
  // 配置档：模型 + 思考强度 + 权限 + 预算 + 执行器 + Library 的命名快照。
  app.get('/api/work/profiles',(req,res)=>res.json({profiles:engine.listProfiles(),active:engine.profilesActive(req.query?.projectId)}));
  app.post('/api/work/profiles',(req,res)=>res.status(201).json({profile:engine.saveProfile(req.body)}));
  app.patch('/api/work/profiles/:id',(req,res)=>res.json({profile:engine.updateProfile(req.params.id,req.body)}));
  app.delete('/api/work/profiles/:id',(req,res)=>res.json(engine.deleteProfile(req.params.id)));
  app.post('/api/work/profiles/:id/apply',(req,res)=>res.json(engine.applyProfile(req.params.id,req.body)));
  app.post('/api/work/profiles/reset',(req,res)=>res.json(engine.resetProfile(req.body)));
  // Agent 市场：安装为本地配置档，不下载代码；自定义配置可发布和删除。
  app.get('/api/work/agent-market',async(req,res)=>{
    try{
      const source=['local','remote','all'].includes(req.query?.source)?req.query.source:'all';
      res.json(await engine.agentMarketCatalog({source}));
    }catch(error){res.status(error?.status||500).json({error:error?.message||'读取市场失败'});}
  });
  // 导出静态清单：托管到任意 HTTPS 静态站点后，把 LAGENT_MARKET_URL 指向它即可共享。
  app.get('/api/work/agent-market/manifest',(req,res)=>{
    const manifest=engine.marketManifest();
    if(req.query?.download==='1')res.setHeader('Content-Disposition','attachment; filename="lagent-market.json"');
    res.json(manifest);
  });
  app.post('/api/work/agent-market/publish',(req,res)=>{
    try{
      const body=parseBody(AgentBundleBody,req.body,'配置内容');
      res.status(201).json({listing:engine.publishAgentBundle(body)});
    }
    catch(error){res.status(error?.status||500).json({error:error?.message||'发布配置失败'});}
  });
  app.post('/api/work/agent-market/:id/install',async(req,res)=>{
    try{res.status(201).json(await engine.installAgentBundle(req.params.id));}
    catch(error){res.status(error?.status||500).json({error:error?.message||'安装配置失败'});}
  });
  app.delete('/api/work/agent-market/:id',(req,res)=>{
    try{res.json(engine.removeAgentBundle(req.params.id));}
    catch(error){res.status(error?.status||500).json({error:error?.message||'删除配置失败'});}
  });
  app.post('/api/work/plans',(req,res)=>{const replayed=idempotentReplay(req,'plan');if(replayed)res.set('Idempotent-Replayed','true');res.status(201).json({plan:engine.plan(idempotentBody(req,req.body))});});
  app.post('/api/work/plans/suggest',async(req,res)=>res.json(await engine.suggestPlan(req.body)));
  app.post('/api/work/commander',async(req,res)=>res.status(201).json(await engine.commander(req.body)));
  app.post('/api/work/analyze',async(req,res)=>res.json(await engine.analyze(req.body)));
  // 派单前把用户的话改写成几份任务书：前端让用户挑一份再开始协作。
  app.post('/api/work/prompts',async(req,res)=>res.json(await engine.suggestPrompts(req.body)));
  app.post('/api/work/collaborate',async(req,res)=>res.status(201).json(await engine.collaborate(req.body)));
  app.get('/api/work/commander/:id/report',(req,res)=>res.json(engine.commanderReport(req.params.id)));
  app.get('/api/work/plans',(req,res)=>{
    const query=req.query&&typeof req.query==='object'?req.query:{};
    const rawLimit=query.limit===undefined||query.limit===null||query.limit===''?undefined:Number(query.limit);
    try{res.json({plans:engine.listPlans({projectId:query.projectId,status:query.status,limit:Number.isSafeInteger(rawLimit)?rawLimit:undefined,cursor:query.cursor})});}
    catch(error){const status=Number.isInteger(error?.status)?error.status:500;res.status(status).json({error:status>=500?'读取计划列表失败':(error?.message||'计划筛选参数无效'),...(error?.code?{code:error.code}:{})});}
  });
  app.get('/api/work/plans/:id',(req,res)=>res.json({plan:engine.getPlan(req.params.id)}));
  app.get('/api/work/plans/:id/sheet',(req,res)=>res.json(engine.planSheet(req.params.id)));
  app.post('/api/work/plans/:id/cancel',(req,res)=>res.json({plan:engine.cancelPlan(req.params.id)}));
  app.get('/api/work/plans/:id/compensations',(req,res)=>res.json({compensations:engine.planCompensations(req.params.id)}));
  app.post('/api/work/plans/:id/replan',async(req,res)=>{
    if(!engine.replanEnabled)return res.status(404).json({error:'计划重规划未启用（LAGENT_PLAN_REPLAN=1）',code:'PLAN_REPLAN_DISABLED'});
    try{
      const body=parseBody(PlanReplanBody,req.body,'重规划参数');
      res.status(201).json(await engine.replanPlan(req.params.id,body));
    }catch(error){apiError(res,error,'重新规划失败');}
  });
  app.post('/api/work/plans/:id/rollback',async(req,res)=>res.json(await engine.rollbackPlan(req.params.id)));
  app.post('/api/work/command',(req,res)=>{
    // 幂等校验与普通指令保持同步：直调路由的旧调用方仍能从抛错里拿到 409/400。
    const replayed=idempotentReplay(req,'command');
    if(replayed)res.set('Idempotent-Replayed','true');
    const body=idempotentBody(req,req.body);
    const projectId=typeof body?.projectId==='string'&&body.projectId.trim()
      ?body.projectId.trim()
      :(body?.projectChatId?store.get('project-chat',body.projectChatId)?.projectId||'':'');
    const hasAttachments=Array.isArray(body?.attachments)&&body.attachments.length>0;
    if(!body?.command&&!hasAttachments){
      const ticket=engine.command(body);
      res.status(201).json({ticket});
      return;
    }
    void (async()=>{
      try{
        const kind=body.executorId?commandAgentKind(body.executorId):'';
        if(body.executorId&&!['model','cli'].includes(kind)){
          throw commandError('技能和连接提示只能交给 Lagent 或 CLI 执行。',409,'COMMAND_EXECUTOR_UNSUPPORTED');
        }
        const prepared=body?.command?await prepareCommand(body,{
          projectId,
          permission:body?.settings?.permission||engine.policy()?.permission||'workspace',
          executorCount:1
        }):{};
        const attached=await resolveAttachments(body,projectId);
        const ticket=engine.command({...body,...(prepared.engine||{}),...(attached?{attachments:attached.ids,commandContext:[attached.block,prepared.engine?.commandContext].filter(Boolean).join('\n\n'),...(Array.isArray(attached.images)&&attached.images.length?{commandImages:attached.images}:{})}:{})});
        if(!replayed)publishCommandEvent(prepared.event,{ticketId:ticket?.id,conversationId:ticket?.conversationId});
        res.status(201).json({ticket});
      }catch(error){apiError(res,error,'提交任务失败');}
    })();
  });
  app.get('/api/work/tickets/:id',(req,res)=>res.json(engine.detail(req.params.id)));
  app.get('/api/work/tickets/:id/trace',(req,res)=>res.json(engine.ticketTrace(req.params.id)));
  app.delete('/api/work/tickets/:id',(req,res)=>res.json(engine.deleteTicket(req.params.id)));
  // 编排器：默认开启；LAGENT_ORCHESTRATOR=legacy 退回单工单流程。
  // 关闭时这些路由返回 503，前端据此隐藏入口，而不是报错。
  const orchestratorOn = () => (process.env.LAGENT_ORCHESTRATOR || '').trim().toLowerCase() !== 'legacy';
  let orchestratorPromise = null;
  const orchestrator = async () => {
    // 测试可注入替身，验证「决议先返回、后台执行」而不必真的跑完一条编排。
    if (typeof orchestratorFactory === 'function') return orchestratorFactory();
    if (!orchestratorOn()) {
      const error = new Error('编排器未启用：去掉 LAGENT_ORCHESTRATOR=legacy 并重启服务');
      error.status = 503;
      throw error;
    }
    if (!orchestratorPromise) {
      orchestratorPromise = import('./orchestrator/index.js')
        .then(module => {
          // 编排数据库跟随实例数据目录，不依赖进程工作目录下恰好存在 data/。
          const storageUrl = runDbPath && !process.env.LAGENT_RUN_DB ? `file:${runDbPath}` : null;
          const created = module.createOrchestrator({ engine, store, emit: publish, ownerId, storageUrl });
          created.markPaused();
          return created;
        })
        .catch(error => { orchestratorPromise = null; throw error; });
    }
    return orchestratorPromise;
  };
  const runRoute = handler => async (req, res) => {
    try {
      res.json(await handler(req, res));
    } catch (error) {
      res.status(error?.status || 500).json({
        error: error?.message || '编排器出错了',
        ...(isPublicApiErrorCode(error?.code) ? { code: error.code, ...publicApiErrorFields(error.code, error) } : {})
      });
    }
  };
  app.get('/api/work/orchestrator', (_req, res) => res.json({ enabled: orchestratorOn() }));
  // 运行 → 会话：run 自己不存会话 id，但每一步的工单都属于某条会话的某个回合。
  // 新工单直接带 conversationId；只有老工单没有该字段时才回退会话索引，且索引只建一次。
  let conversationTicketIndex = null;
  const conversationIndex = () => {
    if (!conversationTicketIndex) {
      conversationTicketIndex = new Map();
      for (const summary of engine.listConversations(200).conversations) {
        for (const ticketId of summary.ticketIds || []) if (!conversationTicketIndex.has(ticketId)) conversationTicketIndex.set(ticketId, summary.id);
      }
    }
    return conversationTicketIndex;
  };
  const runsWithConversation = runs => {
    const direct = new Map();
    const missing = new Set();
    for (const run of runs) {
      for (const step of run.steps || []) {
        if (typeof step.ticketId !== 'string' || !step.ticketId) continue;
        let ticket = null;
        try { ticket = store.get('work-ticket', step.ticketId); } catch { /* 旧数据坏了就退回索引。 */ }
        const conversationId = typeof ticket?.conversationId === 'string' ? ticket.conversationId : '';
        if (conversationId) direct.set(step.ticketId, conversationId);
        else missing.add(step.ticketId);
      }
    }
    if (missing.size) {
      const index = conversationIndex();
      for (const ticketId of missing) {
        const conversationId = index.get(ticketId);
        if (conversationId) direct.set(ticketId, conversationId);
      }
    }
    return runs.map(run => {
      const counts = new Map();
      for (const step of run.steps || []) {
        const id = direct.get(step.ticketId);
        if (id) counts.set(id, (counts.get(id) || 0) + 1);
      }
      const conversationId = [...counts].sort((left, right) => right[1] - left[1])[0]?.[0];
      return conversationId ? { ...run, conversationId } : run;
    });
  };
  app.get('/api/work/runs', runRoute(async req => {
    const limit = Number(req.query?.limit) || 20;
    const includePlans = req.query?.include === 'plans' || req.query?.include === 'all';
    let runs = [];
    if (orchestratorOn()) {
      try { runs = (await orchestrator()).list(limit); }
      catch (error) { if (!includePlans) throw error; }
    } else if (!includePlans) {
      const error = new Error('编排器未启用：去掉 LAGENT_ORCHESTRATOR=legacy 并重启服务');
      error.status = 503;
      throw error;
    }
    const plans = includePlans ? engine.listPlans(limit) : [];
    return { runs: runsWithConversation(mergeRuns(runs, plans, limit)) };
  }));
  app.get('/api/work/decisions', runRoute(async req => {
    const kind = typeof req.query?.kind === 'string' ? req.query.kind.trim() : (typeof req.query?.type === 'string' ? req.query.type.trim() : '');
    const projectId = typeof req.query?.projectId === 'string' ? req.query.projectId.trim() : '';
    return { events: engine.listDecisions({ projectId: projectId || null, kind: kind || null, limit: Number(req.query?.limit) || 50 }) };
  }));
  app.post('/api/work/decisions/:id/override', runRoute(async req => {
    // 用户改选只更新决策事件，不直接换工单执行器；下一次规划会按新的偏好重新路由。
    const executorId = typeof req.body?.executorId === 'string' ? req.body.executorId.trim() : '';
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
    if (!executorId) { const error = new Error('executorId 不能为空'); error.status = 400; throw error; }
    if (!engine.agentRoster().some(agent => agent.id === executorId)) { const error = new Error('执行器不存在'); error.status = 400; throw error; }
    const event = engine.overrideRouting(String(req.params.id || '').trim(), { executorId, reason });
    if (!event) { const error = new Error('决策记录不存在'); error.status = 404; throw error; }
    return { event };
  }));
  app.get('/api/work/decision-rules', runRoute(async req => {
    const projectId = typeof req.query?.projectId === 'string' ? req.query.projectId.trim() : '';
    const type = typeof req.query?.type === 'string' ? req.query.type.trim() : '';
    const status = typeof req.query?.status === 'string' ? req.query.status.trim() : '';
    return { enabled: engine.decisionRulesEnabled(), rules: engine.listDecisionRules({ projectId: projectId || null, type: type || null, status: status || null, limit: Number(req.query?.limit) || 100 }) };
  }));
  app.post('/api/work/decision-rules', runRoute(async req => ({ rule: engine.createDecisionRule(req.body || {}) })));
  app.post('/api/work/decision-rules/:id/confirm', runRoute(async req => ({ rule: engine.confirmDecisionRule(String(req.params.id || '').trim()) })));
  app.post('/api/work/decision-rules/:id/retire', runRoute(async req => ({ rule: engine.retireDecisionRule(String(req.params.id || '').trim()) })));
  app.get('/api/work/decision-policy', runRoute(async req => {
    const projectId = typeof req.query?.projectId === 'string' ? req.query.projectId.trim() : '';
    return { policy: engine.listDecisionAuto({ projectId }) };
  }));
  app.put('/api/work/decision-policy', runRoute(async req => {
    const projectId = typeof req.body?.projectId === 'string' ? req.body.projectId.trim() : '';
    if (!projectId) { const error = new Error('projectId 不能为空'); error.status = 400; throw error; }
    const result = engine.setDecisionProjectAuto({ projectId, enabled: req.body?.enabled === true });
    return { ...result, policy: engine.listDecisionAuto({ projectId }) };
  }));
  app.post('/api/work/route', runRoute(async req => {
    // 只读预览：前端和测试都能先看「会选谁、为什么」，不创建工单。
    const goal = typeof req.body?.goal === 'string' ? req.body.goal.trim() : '';
    if (!goal || goal.length > 4000) { const error = new Error('goal 须为 1–4000 字'); error.status = 400; throw error; }
    const projectId = typeof req.body?.projectId === 'string' ? req.body.projectId.trim() : '';
    const project = projectId ? engine.getProject(projectId) : null;
    const roster = engine.agentRoster();
    const analysis = analyzeTask({ goal, executors: roster.map(item => item.id), ...(project ? { project: { name: project.name, path: project.path, gitBranch: project.gitBranch } } : {}) });
    const learned = engine.learnRouting(roster, project?.id || null, analysis.risk);
    const routing = routeTask({ goal, analysis, roster: learned.roster, project, policy: engine.policy(), nodes: app.locals.nodeHub?.listNodes?.() || [], askThreshold: learned.askThreshold });
    // record=true 是前端「路由预览」的显式动作：记一条 routing 决策事件，改选才有 id 可写；不建工单。
    const id = req.body?.record === true ? engine.recordRouting(goal, analysis, routing, project?.id) : null;
    return { analysis, routing: id ? { ...routing, id } : routing };
  }));
  app.post('/api/work/runs', runRoute(async req => {
    const started = await orchestrator();
    // 派单前的任务书可能比一句话长得多（三份版本里最细的那份常常上千字），
    // 这里放宽到与对话消息一致的上限，否则选完版本反而发不出去。
    const body = parseBody(RunStartBody, req.body, '运行参数');
    return { run: await started.start({
      goal: body.goal,
      projectId: body.projectId || null,
      chatId: body.chatId || null,
      templateId: body.templateId || null
    }) };
  }));
  app.get('/api/work/runs/:id', runRoute(async req => {
    // 计划 id 直接命中计划投影，不需要拉起编排器（也可能根本没启用）。
    const plan = engine.findPlan(req.params.id);
    if (plan) return { run: runsWithConversation([{ ...planToRun(plan), usage: runUsage(plan) }])[0] };
    const started = await orchestrator();
    const run = taggedRun(started.get(req.params.id));
    return { run: runsWithConversation([{ ...run, usage: runUsage(run) }])[0] };
  }));
  app.post('/api/work/runs/:id/approve', runRoute(async req => {
    const body = parseBody(RunApproveBody, req.body, '审批参数');
    const decision = body.decision === 'reject' ? 'reject' : 'approve';
    // P0.2：旧入口同样结束 run 级审批，避免审批收件箱与运行状态不一致。
    if(approvals){
      const pending=approvals.list({runId:req.params.id,status:'pending',limit:10}).find(item=>item.kind==='run');
      if(pending){
        try{approvals.resolve(pending.id,decision==='reject'?'deny':'allow_once',{by:'desktop'});}
        catch{/* 已被另一端处理；编排器调用本身是幂等的。 */}
      }
    }
    const started = await orchestrator();
    return { run: await started.approve(req.params.id, decision) };
  }));
  app.post('/api/work/runs/:id/cancel', runRoute(async req => {
    const started = await orchestrator();
    return { run: await started.cancel(req.params.id) };
  }));
  app.post('/api/work/runs/:id/resume', runRoute(async req => {
    const started = await orchestrator();
    return { run: await started.resume(req.params.id, { confirmStale: req.body?.confirmStale === true }) };
  }));
  app.post('/api/work/tickets/:id/permissions/:requestId',(req,res)=>{
    const result=engine.permissionDecision(req.params.id,req.params.requestId,req.body?.decision);
    // 旧客户端只认 ticket；新客户端可选读 approval，字段集合只增不减。
    res.json({ticket:result?.ticket,...(result?.approval?{approval:result.approval}:{})});
  });
  app.post('/api/work/tickets/:id/actions',(req,res)=>{
    if(req.body?.action==='handoff'){
      const result=engine.handoff(req.params.id,req.body?.input);
      return res.status(result.created?201:200).json({ticket:result.ticket});
    }
    if(req.body?.action==='undo_auto'){
      try{
        const result=engine.undoAutoDecision(req.params.id,{reason:req.body?.input?.reason??req.body?.reason});
        return res.json({ticket:result.ticket,cancelled:result.cancelled,alreadyCancelled:result.alreadyCancelled});
      }catch(error){
        return res.status(error?.status||500).json({error:error?.message||'撤销自动选择失败',code:error?.code});
      }
    }
    return res.json({ticket:engine.action(req.params.id,req.body?.action,req.body?.input)});
  });
  // P0.2：统一审批接口。列表默认只给 pending；detail 才带脱敏前的 input。
  app.get('/api/work/approvals',(req,res)=>{
    if(!approvals)return res.status(404).json({error:'审批中心未启用（LAGENT_APPROVALS=1）',code:'APPROVALS_DISABLED'});
    const limit=Number(req.query?.limit);
    const status=typeof req.query?.status==='string'&&req.query.status?req.query.status:'pending';
    res.json({approvals:approvals.list({
      status:status==='all'?null:status,
      threadId:req.query?.threadId,
      runId:req.query?.runId,
      ticketId:req.query?.ticketId,
      limit:Number.isSafeInteger(limit)&&limit>0?limit:100
    })});
  });
  app.get('/api/work/approvals/:id',(req,res)=>{
    if(!approvals)return res.status(404).json({error:'审批中心未启用（LAGENT_APPROVALS=1）',code:'APPROVALS_DISABLED'});
    try{res.json({approval:approvals.detail(req.params.id)});}
    catch(error){res.status(error?.status||500).json({error:error?.message||'审批不存在',code:error?.code});}
  });
  app.post('/api/work/approvals/:id/decision',async(req,res)=>{
    try{
      const body=parseBody(ApprovalDecisionBody,req.body,'审批决议');
      res.json(await decideApproval(req.params.id,body.decision,{by:body.by==='im'?'im':'desktop'}));
    }catch(error){
      res.status(error?.status||500).json({error:error?.message||'审批处理失败',code:error?.code});
    }
  });
  // P0.3：thread 读投影。threadId 可以是 conversationId / ticketId / runId / approvalId，
  // 内部统一解析成会话 id，深链刷新与分享拿到的是同一份时间线。
  const seqParam=value=>{const seq=Number(value);return Number.isSafeInteger(seq)&&seq>0?seq:0;};
  const limitParam=(value,fallback,max)=>{const limit=Number(value);return Number.isSafeInteger(limit)&&limit>0?Math.min(limit,max):fallback;};
  if(threads){
    app.get('/api/work/threads',(req,res)=>{
      try{res.json({threads:threads.list({limit:limitParam(req.query?.limit,50,200)})});}
      catch(error){res.status(error?.status||500).json({error:error?.message||'会话投影失败'});}
    });
    app.get('/api/work/threads/:id',(req,res)=>{
      try{
        const query=parseQuery(ThreadQuery,req.query,{});
        res.json({thread:threads.get(req.params.id,{afterSeq:query.after_seq??seqParam(req.query?.after_seq),timelineLimit:query.limit??limitParam(req.query?.limit,500,2000)})});
      }
      catch(error){res.status(error?.status||500).json({error:error?.message||'会话投影失败'});}
    });
    app.get('/api/work/threads/:id/events',(req,res)=>{
      try{
        const query=parseQuery(ThreadQuery,req.query,{});
        res.json(threads.listEvents(req.params.id,{afterSeq:query.after_seq??seqParam(req.query?.after_seq),limit:query.limit??limitParam(req.query?.limit,500,2000)}));
      }
      catch(error){res.status(error?.status||500).json({error:error?.message||'会话事件读取失败'});}
    });
  }
  // 检查点：列表 / 预览（只读） / 回滚（必须带预览令牌 + confirm）。关闭时整组路由不存在。
  if(checkpoints){
    const checkpointError=(error,res)=>res.status(error?.status||500).json({error:error?.message||'检查点操作失败'});
    app.get('/api/work/checkpoints',(req,res)=>{
      try{res.json({checkpoints:checkpoints.list({projectId:req.query?.projectId||'',threadId:req.query?.threadId||'',limit:limitParam(req.query?.limit,30,100)})});}
      catch(error){checkpointError(error,res);}
    });
    // 会话范围没有具体检查点 id，走 query；这里先注册，避免被 /:id/preview 吃掉。
    app.get('/api/work/checkpoints/preview',(req,res)=>{
      try{res.json({preview:checkpoints.preview({threadId:req.query?.threadId||'',scope:req.query?.scope||'session',paths:typeof req.query?.paths==='string'?req.query.paths.split(','):[]})});}
      catch(error){checkpointError(error,res);}
    });
    app.post('/api/work/checkpoints/restore',(req,res)=>{
      try{
        const body=parseBody(CheckpointRestoreBody,req.body,'回滚参数');
        res.json({restore:checkpoints.restore({threadId:body.threadId||'',scope:body.scope||'session',paths:body.paths,token:body.token,confirm:body.confirm===true})});
      }
      catch(error){checkpointError(error,res);}
    });
    app.get('/api/work/checkpoints/:id',(req,res)=>{
      try{res.json({checkpoint:checkpoints.get(req.params.id)});}
      catch(error){checkpointError(error,res);}
    });
    app.get('/api/work/checkpoints/:id/preview',(req,res)=>{
      try{res.json({preview:checkpoints.preview({checkpointId:req.params.id,scope:req.query?.scope||'workspace',path:req.query?.path||'',paths:typeof req.query?.paths==='string'?req.query.paths.split(','):[]})});}
      catch(error){checkpointError(error,res);}
    });
    app.post('/api/work/checkpoints/:id/restore',(req,res)=>{
      try{
        const body=parseBody(CheckpointRestoreBody,req.body,'回滚参数');
        res.json({restore:checkpoints.restore({checkpointId:req.params.id,scope:body.scope||'workspace',path:body.path||'',paths:body.paths,token:body.token,confirm:body.confirm===true})});
      }
      catch(error){checkpointError(error,res);}
    });
    app.delete('/api/work/checkpoints/:id',(req,res)=>{
      try{res.json(checkpoints.remove(req.params.id));}
      catch(error){checkpointError(error,res);}
    });
  }
  app.post('/api/work/tickets/:id/verify',async(req,res)=>{
    try{res.json(await engine.verifyTicket(req.params.id));}
    catch(error){res.status(error?.status||500).json({error:error?.message||'验收失败'});}
  });
  app.post('/api/work/tickets/:id/team/:nodeId/review',(req,res)=>res.json({team:engine.reviewTeamNode(req.params.id,req.params.nodeId,req.body?.decision)}));
  app.post('/api/work/tickets/:id/team/:nodeId/proposals/:proposalId',(req,res)=>res.json({team:engine.decideTeamProposal(req.params.id,req.params.nodeId,req.params.proposalId,req.body?.decision)}));
  app.get('/api/work/events',(req,res)=>{onConnect?.(req,res);events.connect(req,res,isSessionValid);});
  const usageLedger=createUsageLedger({store,externalSessions,environment:process.env,home:home||undefined});
  const usageHistory=include=>include?usageLedger.historyEntries():{entries:[],scanned:{files:0,claudeFiles:0,codexFiles:0,externalSessions:0,externalEntries:0},note:''};
  app.get('/api/work/usage',(req,res)=>{
    const includeHistory=req.query?.includeHistory==='1';
    const history=usageHistory(includeHistory);
    const report=engine.usageSummary({projectId:req.query?.projectId,executorId:req.query?.executorId,from:req.query?.from,to:req.query?.to,days:req.query?.days==='all'?'all':Number(req.query?.days)||30,extraRows:history.entries});
    res.json({...report,history:{count:history.entries.length,scanned:history.scanned,note:history.note}});
  });
  // CSV 导出：按原始用量行导出，方便团队在表格里按项目/执行器/天透视。
  app.get('/api/work/usage.csv',(req,res)=>{
    const includeHistory=req.query?.includeHistory==='1';
    const day=value=>new Date(Date.parse(value)+8*3600000).toISOString().slice(0,10);
    const from=req.query?.from||null,to=req.query?.to||null;
    const projects=new Map(engine.listProjects().map(project=>[project.id,project.name]));
    const rows=usageLedger.rows({includeHistory,projectId:req.query?.projectId||'',executorId:req.query?.executorId||'',from:from||'',to:to||''})
      .slice()
      .sort((left,right)=>String(right.recordedAt).localeCompare(String(left.recordedAt)))
      .slice(0,50000);
    const escape=value=>{const text=String(value??'');return /[",\n]/.test(text)?`"${text.replace(/"/g,'""')}"`:text;};
    const lines=[['日期','项目','项目名称','执行器','模型','来源','调用','输入Token','输出Token','缓存读取','缓存写入','合计Token','耗时毫秒','费用估算USD']];
    for(const row of rows)lines.push([row.recordedAt?day(row.recordedAt):'',row.projectId||'',projects.get(row.projectId)||'',row.executorId||'',row.model||'',row.source||'ticket',row.calls||0,row.tokensIn||0,row.tokensOut||0,row.cacheReadTokens||0,row.cacheWriteTokens||0,row.totalTokens||0,row.durationMs||0,Number(row.costEstimate||0).toFixed(6)]);
    res.setHeader('Content-Disposition',`attachment; filename="lagent-usage-${new Date().toISOString().slice(0,10)}.csv"`);
    // 显式 BOM：Excel 直接打开时按 UTF-8 识别中文表头。
    res.type('text/csv; charset=utf-8').send(`﻿${lines.map(line=>line.map(escape).join(',')).join('\n')}`);
  });
  // 统一用量账本：Lagent 调用 + Claude/Codex 历史 + OpenCode/Copilot 等外部会话，一次聚合多维视图。
  app.get('/api/work/usage/ledger',(req,res)=>{
    res.json(usageLedger.ledger({includeHistory:req.query?.includeHistory!=='0',projectId:req.query?.projectId||'',executorId:req.query?.executorId||'',from:req.query?.from||'',to:req.query?.to||''}));
  });
  app.get('/api/work/usage/ledger.jsonl',(req,res)=>{
    const body=usageLedger.exportJsonl({includeHistory:req.query?.includeHistory!=='0',projectId:req.query?.projectId||'',executorId:req.query?.executorId||'',from:req.query?.from||'',to:req.query?.to||''});
    res.setHeader('Content-Disposition',`attachment; filename="lagent-ledger-${new Date().toISOString().slice(0,10)}.jsonl"`);
    res.type('application/x-ndjson; charset=utf-8').send(body);
  });
  // 加密备份、恢复与脱敏诊断包。备份文件只包含当前工作区的 SQLite 快照，
  // 凭据本身仍是工作区主密钥加密后的密文。
  const backup=createBackupService({store,engine,dataDir:path.dirname(store.dbPath)});
  app.post('/api/work/backup/export',async(req,res)=>{
    const result=await backup.exportBundle({passphrase:req.body?.passphrase,includeCredentials:req.body?.includeCredentials!==false});
    res.setHeader('Content-Disposition',`attachment; filename="${result.filename}"`);
    res.type('application/octet-stream').send(result.bytes);
  });
  app.post('/api/work/backup/restore',express.raw({type:['application/octet-stream','application/zip','binary/octet-stream'],limit:'512mb'}),async(req,res)=>{
    if(!Buffer.isBuffer(req.body)||!req.body.length)throw Object.assign(new Error('请上传备份文件'),{status:400});
    // 前端会把口令 URL 编码后放进请求头，避免非 ASCII 字符被 HTTP 头拒绝。
    let passphrase=req.get('x-backup-passphrase')||'';
    try{passphrase=decodeURIComponent(passphrase);}catch{/* 兼容旧的未编码请求头。 */}
    res.json(await backup.restoreBundle(req.body,{passphrase}));
  });
  app.get('/api/work/backup/status',(_req,res)=>res.json({backups:backup.listBackups()}));
  app.get('/api/work/diagnostics',(_req,res)=>res.json({diagnostics:backup.diagnostics()}));
  const stopBackups=backup.startScheduledBackups({
    hours:process.env.LAGENT_BACKUP_INTERVAL_HOURS,
    targetDir:process.env.LAGENT_BACKUP_DIR,
    passphrase:process.env.LAGENT_BACKUP_PASSPHRASE,
    keep:Number(process.env.LAGENT_BACKUP_KEEP)||14
  });
  // 测试或按需部署可以关闭调度，仍可手动运行。
  const stopRoutines=process.env.LAGENT_WORK_ROUTINES==='0'?()=>{}:routines.start();
  app.get('/api/work/effects',(req,res)=>res.json({effects:engine.listEffects({ticketId:req.query?.ticketId,kind:req.query?.kind,status:req.query?.status,limit:Number(req.query?.limit)||200})}));
  app.post('/api/work/effects/:id/retry',(req,res)=>{try{res.json({effect:engine.retryEffect(req.params.id)});}catch(error){res.status(error?.status||500).json({error:error?.message||'重试失败'});}});
  if(providerRegistry)app.get('/api/work/providers',async(req,res)=>res.json({providers:withNodeProviders(await providerRegistry.snapshots({force:req.query?.refresh==='1'}),executor.list(),app.locals.nodeHub?.listNodes?.()||[])}));
  if(externalSessions){
    app.get('/api/work/external-sessions',(req,res)=>res.json(sessionActions.listSessions({agent:req.query?.agent,project:req.query?.project,status:req.query?.status,archived:req.query?.archived,q:req.query?.q,limit:Number(req.query?.limit)||100,offset:Number(req.query?.offset)||0})));
    app.get('/api/work/external-sessions/stream',(req,res)=>{
      res.writeHead(200,{'Content-Type':'text/event-stream; charset=utf-8','Cache-Control':'no-cache, no-transform','Connection':'keep-alive','X-Accel-Buffering':'no'});
      let closed=false;
      const send=()=>{if(closed)return;try{const data=externalSessions.list({limit:200});res.write(`event: sessions\ndata: ${JSON.stringify({sessions:data.sessions,total:data.total,generatedAt:data.generatedAt})}\n\n`);}catch{/* 单次推送失败等下一轮 */}};
      const unsubscribe=externalSessions.subscribe(send);
      const timer=setInterval(()=>{try{externalSessions.scan();}catch{/* 扫描异常不关闭连接 */}},3000);
      const cleanup=()=>{if(closed)return;closed=true;clearInterval(timer);unsubscribe();};
      req.on('close',cleanup);res.on('error',cleanup);
      send();
    });
    app.get('/api/work/external-sessions/:id/messages',async(req,res)=>{try{const result=await externalSessions.messages(req.params.id,{limit:Number(req.query?.limit)||200});if(!result)return res.status(404).json({error:'会话不存在或外部会话功能未开启'});res.json(result);}catch(error){res.status(error?.status||502).json({error:error?.message||'读取外部会话正文失败',...(error?.code?{code:error.code}:{})});}});
    app.get('/api/work/external-sessions/:id',(req,res)=>{const session=externalSessions.get(req.params.id);if(!session)return res.status(404).json({error:'会话不存在或外部会话功能未开启'});res.json({session});});
  }
  if(windowBridge){
    const findWindow=async id=>{
      const windows=await windowBridge.listWindows().catch(()=>[]);
      return windows.find(window=>window.id===String(id)||String(window.handle)===String(id))||null;
    };
    app.get('/api/work/windows',async(_req,res)=>res.json({windows:await windowBridge.listWindows()}));
    app.get('/api/work/windows/:id/text',async(req,res)=>{
      const target=await findWindow(req.params.id);
      res.json(await windowBridge.readWindow(target?.handle??req.params.id,{...(target?{process:target.process,title:target.title}:{})}));
    });
    app.post('/api/work/windows/:id/send',async(req,res)=>{
      const target=await findWindow(req.params.id);
      const result=await windowBridge.sendToWindow(target?.handle??req.params.id,req.body?.text,{submit:req.body?.submit===true,...(target?{process:target.process,title:target.title}:{})});
      engine.auditExternal('window/send','window',result.relocated?'relocated':'sent');
      res.json(result);
    });
  }
  if(mobileGateway)registerMobileWorkRoutes(app,mobileGateway,{engine,executors:executor,ownerId:mobileOwnerId,onConnect:onMobileEventConnect,runEvents:sseV2?runEvents:null,approvals,decideApproval,toolRegistry,attachments,telemetry,routines,externalSessions,sessionActions,projectBible,projectSettings});
  if(mobileGateway)registerMobilePushRoutes(app,mobileGateway,{ownerId:mobileOwnerId,push:webPush});
  if(mobileGateway)registerMobileOfflineRoutes(app,{gateway:mobileGateway,ownerId:mobileOwnerId,offline:mobileOffline});
  if(mobileGateway){
    const mcpTokens=createMcpTokenService({store,engine,onIssue:mcpTokenIndex?.onIssue,onRevoke:mcpTokenIndex?.onRevoke});
    registerMcpRoutes(app,{engine,gateway:mobileGateway,ownerId:mobileOwnerId,windowBridge,mcpTokens});
  }
  engine.recover();
  return ()=>{memoryDreamScheduler.stop();live.close();stopRoutines();stopBackups();stopRunEvents?.();runEvents?.close();stopApprovals?.();approvals?.close();stopOrchestration?.();engine.close();events.close();enginesByWorkspace.delete(typeof workspace==='string'?workspace:'');};
}
