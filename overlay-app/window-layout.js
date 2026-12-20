// Pure window-bounds math for expanding/collapsing the session & chat panel beside the character
// without shifting the character's position on screen.

function computeExpandedBounds({ x, y, collapsedWidth, height, panelWidth, workArea }) {
  const canExpandLeft = !workArea || (x - panelWidth >= workArea.x);
  if (canExpandLeft) {
    return { x: x - panelWidth, y, width: collapsedWidth + panelWidth, height, side: 'left' };
  }
  return { x, y, width: collapsedWidth + panelWidth, height, side: 'right' };
}

function computeCollapsedBounds({ x, y, collapsedWidth, height, panelWidth, side }) {
  const nextX = side === 'left' ? x + panelWidth : x;
  return { x: nextX, y, width: collapsedWidth, height };
}

function collapsedOrigin({ x, y, panelWidth, panelOpen, side }) {
  if (!panelOpen || side !== 'left') return { x, y };
  return { x: x + panelWidth, y };
}

module.exports = { computeExpandedBounds, computeCollapsedBounds, collapsedOrigin };
