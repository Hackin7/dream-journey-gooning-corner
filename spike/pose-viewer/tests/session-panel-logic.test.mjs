import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  formatRelativeTime,
  isClickGesture,
  mergeMessage,
  pickCompactTasks,
  statusMeta,
} from '../session-panel-logic.js';

test('isClickGesture distinguishes clicks from drags using screen coordinates', () => {
  assert.equal(isClickGesture({ screenX: 100, screenY: 200 }, { screenX: 103, screenY: 204 }), true);
  assert.equal(isClickGesture({ screenX: 100, screenY: 200 }, { screenX: 112, screenY: 200 }), false);
});

test('pickCompactTasks prefers running and permission tasks and caps at 3', () => {
  const sessions = [
    { id: 'idle-1', status: 'idle', updatedAt: '2026-12-20T05:00:00Z' },
    { id: 'run-1', status: 'running', updatedAt: '2026-12-20T04:00:00Z' },
    { id: 'perm-1', status: 'running', attentionReason: 'permission', pendingPermissions: 1, updatedAt: '2026-12-20T03:00:00Z' },
    { id: 'run-2', status: 'running', updatedAt: '2026-12-20T02:00:00Z' },
    { id: 'idle-2', status: 'idle', updatedAt: '2026-12-20T01:00:00Z' },
  ];
  const picked = pickCompactTasks(sessions, 3);
  assert.deepEqual(picked.items.map((s) => s.id), ['run-1', 'perm-1', 'run-2']);
  assert.equal(picked.runningCount, 3);
  assert.equal(picked.total, 5);
  assert.equal(picked.remaining, 2);
});

test('mergeMessage updates existing id in place and reconciles optimistic user message', () => {
  let list = [{ id: 'opt-1', role: 'user', text: 'hello', optimistic: true }];
  list = mergeMessage(list, { id: 'srv-1', role: 'user', text: 'hello' });
  assert.equal(list.length, 1);
  assert.equal(list[0].id, 'srv-1');
  assert.equal(list[0].optimistic, false);

  list = mergeMessage(list, { id: 'tool-1', role: 'tool', text: 'bash (running)' });
  list = mergeMessage(list, { id: 'tool-1', role: 'tool', text: 'bash (completed)' });
  assert.equal(list.length, 2);
  assert.equal(list[1].text, 'bash (completed)');

  list = mergeMessage(list, { id: 'asst-1', role: 'assistant', text: 'Hello ', seq: 10 });
  list = mergeMessage(list, { id: 'asst-1', role: 'assistant', text: 'world!', seq: 11 });
  list = mergeMessage(list, { id: 'asst-1', role: 'assistant', text: 'world!', seq: 11 });
  assert.equal(list.length, 3);
  assert.equal(list[2].text, 'Hello world!');

  list = mergeMessage(list, { id: 'asst-1', role: 'assistant', text: 'Hello world! Done.', seq: 12 });
  assert.equal(list[2].text, 'Hello world! Done.');
});

test('statusMeta and formatRelativeTime produce concise labels', () => {
  assert.equal(statusMeta({ status: 'running', pendingPermissions: 1 }).tone, 'permission');
  assert.equal(statusMeta({ status: 'running' }).tone, 'running');
  assert.equal(statusMeta({ status: 'error' }).tone, 'error');
  const now = Date.parse('2026-12-20T12:00:00Z');
  assert.equal(formatRelativeTime('2026-12-20T11:59:40Z', now), 'now');
  assert.equal(formatRelativeTime('2026-12-20T11:55:00Z', now), '5m');
  assert.equal(formatRelativeTime('2026-12-20T09:00:00Z', now), '3h');
});
