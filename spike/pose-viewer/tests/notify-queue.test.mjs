import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createNotifyQueue, pickLine, bubbleLines } from '../notify-queue.js';

const n = (kind, agentId = 'a1', title = 'Fix login') => ({ kind, agentId, title, project: 'proj', at: 'x' });

test('single notifications map to line kind and face', () => {
  for (const [kind, face] of [['finished', 'Smile'], ['permission', 'Flustered'], ['failed', 'Sad']]) {
    const q = createNotifyQueue();
    q.push(n(kind));
    const r = q.next();
    assert.equal(r.lineKind, kind);
    assert.equal(r.face, face);
    assert.equal(r.items.length, 1);
  }
});

test('a burst becomes one several reaction', () => {
  const q = createNotifyQueue();
  for (let i = 0; i < 8; i++) q.push(n('finished', 'a' + i, 'Task ' + i));
  const r = q.next();
  assert.deepEqual([r.lineKind, r.face, r.items.length], ['several', 'Smile', 8]);
  assert.equal(q.next(), null);
  assert.equal(q.size(), 0);
});

test('a burst of unfinished items does not announce several finished', () => {
  const q = createNotifyQueue();
  q.push(n('failed', 'a1', 'Build'));
  q.push(n('permission', 'a2', 'Deploy'));
  const r = q.next();
  assert.deepEqual([r.lineKind, r.face, r.items.length], ['permission', 'Flustered', 2]);
  q.push(n('failed', 'a3', 'Test 1'));
  q.push(n('failed', 'a4', 'Test 2'));
  const r2 = q.next();
  assert.deepEqual([r2.lineKind, r2.face, r2.items.length], ['failed', 'Sad', 2]);
});

test('bubble lists at most five plus a remainder', () => {
  const items = Array.from({ length: 8 }, (_, i) => n('finished', 'a' + i, 'Task ' + i));
  const lines = bubbleLines(items);
  assert.equal(lines.length, 6);
  assert.equal(lines[0], 'Task 0 — proj · Finished');
  assert.equal(lines[5], '+3 more');
  assert.equal(bubbleLines([n('permission')])[0], 'Fix login — proj · Needs your OK');
  assert.equal(bubbleLines([n('failed')])[0], 'Fix login — proj · Failed');
});

test('resolved drops the queued permission for that agent only', () => {
  const q = createNotifyQueue();
  q.push(n('permission', 'a1'));
  q.push(n('resolved', 'a1'));
  assert.equal(q.next(), null);
  q.push(n('permission', 'a2'));
  q.push(n('resolved', 'a1'));
  assert.equal(q.next().items[0].agentId, 'a2');
});

test('pickLine chooses among available lines of the kind', () => {
  assert.equal(pickLine('finished', []), null);
  assert.equal(pickLine('finished', ['finished-1', 'finished-2', 'failed-1'], () => 0.99), 'finished-2');
  assert.equal(pickLine('finished', ['finished-1', 'finished-2'], () => 0), 'finished-1');
});
