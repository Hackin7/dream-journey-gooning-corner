// Desktop-pet overlay: reacts to Paseo notifications streamed by server.py,
// and lets the user click the character (or switch to a compact 2-3 running tasks card)
// to view active sessions, read chat history, and send messages.
import { createNotifyQueue, pickLine, bubbleLines } from './notify-queue.js';
import { cycleCharacter, resolveCharacter, characterUrl } from './characters.js';
import { isClickGesture } from './session-panel-logic.js';
import { createSessionUI } from './session-panel.js';

const BUBBLE_MS = 15000;
const MAX_ROWS = 5; // matches bubbleLines() in notify-queue.js
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const SAVED_CHARACTER = 'overlay.character';

// Which character this overlay page shows: ?character=<id>, else the last one picked, else the first.
// A character drawn by a different renderer is handed to that renderer's page.
export async function loadCharacters(renderer = 'mmd') {
  const list = await (await fetch('characters.json')).json();
  const requested = new URLSearchParams(location.search).get('character');
  const current = resolveCharacter(list, requested, localStorage.getItem(SAVED_CHARACTER));
  localStorage.setItem(SAVED_CHARACTER, current.id);
  window.overlayBridge?.saveCharacter?.(current.id); // Electron keeps it in a file across restarts
  if (current.renderer !== renderer) {
    location.replace(characterUrl(current));
    return new Promise(() => {}); // page is navigating away
  }
  return { list, current };
}

