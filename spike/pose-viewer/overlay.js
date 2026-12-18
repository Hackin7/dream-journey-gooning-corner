// Desktop-pet overlay: reacts to Paseo notifications streamed by server.py.
import { createNotifyQueue, pickLine, bubbleLines } from './notify-queue.js';
import { cycleCharacter, resolveCharacter, characterUrl } from './characters.js';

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
  const queue = createNotifyQueue();
  let current = null, dismiss = null, muted = false;

  function hideBubble() { bubble.hidden = true; dismiss?.(); }

  new EventSource('/api/events').onmessage = (e) => {
    let n;
    try { n = JSON.parse(e.data); } catch { return; }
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
      // Each row opens its own session in Paseo; a trailing "+N more" row just dismisses.
      bubble.replaceChildren(...bubbleLines(reaction.items).map((text, i) => {
        const row = document.createElement('div');
        row.textContent = text;
        const item = reaction.items[i];
        if (item && i < MAX_ROWS) {
          row.className = 'open';
          row.title = 'Open in Paseo';
          row.addEventListener('click', () => bridge?.openAgent?.(item.agentId));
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

  // Click-through everywhere except her body and the bubble (Electron only).
  let interactive = false, dragging = false, lastCheck = 0;
  const setInteractive = (on) => { if (on !== interactive) { interactive = on; bridge?.setInteractive(on); } };
  addEventListener('mousemove', (e) => {
    if (dragging || performance.now() - lastCheck < 50) return;
    lastCheck = performance.now();
    const overUi = (!bubble.hidden && bubble.contains(e.target)) || (!nav.hidden && nav.contains(e.target)) ||
      !!e.target.closest('[data-overlay-interactive]');
    setInteractive(overUi || api.isOverHer(e.clientX, e.clientY));
  });
  document.addEventListener('mouseleave', () => { if (!dragging) setInteractive(false); });
  addEventListener('mousedown', (e) => {
    if (e.button !== 0 || !interactive || bubble.contains(e.target) || nav.contains(e.target) ||
        e.target.closest('[data-overlay-interactive]')) return;
    dragging = true;
    bridge?.dragStart();
  });
  addEventListener('mouseup', () => { if (dragging) { dragging = false; bridge?.dragEnd(); } });
  bubble.addEventListener('click', hideBubble);

  // ◀ ▶ character switcher, shown while the pointer is over the overlay.
  const nav = document.getElementById('charNav');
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
