// Bridge between the Electron overlay and the local Paseo daemon via @getpaseo/client.
const fs = require('fs');
const path = require('path');

const DEFAULT_PASEO_URL = 'ws://127.0.0.1:6767/ws';

function projectName(cwd) {
  if (typeof cwd !== 'string' || !cwd) return '';
  return cwd.split(/[\\/]/).filter(Boolean).pop() || '';
}

function normalizeAgent(agent) {
  if (!agent || typeof agent !== 'object' || typeof agent.id !== 'string') return null;
  const pendingPermissions = Array.isArray(agent.pendingPermissions) ? agent.pendingPermissions.length : 0;
  return {
    id: agent.id,
    title: (typeof agent.title === 'string' && agent.title.trim()) ? agent.title.trim() : 'Untitled session',
    project: projectName(agent.cwd),
    cwd: typeof agent.cwd === 'string' ? agent.cwd : '',
    provider: typeof agent.provider === 'string' ? agent.provider : '',
    status: typeof agent.status === 'string' ? agent.status : 'idle',
    requiresAttention: Boolean(agent.requiresAttention || pendingPermissions > 0),
    attentionReason: agent.attentionReason || (pendingPermissions > 0 ? 'permission' : null),
    pendingPermissions,
    updatedAt: agent.updatedAt || agent.lastActivityAt || agent.createdAt || '',
    archivedAt: agent.archivedAt || null,
    background: Boolean(agent.background),
    parentAgentId: agent.parentAgentId ?? null,
  };
}

function statusPriority(session) {
  if (session.attentionReason === 'permission' || session.pendingPermissions > 0) return 0;
  if (session.status === 'running' || session.status === 'initializing') return 1;
  if (session.status === 'error' || session.attentionReason === 'error') return 2;
  if (session.requiresAttention) return 3;
  return 4;
}

function filterVisibleSessions(rawAgents) {
  const list = [];
  for (const raw of rawAgents || []) {
    const agent = raw && raw.agent ? raw.agent : raw;
    const s = normalizeAgent(agent);
    if (!s) continue;
    if (s.parentAgentId !== null || s.background || s.archivedAt || s.status === 'closed') continue;
    list.push(s);
  }
  list.sort((a, b) => {
    const p = statusPriority(a) - statusPriority(b);
    if (p !== 0) return p;
    return String(b.updatedAt).localeCompare(String(a.updatedAt));
  });
  return list;
}

function normalizeTimelineItem(item, meta = {}) {
  if (!item || typeof item !== 'object') return null;
  const timestamp = meta.timestamp || '';
  const seq = Number.isFinite(meta.seq) ? meta.seq : null;
  const baseId = meta.id || (seq !== null ? `seq-${seq}` : `${item.type}-${timestamp}`);

  if (item.type === 'user_message' && typeof item.text === 'string') {
    return { id: item.messageId || item.clientMessageId || baseId, role: 'user', text: item.text, timestamp, seq };
  }
  if (item.type === 'assistant_message' && typeof item.text === 'string') {
    return { id: item.messageId || baseId, role: 'assistant', text: item.text, timestamp, seq };
  }
  if (item.type === 'tool_call') {
    const name = item.name || 'tool';
    const status = item.status || 'running';
    const suffix = status === 'failed' && item.error ? `: ${item.error}` : '';
    return { id: item.callId || baseId, role: 'tool', text: `${name} (${status})${suffix}`, status, timestamp, seq };
  }
  if (item.type === 'error' && typeof item.message === 'string') {
    return { id: baseId, role: 'error', text: item.message, timestamp, seq };
  }
  if (item.type === 'notification' && typeof item.message === 'string') {
    return { id: baseId, role: 'system', text: item.message, timestamp, seq };
  }
  return null;
}

function normalizeTimelineEntries(entries) {
  const messages = [];
  for (const entry of entries || []) {
    if (!entry || typeof entry !== 'object') continue;
    const msg = normalizeTimelineItem(entry.item, {
      timestamp: entry.timestamp || '',
      seq: entry.seqEnd ?? entry.seqStart,
    });
    if (msg) messages.push(msg);
  }
  return messages;
}

function parseListenUrl(listen) {
  if (typeof listen !== 'string' || !listen.trim()) return null;
  const s = listen.trim();
  if (/^wss?:\/\//i.test(s)) return s;
  const m = s.match(/^(?:\[([^\]]+)\]|([^:]*)):(\d+)$/);
  if (!m) return null;
  let host = m[1] || m[2] || '127.0.0.1';
  const port = Number(m[3]);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null;
  if (host === '0.0.0.0' || host === '::' || host === '*') host = '127.0.0.1';
  const formattedHost = host.includes(':') ? `[${host}]` : host;
  return `ws://${formattedHost}:${port}/ws`;
}

function readPaseoConfig(paseoHome, env = process.env) {
  let url = env.PASEO_URL || DEFAULT_PASEO_URL;
  let password = env.PASEO_PASSWORD || undefined;
  if (paseoHome) {
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(paseoHome, 'config.json'), 'utf8'));
      if (!env.PASEO_URL) {
        const fromListen = parseListenUrl(raw?.daemon?.listen);
        if (fromListen) {
          url = fromListen;
        } else if (typeof raw?.daemon?.port === 'number') {
          url = `ws://127.0.0.1:${raw.daemon.port}/ws`;
        }
      }
      if (!password) {
        const cfgPassword = raw?.daemon?.auth?.password ?? raw?.daemon?.password;
        if (typeof cfgPassword === 'string' && cfgPassword) {
          password = cfgPassword;
        }
      }
    } catch { /* no local config.json or unreadable */ }
  }
  return { url, password };
}

