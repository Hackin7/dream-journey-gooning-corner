// Pure logic for the overlay session list, compact task widget, chat messages, and click-vs-drag detection.

export const CLICK_DRAG_THRESHOLD_PX = 6;

export function isClickGesture(down, up, threshold = CLICK_DRAG_THRESHOLD_PX) {
  if (!down || !up) return false;
  const dx = (up.screenX ?? up.clientX ?? 0) - (down.screenX ?? down.clientX ?? 0);
  const dy = (up.screenY ?? up.clientY ?? 0) - (down.screenY ?? down.clientY ?? 0);
  return Math.hypot(dx, dy) <= threshold;
}

export function isRunningSession(session) {
  if (!session) return false;
  return session.status === 'running' || session.status === 'initializing' ||
    session.attentionReason === 'permission' || (session.pendingPermissions || 0) > 0;
}

export function statusMeta(session) {
  if (!session) return { label: 'Idle', tone: 'idle' };
  if (session.attentionReason === 'permission' || (session.pendingPermissions || 0) > 0) {
    return { label: 'Needs input', tone: 'permission' };
  }
  if (session.status === 'running' || session.status === 'initializing') {
    return { label: 'Running', tone: 'running' };
  }
  if (session.status === 'error' || session.attentionReason === 'error') {
    return { label: 'Failed', tone: 'error' };
  }
  if (session.attentionReason === 'finished') {
    return { label: 'Done', tone: 'finished' };
  }
  return { label: 'Idle', tone: 'idle' };
}

// Picks up to `limit` (default 3) tasks for the compact bottom-right card, preferring running/permission tasks.
export function pickCompactTasks(sessions, limit = 3) {
  const list = Array.isArray(sessions) ? sessions : [];
  const running = list.filter(isRunningSession);
  const others = list.filter((s) => !isRunningSession(s));
  const items = [...running, ...others].slice(0, Math.max(1, limit));
  return {
    items,
    total: list.length,
    runningCount: running.length,
    remaining: Math.max(0, list.length - items.length),
  };
}

// Merges a live message into the chat list, updating in place if an item with the same id already exists.
export function mergeMessage(messages, incoming) {
  if (!incoming || typeof incoming !== 'object') return messages;
  const list = Array.isArray(messages) ? [...messages] : [];
  if (incoming.id) {
    const idx = list.findIndex((m) => m.id === incoming.id);
    if (idx >= 0) {
      const prev = list[idx];
      let nextText = incoming.text;
      if (prev.role === 'assistant' && incoming.role === 'assistant' &&
          typeof prev.text === 'string' && typeof incoming.text === 'string') {
        if (incoming.seq != null && prev.seq != null && incoming.seq === prev.seq) {
          nextText = prev.text;
        } else if (!incoming.text.startsWith(prev.text)) {
          nextText = prev.text + incoming.text;
        }
      }
      list[idx] = { ...prev, ...incoming, text: nextText };
      return list;
    }
  }
  // Replace a matching optimistic user message if the server echoes the same text right after send.
  if (incoming.role === 'user') {
    const optIdx = list.findIndex((m) => m.optimistic && m.role === 'user' && m.text === incoming.text);
    if (optIdx >= 0) {
      list[optIdx] = { ...incoming, optimistic: false };
      return list;
    }
  }
  list.push(incoming);
  return list;
}

export function formatRelativeTime(iso, nowMs = Date.now()) {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const sec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (sec < 45) return 'now';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min}m`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h`;
  return `${Math.floor(hr / 24)}d`;
}
