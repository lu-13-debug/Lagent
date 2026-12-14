// 启动时只给最近的会话补文件夹入口：老数据可能上千条，全量回填会拖慢启动。
// 失败写 audit 后继续，不静默吞掉；已有可见入口的会话直接跳过。
export function backfillConversationEntries(db, projects, audit, env = {}) {
  const configured = Number(env.LAGENT_CONVERSATION_BACKFILL_LIMIT);
  // 0 表示关闭启动回填；负数与非法值回落到默认 100。
  const limit = configured === 0 ? 0 : (Number.isSafeInteger(configured) && configured > 0 ? configured : 100);
  if (!limit) return;
  const withEntry = new Set(db.list('project-chat')
    .filter(chat => chat.hidden !== true && typeof chat.conversationId === 'string' && chat.conversationId)
    .map(chat => chat.conversationId));
  const rows = db.list('conversation')
    .sort((left, right) => String(right.updatedAt).localeCompare(String(left.updatedAt)))
    .slice(0, limit);
  for (const conversation of rows) {
    if (withEntry.has(conversation.id)) continue;
    try { projects.ensureConversationChat(conversation); }
    catch (error) {
      const reason = `会话 ${String(conversation.id).slice(0, 80)} 入口创建失败：${String(error?.message || error)}`;
      audit(null, 'conversation-backfill', 'conversation', 'failed', reason);
    }
  }
}
