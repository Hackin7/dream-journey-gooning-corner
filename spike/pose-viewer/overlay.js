// Desktop-pet overlay: reacts to Paseo notifications streamed by server.py.
import { createNotifyQueue, pickLine, bubbleLines } from './notify-queue.js';

const BUBBLE_MS = 15000;
const MAX_ROWS = 5; // matches bubbleLines() in notify-queue.js
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function startOverlay(api) {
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
    setInteractive((!bubble.hidden && bubble.contains(e.target)) || api.isOverHer(e.clientX, e.clientY));
  });
  document.addEventListener('mouseleave', () => { if (!dragging) setInteractive(false); });
  addEventListener('mousedown', (e) => {
    if (e.button !== 0 || !interactive || bubble.contains(e.target)) return;
    dragging = true;
    bridge?.dragStart();
  });
  addEventListener('mouseup', () => { if (dragging) { dragging = false; bridge?.dragEnd(); } });
  bubble.addEventListener('click', hideBubble);
}
