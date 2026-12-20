// Pure window-bounds math for expanding/collapsing the session & chat panel beside the character
// without shifting the character's position on screen.

function computeExpandedBounds({ x, y, collapsedWidth, height, panelWidth, workArea }) {
  const totalWidth = collapsedWidth + panelWidth;
  if (!workArea || (x - panelWidth >= workArea.x)) {
    return { x: x - panelWidth, y, width: totalWidth, height, side: 'left' };
  }
  const maxRight = workArea.x + workArea.width;
  if (x + totalWidth <= maxRight) {
    return { x, y, width: totalWidth, height, side: 'right' };
  }
  const width = Math.min(totalWidth, workArea.width);
  const clampedX = Math.max(workArea.x, Math.min(x, maxRight - width));
  return { x: clampedX, y, width, height, side: 'right' };
}

function computeCollapsedBounds({ x, y, collapsedWidth, height, panelWidth, side, workArea }) {
  let nextX = side === 'left' ? x + panelWidth : x;
  if (workArea) {
    nextX = Math.max(workArea.x, Math.min(nextX, workArea.x + workArea.width - collapsedWidth));
  }
  return { x: nextX, y, width: collapsedWidth, height };
}

function collapsedOrigin({ x, y, panelWidth, panelOpen, side }) {
  if (!panelOpen || side !== 'left') return { x, y };
  return { x: x + panelWidth, y };
}

module.exports = { computeExpandedBounds, computeCollapsedBounds, collapsedOrigin };
