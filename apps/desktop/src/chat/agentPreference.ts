const key = (userId: string) => `kai.chat.agent.${userId}`;

export function preferredAgent(userId: string): string | undefined {
  try {
    return localStorage.getItem(key(userId)) || undefined;
  } catch {
    return undefined;
  }
}

export function rememberAgent(userId: string, agentId?: string) {
  try {
    if (agentId) localStorage.setItem(key(userId), agentId);
    else localStorage.removeItem(key(userId));
  } catch {
    // The current session can still use the selection when storage is disabled.
  }
}
