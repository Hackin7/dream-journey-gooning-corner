const { test } = require('node:test');
const assert = require('node:assert/strict');
const { computeExpandedBounds, computeCollapsedBounds, collapsedOrigin } = require('../window-layout.js');

const workArea = { x: 0, y: 0, width: 1920, height: 1040 };

test('expands to the left when anchored bottom-right and collapses back to exact origin', () => {
  const start = { x: 1548, y: 560 };
  const expanded = computeExpandedBounds({
    ...start, collapsedWidth: 360, height: 480, panelWidth: 340, workArea,
  });
  assert.deepEqual(expanded, { x: 1208, y: 560, width: 700, height: 480, side: 'left' });

  const collapsed = computeCollapsedBounds({
    x: expanded.x, y: expanded.y, collapsedWidth: 360, height: 480, panelWidth: 340, side: expanded.side,
  });
  assert.deepEqual(collapsed, { x: 1548, y: 560, width: 360, height: 480 });
});

test('expands to the right when near the left edge of the display', () => {
  const start = { x: 40, y: 560 };
  const expanded = computeExpandedBounds({
    ...start, collapsedWidth: 360, height: 480, panelWidth: 340, workArea,
  });
  assert.deepEqual(expanded, { x: 40, y: 560, width: 700, height: 480, side: 'right' });

  const collapsed = computeCollapsedBounds({
    x: expanded.x, y: expanded.y, collapsedWidth: 360, height: 480, panelWidth: 340, side: expanded.side,
  });
  assert.deepEqual(collapsed, { x: 40, y: 560, width: 360, height: 480 });
});

test('collapsedOrigin adjusts saved position when dragging while expanded left', () => {
  assert.deepEqual(collapsedOrigin({ x: 1000, y: 500, panelWidth: 340, panelOpen: true, side: 'left' }), { x: 1340, y: 500 });
  assert.deepEqual(collapsedOrigin({ x: 40, y: 500, panelWidth: 340, panelOpen: true, side: 'right' }), { x: 40, y: 500 });
  assert.deepEqual(collapsedOrigin({ x: 1340, y: 500, panelWidth: 340, panelOpen: false, side: 'left' }), { x: 1340, y: 500 });
});