function createPaseoSessionBridge({ url = DEFAULT_PASEO_URL, password, onEvent = () => {}, createClient } = {}) {
  let client = null;
  let connectPromise = null;
  let agentsSub = null;
  let unsubAgentUpdates = null;
  let timelineSub = null;
  let subscribedAgentId = null;

  async function ensureConnected() {
    if (client && client.getConnectionState?.().status === 'connected') return client;
    if (connectPromise) return connectPromise;
    connectPromise = (async () => {
      if (!client) {
        const factory = createClient || (await import('@getpaseo/client')).createPaseoClient;
        client = factory({
          url,
          ...(password ? { password } : {}),
          connectTimeoutMs: 4000,
          reconnect: { enabled: true, baseDelayMs: 1000, maxDelayMs: 10000 },
        });
      }
      await client.connect();
      if (!unsubAgentUpdates && typeof client.agents?.subscribe === 'function') {
        unsubAgentUpdates = client.agents.subscribe(() => {
          onEvent({ type: 'sessions_changed' });
        });
      }
      return client;
    })();
    try {
      return await connectPromise;
    } catch (error) {
      connectPromise = null;
      throw error;
    } finally {
      connectPromise = null;
    }
  }

  async function listSessions() {
    try {
      const c = await ensureConnected();
      const opts = agentsSub
        ? { scope: 'active', order: 'updated_at' }
        : { scope: 'active', order: 'updated_at', subscribe: {} };
      const res = await c.agents.list(opts);
      if (res.subscription && !agentsSub) agentsSub = res.subscription;
      return { ok: true, connected: true, sessions: filterVisibleSessions(res.entries) };
    } catch (error) {
      return { ok: false, connected: false, error: error?.message || 'Cannot reach Paseo daemon', sessions: [] };
    }
  }

  async function getMessages(agentId) {
    if (typeof agentId !== 'string' || !agentId) {
      return { ok: false, error: 'Missing session id', messages: [] };
    }
    try {
      const c = await ensureConnected();
      const res = await c.agents.ref(agentId).timeline.refetch({
        direction: 'tail',
        limit: 60,
        wholeTurns: true,
      });
      return {
        ok: true,
        agent: res.agent ? normalizeAgent(res.agent) : null,
        messages: normalizeTimelineEntries(res.entries),
      };
    } catch (error) {
      return { ok: false, error: error?.message || 'Could not load chat history', messages: [] };
    }
  }

  function unsubscribeMessages() {
    subscribedAgentId = null;
    if (timelineSub) {
      try {
        if (typeof timelineSub === 'function') timelineSub();
        else if (typeof timelineSub.unsubscribe === 'function') timelineSub.unsubscribe();
      } catch { /* ignore cleanup errors */ }
      timelineSub = null;
    }
  }

  async function subscribeMessages(agentId) {
    unsubscribeMessages();
    if (typeof agentId !== 'string' || !agentId) return { ok: false };
    try {
      const c = await ensureConnected();
      subscribedAgentId = agentId;
      timelineSub = c.agents.ref(agentId).timeline.subscribe((ev) => {
        if (subscribedAgentId !== agentId) return;
        const inner = ev?.event;
        if (!inner) return;
        if (inner.type === 'timeline') {
          const msg = normalizeTimelineItem(inner.item, {
            timestamp: inner.timestamp || ev.timestamp || '',
            seq: ev.seq,
          });
          if (msg) onEvent({ type: 'message', agentId, message: msg });
        } else if (inner.type === 'replacement' || inner.type === 'rewind' || inner.type === 'subscription_restored') {
          onEvent({ type: 'timeline_reset', agentId });
        } else if (inner.type === 'turn_started') {
          onEvent({ type: 'sessions_changed', agentId });
        } else if (inner.type === 'turn_completed' || inner.type === 'turn_failed' || inner.type === 'turn_canceled') {
          onEvent({ type: 'sessions_changed', agentId });
          onEvent({ type: 'timeline_reset', agentId });
        }
      });
      if (timelineSub?.ready) await timelineSub.ready.catch(() => {});
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error?.message || 'Could not subscribe to session' };
    }
  }

  async function sendMessage(agentId, text) {
    if (typeof agentId !== 'string' || !agentId) return { ok: false, error: 'Missing session id' };
    if (typeof text !== 'string' || !text.trim()) return { ok: false, error: 'Enter a message' };
    try {
      const c = await ensureConnected();
      await c.agents.ref(agentId).send(text.trim());
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error?.message || 'Could not send message' };
    }
  }

  async function dispose() {
    unsubscribeMessages();
    if (unsubAgentUpdates) {
      try { unsubAgentUpdates(); } catch { /* ignore */ }
      unsubAgentUpdates = null;
    }
    if (agentsSub) {
      try {
        if (typeof agentsSub === 'function') agentsSub();
        else if (typeof agentsSub.unsubscribe === 'function') agentsSub.unsubscribe();
      } catch { /* ignore */ }
      agentsSub = null;
    }
    if (client) {
      try { await client.close(); } catch { /* ignore */ }
      client = null;
    }
  }

  return { listSessions, getMessages, subscribeMessages, unsubscribeMessages, sendMessage, dispose };
}

module.exports = {
  DEFAULT_PASEO_URL,
  normalizeAgent,
  filterVisibleSessions,
  normalizeTimelineItem,
  normalizeTimelineEntries,
  readPaseoConfig,
  createPaseoSessionBridge,
};
