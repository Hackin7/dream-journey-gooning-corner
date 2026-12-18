const { test } = require('node:test');
const assert = require('node:assert/strict');
const { agentLink } = require('../paseo-link.js');

test('builds the Paseo internal link for an agent', () => {
  assert.equal(agentLink('srv_c4McqOn8lBrC', '139ce286-d28f-4242-a97e-c53668512f9b'),
    'paseo://h/srv_c4McqOn8lBrC/agent/139ce286-d28f-4242-a97e-c53668512f9b');
});

test('rejects ids that could smuggle extra arguments or paths', () => {
  assert.equal(agentLink('srv_x', '--inspect'), null);
  assert.equal(agentLink('srv_x', 'a/../b'), null);
  assert.equal(agentLink('srv_x', 'a b'), null);
  assert.equal(agentLink('', 'a1'), null);
  assert.equal(agentLink('srv x', 'a1'), null);
});
