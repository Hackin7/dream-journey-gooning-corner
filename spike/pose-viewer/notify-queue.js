// Queue of Paseo notifications for the overlay. Pure logic: no DOM, no three.js.

const FACE = { finished: 'Smile', permission: 'Flustered', failed: 'Sad', several: 'Smile' };
const STATUS = { finished: 'Finished', permission: 'Needs your OK', failed: 'Failed' };
const MAX_BUBBLE_ITEMS = 5;

export function createNotifyQueue() {
  let items = [];
  return {
    push(n) {
      if (n.kind === 'resolved') {
        items = items.filter((i) => !(i.kind === 'permission' && i.agentId === n.agentId));
        return;
      }
      items.push(n);
    },
    next() {
      if (!items.length) return null;
      const taken = items;
      items = [];
      const lineKind = taken.length === 1
        ? taken[0].kind
        : taken.every((i) => i.kind === 'finished')
          ? 'several'
          : taken.some((i) => i.kind === 'permission') ? 'permission' : 'failed';
      return { lineKind, face: FACE[lineKind], items: taken };
    },
    size: () => items.length,
  };
}

export function pickLine(kind, available, rand = Math.random) {
  const matches = available.filter((name) => name.startsWith(kind + '-'));
  return matches.length ? matches[Math.floor(rand() * matches.length)] : null;
}

export function bubbleLines(items) {
  const lines = items.slice(0, MAX_BUBBLE_ITEMS).map((i) => `${i.title} — ${i.project} · ${STATUS[i.kind]}`);
  if (items.length > MAX_BUBBLE_ITEMS) lines.push(`+${items.length - MAX_BUBBLE_ITEMS} more`);
  return lines;
}
