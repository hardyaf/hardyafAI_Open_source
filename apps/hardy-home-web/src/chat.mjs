export function canStartHouseholdConversation(profile) {
  return Boolean(profile && profile.capabilities.includes('viewHouseholdStatus'));
}

export function requiresPrivateConversation(mode) {
  return mode === 'brain_dump' || mode === 'diagnostic';
}

// Android uses the same tag and recoverable setup name for the Tasks conversation.
const tasksTag = 'hardy-home-tasks';
const tasksSetupTitle = 'Tasks · Hardy Home setup';
export function findTasksConversation(chats, profileId) {
  const owned = chats.filter(chat => chat.ownerProfileId === profileId)
    .sort((a, b) => Number(a.audience === 'household') - Number(b.audience === 'household') ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return owned.find(chat => chat.tags?.includes(tasksTag)) ??
    owned.find(chat => chat.title === tasksSetupTitle && !chat.tags?.length && !chat.folderId);
}

export async function openTasksConversation(api, profileId) {
  const { conversations } = await api('GET', '/v1/conversations');
  let chat = findTasksConversation(conversations, profileId);
  if (!chat) {
    ({ conversation: chat } = await api('POST', '/v1/conversations', {
      title: tasksSetupTitle, audience: 'private', presetId: null,
    }));
  }
  if (chat.ownerProfileId !== profileId) throw new Error('unexpected_tasks_owner');
  if (chat.tags?.includes(tasksTag)) return chat;
  const { conversation } = await api('PUT', '/v1/conversations/' + encodeURIComponent(chat.id) + '/metadata',
    { title: 'Tasks', tags: [tasksTag] });
  if (conversation.id !== chat.id || conversation.ownerProfileId !== profileId || !conversation.tags?.includes(tasksTag)) {
    throw new Error('unexpected_tasks_conversation');
  }
  return conversation;
}

/** Display projection of the existing durable outbox; canonical history owns accepted messages. */
export class LocalTimeline {
  #echoes = new Map();
  #matched = new Map();
  #resolved = new Set();
  add(entry) {
    if (entry.resource !== 'messages' || !Array.isArray(entry.messageBaseline) || this.#resolved.has(entry.operationId)) return;
    if (!this.#echoes.has(entry.operationId)) this.#echoes.set(entry.operationId, {
      conversationId: entry.id, previous: new Set(entry.messageBaseline),
      message: {id: 'pending:' + entry.operationId, role: 'user', text: entry.body.text,
        createdAt: entry.displayTime, delivery: 'Sending'},
    });
  }
  status(id, status) {
    const echo = this.#echoes.get(id);
    if (echo) echo.message.delivery = ({queued:'Queued', dispatching:'Starting', running:'Sent',
      waiting_for_user:'Sent', complete:'Sent', failed:'Failed', cancelled:'Stopped', unconfirmed:'Unconfirmed'})[status] ?? status;
  }
  has(id) { return this.#echoes.has(id); }
  dismiss(id) { this.#echoes.delete(id); this.#resolved.add(id); }
  merge(conversationId, history) {
    const canonical = history.filter(m => !m.id.startsWith('pending:'));
    const used = this.#matched.get(conversationId) ?? new Set();
    this.#matched.set(conversationId, used);
    for (const [id, echo] of this.#echoes) {
      if (echo.conversationId !== conversationId) continue;
      const match = canonical.find(m => m.role === 'user' && m.text === echo.message.text &&
        !echo.previous.has(m.id) && !used.has(m.id));
      if (match) { used.add(match.id); this.#resolved.add(id); this.#echoes.delete(id); }
    }
    return canonical.concat([...this.#echoes.values()].filter(e => e.conversationId === conversationId).map(e => e.message));
  }
  forgetConversation(id) { for (const [key,echo] of this.#echoes) if(echo.conversationId===id)this.#echoes.delete(key);this.#matched.delete(id); }
  clear() { this.#echoes.clear(); this.#matched.clear(); this.#resolved.clear(); }
}
