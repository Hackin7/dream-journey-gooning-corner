const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  filterVisibleSessions,
  normalizeTimelineEntries,
  readPaseoConfig,
  createPaseoSessionBridge,
} = require('../paseo-sessions.js');

test('filterVisibleSessions skips subagents, background helpers, archived/closed, and sorts by priority', () => {
  const raw = [
    { agent: { id: 'idle-old', title: 'Old', cwd: '/repo/a', status: 'idle', updatedAt: '2026-12-20T01:00:00Z', parentAgentId: null } },
    { agent: { id: 'sub-1', title: 'Sub', cwd: '/repo/a', status: 'running', updatedAt: '2026-12-20T05:00:00Z', parentAgentId: 'run-1' } },
    { agent: { id: 'bg-1', title: 'Bg', cwd: '/repo/a', status: 'running', updatedAt: '2026-12-20T05:00:00Z', parentAgentId: null, background: true } },
    { agent: { id: 'closed-1', title: 'Closed', cwd: '/repo/a', status: 'closed', updatedAt: '2026-12-20T05:00:00Z', parentAgentId: null } },
    { agent: { id: 'run-1', title: 'Build UI', cwd: 'D:\\work\\dream-journey', status: 'running', updatedAt: '2026-12-20T03:00:00Z', parentAgentId: null } },
    { agent: { id: 'perm-1', title: 'Approve cmd', cwd: '/repo/b', status: 'running', attentionReason: 'permission', pendingPermissions: [{ id: 'p1' }], updatedAt: '2026-12-20T02:00:00Z', parentAgentId: null } },
  ];
  const visible = filterVisibleSessions(raw);
  assert.deepEqual(visible.map((s) => s.id), ['perm-1', 'run-1', 'idle-old']);
  assert.equal(visible[1].project, 'dream-journey');
  assert.equal(visible[0].pendingPermissions, 1);
});

test('normalizeTimelineEntries maps user, assistant, tool_call, error, and notification items', () => {
  const entries = [
    { seqStart: 1, seqEnd: 1, timestamp: '2026-12-20T00:00:01Z', item: { type: 'user_message', text: 'Hi', messageId: 'm1' } },
    { seqStart: 2, seqEnd: 2, timestamp: '2026-12-20T00:00:02Z', item: { type: 'reasoning', text: 'secret' } },
    { seqStart: 3, seqEnd: 3, timestamp: '2026-12-20T00:00:03Z', item: { type: 'tool_call', callId: 'c1', name: 'bash', status: 'completed' } },
    { seqStart: 4, seqEnd: 4, timestamp: '2026-12-20T00:00:04Z', item: { type: 'assistant_message', text: 'Done!', messageId: 'm2' } },
    { seqStart: 5, seqEnd: 5, timestamp: '2026-12-20T00:00:05Z', item: { type: 'error', message: 'Oops' } },
  ];
  const msgs = normalizeTimelineEntries(entries);
  assert.deepEqual(msgs.map((m) => [m.role, m.text]), [
    ['user', 'Hi'],
    ['tool', 'bash (completed)'],
    ['assistant', 'Done!'],
    ['error', 'Oops'],
  ]);
});

test('readPaseoConfig reads daemon.listen, daemon.port, and auth password and respects env overrides', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'paseo-cfg-'));
  try {
    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({
      daemon: { listen: '0.0.0.0:7878', auth: { password: 'pw-auth' } },
    }));
    assert.deepEqual(readPaseoConfig(dir, {}), { url: 'ws://127.0.0.1:7878/ws', password: 'pw-auth' });

    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ daemon: { listen: '[::1]:7979' } }));
    assert.deepEqual(readPaseoConfig(dir, {}), { url: 'ws://[::1]:7979/ws', password: undefined });

    fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ daemon: { port: 7777, password: 'secret' } }));
    assert.deepEqual(readPaseoConfig(dir, {}), { url: 'ws://127.0.0.1:7777/ws', password: 'secret' });
    assert.deepEqual(readPaseoConfig(dir, { PASEO_URL: 'ws://127.0.0.1:9999/ws', PASEO_PASSWORD: 'override' }), {
      url: 'ws://127.0.0.1:9999/ws',
      password: 'override',
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('createPaseoSessionBridge lists sessions, fetches history, streams live messages, and sends messages', async () => {
  const events = [];
  const sent = [];
  let timelineHandler = null;
  let connected = false;

  const mockClient = {
    getConnectionState: () => ({ status: connected ? 'connected' : 'idle' }),
    connect: async () => { connected = true; },
    close: async () => { connected = false; },
    agents: {
      subscribe: () => () => {},
      list: async () => ({
        entries: [
          { agent: { id: 'a1', title: 'Fix tests', cwd: '/work/app', status: 'running', updatedAt: '2026-12-20T04:00:00Z', parentAgentId: null } },
        ],
        subscription: () => {},
      }),
      ref: (id) => ({
        timeline: {
          refetch: async () => ({
            agent: { id, title: 'Fix tests', cwd: '/work/app', status: 'running', updatedAt: '2026-12-20T04:00:00Z', parentAgentId: null },
            entries: [
              { seqStart: 1, seqEnd: 1, timestamp: '2026-12-20T04:00:01Z', item: { type: 'user_message', text: 'Run tests' } },
            ],
          }),
          subscribe: (handler) => {
            timelineHandler = handler;
            const unsub = () => { timelineHandler = null; };
            unsub.ready = Promise.resolve();
            return unsub;
          },
        },
        send: async (text) => { sent.push({ id, text }); },
      }),
    },
  };

  const bridge = createPaseoSessionBridge({
    onEvent: (ev) => events.push(ev),
    createClient: () => mockClient,
  });

  const list = await bridge.listSessions();
  assert.equal(list.ok, true);
  assert.equal(list.sessions.length, 1);
  assert.equal(list.sessions[0].id, 'a1');

  const history = await bridge.getMessages('a1');
  assert.equal(history.ok, true);
  assert.equal(history.messages[0].text, 'Run tests');

  await bridge.subscribeMessages('a1');
  timelineHandler({
    agentId: 'a1',
    seq: 2,
    timestamp: '2026-12-20T04:00:05Z',
    event: { type: 'timeline', item: { type: 'assistant_message', text: 'All 12 passed.' } },
  });
  assert.equal(events.length, 1);
  assert.equal(events[0].type, 'message');
  assert.equal(events[0].message.text, 'All 12 passed.');

  const sendRes = await bridge.sendMessage('a1', '  Nice work!  ');
  assert.equal(sendRes.ok, true);
  assert.deepEqual(sent, [{ id: 'a1', text: 'Nice work!' }]);

  await bridge.dispose();
});

test('createPaseoSessionBridge returns offline result when Paseo daemon is unreachable', async () => {
  const bridge = createPaseoSessionBridge({
    createClient: () => ({
      getConnectionState: () => ({ status: 'disconnected' }),
      connect: async () => { throw new Error('ECONNREFUSED'); },
      close: async () => {},
    }),
  });
  const res = await bridge.listSessions();
  assert.equal(res.ok, false);
  assert.equal(res.connected, false);
  assert.deepEqual(res.sessions, []);
});
