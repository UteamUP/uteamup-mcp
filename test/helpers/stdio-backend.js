'use strict';

// Preload in the proxy child only. No request, including OAuth or discovery,
// may leave the process. Each fixture matches one complete JSON-RPC envelope.
const { isDeepStrictEqual } = require('node:util');
const nock = require('nock');
const { successReply } = require('./mcp-test-helpers');

nock.disableNetConnect();
const origin = process.env.UTEAMUP_API_BASE_URL;
nock(origin).get('/oauth/authorize').query(true).reply(302, '', {
  location: 'http://localhost:3000/callback?code=fixture-code'
});
nock(origin).post('/oauth/token').reply(200, {
  access_token: 'fixture-token', token_type: 'Bearer', expires_in: 3600
});
const mcp = nock(origin).matchHeader('authorization', 'Bearer fixture-token');
mcp.post('/mcp', body => body.params?.name === 'uteamup_tenant_api_directory_get')
  .reply(200, successReply({
    tenantGuid: 'bbbbbbbb-0000-4000-8000-000000000001', isDedicatedApiEnabled: false
  }, 'directory').body);

for (const { request, response, status = 200 } of JSON.parse(process.env.MCP_FIXTURES)) {
  mcp.post('/mcp', body => isDeepStrictEqual(body, request)).reply(status, response);
}
nock.emitter.on('no match', () => process.stderr.write('Unexpected HTTP request\n'));
process.on('exit', () => {
  if (!nock.isDone()) process.stderr.write('Pending mocks ' + JSON.stringify(nock.pendingMocks()));
});