export function startOverlay(api, characters = null) {
  const bridge = window.overlayBridge; // provided by overlay-app/preload.js; absent in a normal browser
  const bubble = document.getElementById('bubble');
  const nav = document.getElementById('charNav');
  const queue = createNotifyQueue();
  let current = null, dismiss = null, muted = false;

  // Click-through everywhere except her body, the bubble, and interactive overlay UI (Electron only).
  let interactive = false, dragging = false, pointerDown = null, dragTarget = null, lastCheck = 0;
  const setInteractive = (on) => { if (on !== interactive) { interactive = on; bridge?.setInteractive(on); } };
  // Main makes the window click-through by itself when the panel closes or it's minimised;
  // mirror that here, or hovering her afterwards is a no-op and the overlay seems frozen.
  const syncClickThrough = () => { interactive = false; lastCheck = 0; };

  function minimize() {
    if (!bridge?.minimize) return;
    sessionUI.closePanel();
    syncClickThrough();
    bridge.minimize();
  }

  const sessionUI = createSessionUI({
    bridge,
    onPanelStateChange: (open) => {
      if (open) setInteractive(true);
      else syncClickThrough();
    },
    onMinimize: bridge?.minimize ? minimize : null,
  });

  // Hidden/shown from the tray as well: main leaves it click-through either way.
  bridge?.onVisibility?.((visible) => {
    if (!visible) sessionUI.closePanel();
    syncClickThrough();
    pointerDown = null; dragTarget = null; dragging = false;
  });

  // "−" in Character mode (Tasks mode has its own in the card header). Restore from the tray icon.
  if (bridge?.minimize) {
    const minBtn = document.createElement('button');
    minBtn.id = 'minimizeOverlay';
    minBtn.type = 'button';
    minBtn.textContent = '−';
    minBtn.title = 'Minimise (click the tray icon to bring her back)';
    minBtn.setAttribute('aria-label', 'Minimise overlay');
    minBtn.dataset.overlayInteractive = '';
    minBtn.addEventListener('click', (e) => { e.stopPropagation(); minimize(); });
    document.body.append(minBtn);
  }

  function hideBubble() { bubble.hidden = true; dismiss?.(); }

  new EventSource('/api/events').onmessage = (e) => {
    let n;
    try { n = JSON.parse(e.data); } catch { return; }
    if (sessionUI.handleServerEvent(n)) return;
    if (n.kind === 'resolved' && current?.items.every((i) => i.kind === 'permission' && i.agentId === n.agentId)) hideBubble();
    queue.push(n);
    pump();
  };
  bridge?.onMute?.((value) => { muted = value; });
  // A running Electron main process may predate this bridge method during development.
  bridge?.getMute?.().then((value) => { muted = value; }).catch(() => {});

  async function lineAudio(kind) {
    if (muted) return null;
    try {
      const { lines } = await (await fetch('/api/lines')).json();
      const name = pickLine(kind, lines);
      if (!name) return null;
      const res = await fetch(`/api/lines/${name}.wav`);
      return res.ok ? await res.arrayBuffer() : null;
    } catch {
      return null; // voice server not ready: bubble only
    }
  }

  async function pump() {
    if (current) return;
    const reaction = queue.next();
    if (!reaction) return;
    current = reaction;
    api.setActive(true);
    try {
      api.setFace(reaction.face);
      // Each row opens its own session in Paseo (or in the overlay chat if outside Electron);
      // a trailing "+N more" row just dismisses.
      bubble.replaceChildren(...bubbleLines(reaction.items).map((text, i) => {
        const row = document.createElement('div');
        row.textContent = text;
        const item = reaction.items[i];
        if (item && i < MAX_ROWS) {
          row.className = 'open';
          row.title = bridge?.openAgent ? 'Open in Paseo' : 'Open session chat';
          row.addEventListener('click', () => {
            if (bridge?.openAgent) bridge.openAgent(item.agentId);
            else sessionUI.openPanel(item.agentId);
          });
        }
        return row;
      }));
      bubble.hidden = false;
      const dismissed = new Promise((resolve) => { dismiss = resolve; setTimeout(resolve, BUBBLE_MS); });
      const audio = await lineAudio(reaction.lineKind);
      if (audio) await Promise.race([api.play(audio), sleep(BUBBLE_MS)]);
      await dismissed;
    } finally {
      dismiss = null; current = null; bubble.hidden = true;
      api.setFace('Neutral'); api.setActive(false);
      pump();
    }
  }

  // Pet mode (♥ Pet button): pressing on her pets her instead of dragging the window
  // or toggling the session panel. Only offered when the renderer supports onPet.
  let petMode = false, petPointerId = null, petLast = null, petLastHeart = 0;
  const viewEl = document.getElementById('view');

  function spawnPetHeart(clientX, clientY) {
    if (!viewEl) return;
    const r = viewEl.getBoundingClientRect();
    const el = document.createElement('span');
    el.className = 'pet-heart';
    el.textContent = Math.random() < 0.78 ? '♥' : '✦';
    el.style.left = `${clientX - r.left}px`;
    el.style.top = `${clientY - r.top}px`;
    el.style.setProperty('--dx', `${Math.round((Math.random() - 0.5) * 34)}px`);
    viewEl.appendChild(el);
    el.addEventListener('animationend', () => el.remove(), { once: true });
  }

  let petBtn = null;
  if (api.onPet) {
    petBtn = document.createElement('button');
    petBtn.id = 'petOverlay';
    petBtn.type = 'button';
    petBtn.dataset.overlayInteractive = '';
    petBtn.setAttribute('aria-pressed', 'false');
    petBtn.textContent = '♥ Pet';
    petBtn.title = 'Toggle Pet mode (rub her to pet instead of moving the window or opening chat)';
    petBtn.addEventListener('click', () => {
      petMode = !petMode;
      petPointerId = null; petLast = null;
      document.body.classList.toggle('petting', petMode);
      document.body.classList.remove('pet-active');
      petBtn.classList.toggle('on', petMode);
      petBtn.setAttribute('aria-pressed', String(petMode));
      if (!petMode) api.onPet({ type: 'end' });
    });
    document.body.appendChild(petBtn);
  }

  function isOverInteractiveUi(target) {
    if (!target || typeof target.closest !== 'function') return false;
    return (!bubble.hidden && bubble.contains(target)) ||
      (!nav.hidden && nav.contains(target)) ||
      !!target.closest('[data-overlay-interactive]');
  }

  addEventListener('mousemove', (e) => {
    // The mouseup can be lost (e.g. released over another window); without this the next
    // hover would start a "drag" and the overlay would follow the cursor.
    if (pointerDown && (e.buttons & 1) === 0) {
      if (dragging) bridge?.dragEnd();
      pointerDown = null; dragTarget = null; dragging = false;
    }
    if (pointerDown && !dragging && !isClickGesture(pointerDown, e)) {
      dragging = true;
      bridge?.dragStart();
    }
    // Mid-press or mid-stroke the cursor may slide off her; keep the window interactive
    // until release, or the mouseup goes to the window underneath.
    if (pointerDown || dragging || petPointerId !== null || performance.now() - lastCheck < 50) return;
    lastCheck = performance.now();
    const overUi = isOverInteractiveUi(e.target);
    const overCharacter = sessionUI.getMode() === 'character' && api.isOverHer(e.clientX, e.clientY);
    setInteractive(overUi || overCharacter);
  });
  document.addEventListener('mouseleave', () => { if (!dragging && petPointerId === null) setInteractive(false); });

  addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    const dragHandle = e.target?.closest?.('[data-overlay-drag]');
    if (dragHandle && !e.target.closest('button, a, input, textarea')) {
      pointerDown = { screenX: e.screenX, screenY: e.screenY, clientX: e.clientX, clientY: e.clientY };
      dragTarget = 'handle';
      dragging = false;
      return;
    }
    if (isOverInteractiveUi(e.target)) return;
    if (sessionUI.getMode() !== 'character') return;
    if (petMode) return; // the pointer handlers below pet her instead
    const overCharacter = interactive || api.isOverHer(e.clientX, e.clientY);
    if (!overCharacter) return;
    pointerDown = { screenX: e.screenX, screenY: e.screenY, clientX: e.clientX, clientY: e.clientY };
    dragTarget = 'character';
    dragging = false;
  });

  addEventListener('mouseup', (e) => {
    if (!pointerDown) return;
    const wasDragging = dragging;
    const down = pointerDown;
    const target = dragTarget;
    pointerDown = null;
    dragTarget = null;
    dragging = false;
    if (wasDragging) {
      bridge?.dragEnd();
    } else if (target === 'character' && isClickGesture(down, e)) {
      sessionUI.togglePanel();
    }
  });

  bubble.addEventListener('click', hideBubble);

  if (api.onPet) {
    addEventListener('pointerdown', (e) => {
      if (!petMode || e.button > 0 || isOverInteractiveUi(e.target)) return;
      if (sessionUI.getMode() !== 'character' || !(interactive || api.isOverHer(e.clientX, e.clientY))) return;
      petPointerId = e.pointerId;
      petLast = [e.clientX, e.clientY];
      document.body.classList.add('pet-active');
      api.onPet({ type: 'start', x: e.clientX, y: e.clientY, dx: 0, dy: 0, dist: 0 });
      petLastHeart = performance.now();
      spawnPetHeart(e.clientX, e.clientY);
    });
    const endPet = (e) => {
      if (petPointerId !== e.pointerId) return;
      petPointerId = null; petLast = null;
      document.body.classList.remove('pet-active');
      api.onPet({ type: 'end' });
      setInteractive(isOverInteractiveUi(e.target) ||
        (sessionUI.getMode() === 'character' && api.isOverHer(e.clientX, e.clientY)));
    };
    addEventListener('pointermove', (e) => {
      if (!petMode || petPointerId !== e.pointerId || !petLast) return;
      if ((e.buttons & 1) === 0) { endPet(e); return; }
      const dx = e.clientX - petLast[0], dy = e.clientY - petLast[1];
      const dist = Math.hypot(dx, dy);
      if (dist > 1) {
        petLast = [e.clientX, e.clientY];
        api.onPet({ type: 'move', x: e.clientX, y: e.clientY, dx, dy, dist });
        const nowMs = performance.now();
        if (nowMs - petLastHeart > 180) {
          petLastHeart = nowMs;
          spawnPetHeart(e.clientX, e.clientY);
        }
      }
    });
    addEventListener('pointerup', endPet);
    addEventListener('pointercancel', endPet);
  }

  // ◀ ▶ character switcher, shown while the pointer is over the overlay.
  if (characters && characters.list.length > 1) {
    const go = (step) => { location.href = characterUrl(cycleCharacter(characters.list, characters.current.id, step)); };
    for (const [id, step] of [['prevChar', -1], ['nextChar', 1]]) {
      const button = document.getElementById(id);
      button.title = cycleCharacter(characters.list, characters.current.id, step).name;
      button.addEventListener('click', () => go(step));
    }
    nav.hidden = false;
  }
  addEventListener('mousemove', () => document.body.classList.add('hovering'));
  document.addEventListener('mouseleave', () => document.body.classList.remove('hovering'));
}
