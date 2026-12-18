// Character list helpers for the overlay. Pure logic; the list itself lives in characters.json.

const PAGES = { mmd: './', live2d: './live2d.html' };

export function cycleCharacter(list, currentId, step) {
  const index = Math.max(0, list.findIndex((c) => c.id === currentId));
  return list[(index + step + list.length) % list.length];
}

export function resolveCharacter(list, requestedId, savedId) {
  return list.find((c) => c.id === requestedId) || list.find((c) => c.id === savedId) || list[0];
}

export function characterUrl(character) {
  return `${PAGES[character.renderer]}?overlay=1&character=${encodeURIComponent(character.id)}`;
}
