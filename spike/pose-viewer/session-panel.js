// Interactive session list, chat view, and compact 2-3 running tasks toggle for the desktop overlay.
import { formatRelativeTime, mergeMessage, pickCompactTasks, statusMeta } from './session-panel-logic.js';

const SAVED_MODE = 'overlay.mode';
const REFRESH_MS = 10000;

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function createTransport(bridge) {
  if (bridge?.listSessions) {
    return {
      listSessions: () => bridge.listSessions(),
      getMessages: (id) => bridge.getSessionMessages(id),
      sendMessage: (id, text) => bridge.sendSessionMessage(id, text),
      subscribe: (id) => bridge.subscribeSession?.(id),
      unsubscribe: () => bridge.unsubscribeSession?.(),
      onEvent: (cb) => bridge.onSessionEvent?.(cb),
    };
  }
  return {
    async listSessions() {
      try {
        const res = await fetch('/api/sessions');
        if (!res.ok) return { ok: false, connected: false, error: `HTTP ${res.status}`, sessions: [] };
        const data = await res.json();
        return { ok: true, connected: true, sessions: data.sessions || [] };
      } catch {
        return { ok: false, connected: false, error: 'Cannot reach local server', sessions: [] };
      }
    },
    async getMessages(id) {
      try {
        const res = await fetch(`/api/sessions/${encodeURIComponent(id)}/messages`);
        if (!res.ok) return { ok: false, error: `HTTP ${res.status}`, messages: [] };
        return await res.json();
      } catch {
        return { ok: false, error: 'Could not load chat history', messages: [] };
      }
    },
    async sendMessage(id, text) {
      try {
        const res = await fetch(`/api/sessions/${encodeURIComponent(id)}/messages`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text, role: 'user' }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) return { ok: false, error: data.error || `HTTP ${res.status}` };
        return { ok: true, message: data.message, localOnly: true };
      } catch {
        return { ok: false, error: 'Could not send message' };
      }
    },
    subscribe: () => {},
    unsubscribe: () => {},
    onEvent: () => {},
  };
}

