// Builds Paseo's internal deep link (paseo://h/<serverId>/agent/<agentId>), which a second launch of
// Paseo.exe forwards to the running app to open or focus that agent.
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/;

function agentLink(serverId, agentId) {
  if (!ID.test(serverId) || !ID.test(agentId)) return null;
  return `paseo://h/${serverId}/agent/${agentId}`;
}

module.exports = { agentLink };
