'use strict';

// Preloaded only by the child process. Match full requests, including omitted fields.
const nock = require('nock');
const { isDeepStrictEqual } = require('node:util');
nock.disableNetConnect();
const api = nock('https://api.uteamup.com');
api.get('/oauth/authorize').query(true).reply(uri => {
  const redirect = new URL(new URL(uri, 'https://api.uteamup.com').searchParams.get('redirect_uri'));
  redirect.searchParams.set('code', 'fixture');
  return [302, '', { location: redirect.href }];
});
api.post('/oauth/token').reply(200, {
  access_token: 'fixture-token', token_type: 'Bearer', expires_in: 3600,
});
api.post('/mcp', body => body.params?.name === 'uteamup_tenant_api_directory_get')
  .reply(200, {
    jsonrpc: '2.0', id: 'directory',
    result: { content: [{ type: 'text', text: JSON.stringify({
      tenantGuid: '99999999-9999-4999-8999-999999999999', isDedicatedApiEnabled: false,
    }) }] },
  });
for (const { request, reply } of JSON.parse(process.env.EXCHANGES)) {
  api.post('/mcp', body => isDeepStrictEqual(body, request))
    .matchHeader('authorization', 'Bearer fixture-token')
    .reply(200, reply);
}
process.on('exit', () => {
  process.stderr.write(api.isDone() ? 'All exchanges matched' : api.pendingMocks().join(', '));
});