export function createSessionUI({ bridge, onPanelStateChange = () => {}, onMinimize = null } = {}) {
  const transport = createTransport(bridge);

  let mode = localStorage.getItem(SAVED_MODE) === 'tasks' ? 'tasks' : 'character';
  let panelOpen = false;
  let panelSide = 'left';
  let activeSessionId = null;
  let sessions = [];
  let messages = [];
  let connected = true;
  let listError = '';
  let chatError = '';
  let loadingList = false;
  let loadingChat = false;
  let sending = false;
  let pollTimer = null;

  // --- Mount DOM elements ---
  const panel = el('section');
  panel.id = 'sessionPanel';
  panel.hidden = true;
  panel.dataset.overlayInteractive = '1';
  panel.setAttribute('aria-label', 'Running sessions and chat');

  const compact = el('section');
  compact.id = 'compactTasks';
  compact.hidden = true;
  compact.dataset.overlayInteractive = '1';
  compact.setAttribute('aria-label', 'Currently running tasks');

  const modeToggle = el('button', 'mode-toggle-btn', 'Tasks');
  modeToggle.id = 'modeToggle';
  modeToggle.type = 'button';
  modeToggle.dataset.overlayInteractive = '1';
  modeToggle.title = 'Switch to compact running tasks list';
  modeToggle.addEventListener('click', (e) => {
    e.stopPropagation();
    setMode('tasks');
  });

  document.body.append(panel, compact, modeToggle);

  // --- Panel inner structure ---
  const header = el('div', 'sp-header');
  const backBtn = el('button', 'sp-icon-btn sp-back', '←');
  backBtn.type = 'button';
  backBtn.title = 'Back to sessions';
  backBtn.hidden = true;
  backBtn.addEventListener('click', () => showList());

  const titleWrap = el('div', 'sp-title-wrap');
  const titleEl = el('div', 'sp-title', 'Running sessions');
  const subtitleEl = el('div', 'sp-subtitle');
  titleWrap.append(titleEl, subtitleEl);

  const actions = el('div', 'sp-actions');
  const openPaseoBtn = el('button', 'sp-icon-btn', '↗');
  openPaseoBtn.type = 'button';
  openPaseoBtn.title = 'Open in Paseo';
  openPaseoBtn.hidden = true;
  openPaseoBtn.addEventListener('click', () => {
    if (activeSessionId) bridge?.openAgent?.(activeSessionId);
  });

  const refreshBtn = el('button', 'sp-icon-btn', '↻');
  refreshBtn.type = 'button';
  refreshBtn.title = 'Refresh sessions';
  refreshBtn.addEventListener('click', () => {
    if (activeSessionId) loadChat(activeSessionId);
    else refreshSessions();
  });

  const closeBtn = el('button', 'sp-icon-btn', '×');
  closeBtn.type = 'button';
  closeBtn.title = 'Close (Esc)';
  closeBtn.addEventListener('click', () => closePanel());

  actions.append(openPaseoBtn, refreshBtn, closeBtn);
  header.append(backBtn, titleWrap, actions);

  const listBody = el('div', 'sp-list');
  const chatWrap = el('div', 'sp-chat-wrap');
  chatWrap.hidden = true;
  const chatLog = el('div', 'sp-chat-log');
  const chatNotice = el('div', 'sp-chat-error');
  chatNotice.hidden = true;

  const composer = el('form', 'sp-composer');
  const input = el('textarea', 'sp-input');
  input.rows = 1;
  input.placeholder = 'Message this session…';
  input.setAttribute('aria-label', 'Message input');
  const sendBtn = el('button', 'sp-send', 'Send');
  sendBtn.type = 'submit';
  composer.append(input, sendBtn);

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      composer.requestSubmit();
    }
  });
  input.addEventListener('input', () => {
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 96) + 'px';
  });
  composer.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text || !activeSessionId || sending) return;
    sending = true;
    chatError = '';
    sendBtn.disabled = true;
    const optimistic = {
      id: `opt-${Date.now()}`,
      role: 'user',
      text,
      timestamp: new Date().toISOString(),
      optimistic: true,
    };
    messages = mergeMessage(messages, optimistic);
    input.value = '';
    input.style.height = 'auto';
    renderChat();

    const res = await transport.sendMessage(activeSessionId, text);
    sending = false;
    sendBtn.disabled = false;
    if (!res?.ok) {
      messages = messages.filter((m) => m.id !== optimistic.id);
      input.value = text;
      chatError = res?.error || 'Could not send message';
      renderChat();
    } else {
      if (res.message) messages = mergeMessage(messages, res.message);
      if (res.localOnly) {
        chatError = 'Browser preview only: saved locally, not delivered to Paseo. Use the Electron overlay app to send.';
      }
      renderChat();
    }
    input.focus();
  });

  chatWrap.append(chatLog, chatNotice, composer);
  panel.append(header, listBody, chatWrap);

  // --- Helpers ---
  function findSession(id) {
    return sessions.find((s) => s.id === id) || null;
  }

  function applyLayoutClasses() {
    document.body.classList.toggle('mode-tasks', mode === 'tasks');
    document.body.classList.toggle('panel-open', panelOpen);
    document.body.classList.toggle('panel-right', panelOpen && panelSide === 'right');
    compact.hidden = !(mode === 'tasks' && !panelOpen);
    modeToggle.hidden = mode === 'tasks' || panelOpen;
  }

  function setMode(next, { persist = true } = {}) {
    if (next !== 'character' && next !== 'tasks') return;
    // The window was sized for the old mode's panel layout; reopen fresh in the new mode.
    if (panelOpen && next !== mode) closePanel();
    mode = next;
    localStorage.setItem(SAVED_MODE, mode);
    if (persist) bridge?.setOverlayMode?.(mode);
    applyLayoutClasses();
    if (mode === 'tasks') {
      refreshSessions();
      startPolling();
    } else if (!panelOpen) {
      stopPolling();
    }
    renderCompact();
  }

  function startPolling() {
    if (pollTimer) return;
    pollTimer = setInterval(() => {
      if (panelOpen || mode === 'tasks') refreshSessions();
    }, REFRESH_MS);
  }

  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  async function openPanel(sessionId = null) {
    if (!panelOpen) {
      panelOpen = true;
      if (bridge?.setPanelOpen) {
        try {
          // Tasks mode shows the chat over the card's own spot, so the window keeps its size.
          const state = await bridge.setPanelOpen(true, mode !== 'tasks');
          if (state?.side) panelSide = state.side;
        } catch { /* fallback to default side */ }
      }
      panel.hidden = false;
      applyLayoutClasses();
      onPanelStateChange(true);
      startPolling();
    }
    await refreshSessions();
    if (sessionId) {
      await openChat(sessionId);
    } else {
      showList();
    }
  }

  async function closePanel() {
    if (!panelOpen) return;
    panelOpen = false;
    activeSessionId = null;
    transport.unsubscribe();
    panel.hidden = true;
    applyLayoutClasses();
    if (bridge?.setPanelOpen) {
      try { await bridge.setPanelOpen(false); } catch { /* ignore */ }
    }
    onPanelStateChange(false);
    if (mode !== 'tasks') stopPolling();
  }

  function togglePanel() {
    if (panelOpen) closePanel();
    else openPanel();
  }

  function showList() {
    activeSessionId = null;
    transport.unsubscribe();
    backBtn.hidden = true;
    openPaseoBtn.hidden = true;
    titleEl.textContent = 'Running sessions';
    const runningCount = pickCompactTasks(sessions, 3).runningCount;
    subtitleEl.textContent = runningCount > 0 ? `${runningCount} active` : `${sessions.length} total`;
    listBody.hidden = false;
    chatWrap.hidden = true;
    renderList();
  }

  async function openChat(agentId) {
    activeSessionId = agentId;
    const s = findSession(agentId);
    backBtn.hidden = false;
    openPaseoBtn.hidden = !bridge?.openAgent;
    titleEl.textContent = s?.title || 'Session chat';
    subtitleEl.textContent = s ? [s.project, statusMeta(s).label].filter(Boolean).join(' · ') : '';
    listBody.hidden = true;
    chatWrap.hidden = false;
    messages = [];
    chatError = '';
    await loadChat(agentId);
    transport.subscribe(agentId);
    input.focus();
  }

  async function loadChat(agentId) {
    loadingChat = true;
    renderChat();
    const res = await transport.getMessages(agentId);
    if (activeSessionId !== agentId) return;
    loadingChat = false;
    if (res?.ok) {
      messages = res.messages || [];
      if (res.agent) {
        const idx = sessions.findIndex((s) => s.id === res.agent.id);
        if (idx >= 0) sessions[idx] = res.agent;
        titleEl.textContent = res.agent.title || titleEl.textContent;
        subtitleEl.textContent = [res.agent.project, statusMeta(res.agent).label].filter(Boolean).join(' · ');
      }
      chatError = '';
    } else {
      chatError = res?.error || 'Could not load chat history';
    }
    renderChat();
  }

  async function refreshSessions() {
    loadingList = sessions.length === 0;
    if (panelOpen && !activeSessionId) renderList();
    const res = await transport.listSessions();
    loadingList = false;
    connected = res?.connected !== false && res?.ok !== false;
    listError = res?.ok === false ? (res.error || 'Paseo daemon offline') : '';
    if (Array.isArray(res?.sessions)) sessions = res.sessions;
    if (panelOpen && !activeSessionId) {
      const runningCount = pickCompactTasks(sessions, 3).runningCount;
      subtitleEl.textContent = runningCount > 0 ? `${runningCount} active` : `${sessions.length} total`;
      renderList();
    } else if (panelOpen && activeSessionId) {
      const s = findSession(activeSessionId);
      if (s) {
        titleEl.textContent = s.title;
        subtitleEl.textContent = [s.project, statusMeta(s).label].filter(Boolean).join(' · ');
      }
    }
    renderCompact();
  }

  // --- Rendering ---
  function buildSessionRow(session, { compactRow = false } = {}) {
    const row = el('button', compactRow ? 'ct-row' : 'sp-row');
    row.type = 'button';
    const meta = statusMeta(session);
    const dot = el('span', `sp-dot tone-${meta.tone}`);
    dot.title = meta.label;

    const info = el('div', 'sp-row-info');
    const name = el('div', 'sp-row-title', session.title);
    const subParts = [session.project, meta.label];
    const rel = formatRelativeTime(session.updatedAt);
    if (rel) subParts.push(rel);
    const sub = el('div', 'sp-row-sub', subParts.filter(Boolean).join(' · '));
    info.append(name, sub);

    row.append(dot, info);
    row.addEventListener('click', () => {
      if (panelOpen) openChat(session.id);
      else openPanel(session.id);
    });
    return row;
  }

  // Session updates arrive ~once a second while agents work. Rebuilding identical rows would
  // replace the row under a press, and the browser then fires no click: skip no-op renders.
  const rowKey = (s) => [s.id, s.title, s.project, statusMeta(s).label, formatRelativeTime(s.updatedAt)];
  let lastListKey = '', lastCompactKey = '';

  function renderList() {
    const key = JSON.stringify([loadingList, connected, listError, sessions.map(rowKey)]);
    if (key === lastListKey && listBody.childElementCount) return;
    lastListKey = key;
    listBody.replaceChildren();
    if (loadingList) {
      listBody.append(el('div', 'sp-empty', 'Loading sessions…'));
      return;
    }
    if (!connected && sessions.length === 0) {
      listBody.append(el('div', 'sp-empty', listError || 'Paseo daemon is not running on 127.0.0.1:6767.'));
      return;
    }
    if (sessions.length === 0) {
      listBody.append(el('div', 'sp-empty', 'No running sessions right now.'));
      return;
    }
    for (const s of sessions) listBody.append(buildSessionRow(s));
  }

  function renderChat() {
    const nearBottom = chatLog.scrollHeight - chatLog.scrollTop - chatLog.clientHeight < 60;
    chatLog.replaceChildren();
    if (loadingChat && messages.length === 0) {
      chatLog.append(el('div', 'sp-empty', 'Loading chat…'));
    } else if (messages.length === 0) {
      chatLog.append(el('div', 'sp-empty', 'No messages yet. Type below to chat with this session.'));
    } else {
      for (const m of messages) {
        const item = el('div', `sp-msg role-${m.role}${m.optimistic ? ' is-optimistic' : ''}`);
        const body = el('div', 'sp-msg-body', m.text);
        item.append(body);
        chatLog.append(item);
      }
    }
    chatNotice.hidden = !chatError;
    chatNotice.textContent = chatError;
    if (nearBottom || messages.length <= 2) {
      chatLog.scrollTop = chatLog.scrollHeight;
    }
  }

  function renderCompact() {
    const picked = pickCompactTasks(sessions, 3);
    const key = JSON.stringify([connected, picked.runningCount, picked.remaining, picked.items.map(rowKey)]);
    if (key === lastCompactKey && compact.childElementCount) return;
    lastCompactKey = key;
    compact.replaceChildren();

    const bar = el('div', 'ct-header');
    bar.dataset.overlayDrag = '1';
    const label = el('span', 'ct-title', picked.runningCount > 0 ? `Running (${picked.runningCount})` : 'Tasks');
    const btns = el('div', 'ct-actions');
    const toChar = el('button', 'ct-switch-btn', 'Character');
    toChar.type = 'button';
    toChar.title = 'Switch back to character overlay';
    toChar.addEventListener('click', (e) => {
      e.stopPropagation();
      setMode('character');
    });
    btns.append(toChar);
    if (onMinimize) {
      const minBtn = el('button', 'ct-min-btn', '−');
      minBtn.type = 'button';
      minBtn.title = 'Minimise (click the tray icon to bring it back)';
      minBtn.setAttribute('aria-label', 'Minimise overlay');
      minBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        onMinimize();
      });
      btns.append(minBtn);
    }
    bar.append(label, btns);

    const body = el('div', 'ct-list');
    if (!connected && picked.items.length === 0) {
      body.append(el('div', 'ct-empty', 'Paseo offline'));
    } else if (picked.items.length === 0) {
      body.append(el('div', 'ct-empty', 'No running tasks'));
    } else {
      for (const s of picked.items) body.append(buildSessionRow(s, { compactRow: true }));
    }

    compact.append(bar, body);

    if (picked.remaining > 0) {
      const more = el('button', 'ct-more', `+${picked.remaining} more · All sessions`);
      more.type = 'button';
      more.addEventListener('click', () => openPanel());
      compact.append(more);
    }
  }

  // --- Live events ---
  function handleLiveEvent(ev) {
    if (!ev || typeof ev !== 'object') return;
    if (ev.type === 'message' && ev.agentId && ev.agentId === activeSessionId && ev.message) {
      messages = mergeMessage(messages, ev.message);
      renderChat();
    } else if (ev.type === 'timeline_reset' && ev.agentId && ev.agentId === activeSessionId) {
      loadChat(activeSessionId);
    } else if (ev.type === 'sessions_changed') {
      if (panelOpen || mode === 'tasks') refreshSessions();
    }
  }

  transport.onEvent(handleLiveEvent);

  function handleServerEvent(n) {
    if (!n || typeof n !== 'object') return false;
    if (n.kind === 'session_message') {
      handleLiveEvent({ type: 'message', agentId: n.agentId, message: n.message });
      return true;
    }
    if (n.kind === 'sessions_changed') {
      handleLiveEvent({ type: 'sessions_changed', agentId: n.agentId });
      return true;
    }
    if (panelOpen || mode === 'tasks') refreshSessions();
    return false;
  }

  addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && panelOpen) closePanel();
  });

  bridge?.onOverlayMode?.((nextMode) => setMode(nextMode, { persist: false }));
  bridge?.getOverlayMode?.().then((saved) => {
    if (saved === 'character' || saved === 'tasks') setMode(saved, { persist: false });
  }).catch(() => {});

  applyLayoutClasses();
  if (mode === 'tasks') {
    refreshSessions();
    startPolling();
  }
  renderCompact();

  return {
    togglePanel,
    openPanel,
    closePanel,
    setMode,
    isPanelOpen: () => panelOpen,
    getMode: () => mode,
    handleServerEvent,
  };
}
