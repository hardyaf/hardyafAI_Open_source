export function canStartHouseholdConversation(profile) {
  return Boolean(profile && profile.capabilities.includes('viewHouseholdStatus'));
}

export function requiresPrivateConversation(mode) {
  return mode === 'brain_dump' || mode === 'diagnostic';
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
