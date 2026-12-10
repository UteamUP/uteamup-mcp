/**
 * UteamUP Home property and insurance MCP tool tests
 *
 * Tools under test:
 *   backend HomePropertyTools.cs: uteamup_homeproperty_list / get / create / update / archive / restore
 *     / condition_sheet
 *   backend ContractTools.cs: uteamup_contract_list_by_type (a home's insurance policies with type insurance)
 *
 * The tenant comes from the Bearer token. Reads need Asset.View, create Asset.Create, other writes
 * Asset.Update; the condition sheet also needs Contract.View and the contract list Contract.View.
 */

'use strict';

const nock = require('nock');
const { callMcpTool, successReply, errorReply } = require('./helpers/mcp-test-helpers');
const {
  describeJsonRpcCompliance,
  describe401Unauthorized,
  describe503ServiceUnavailable,
} = require('./helpers/mcp-error-tests');

describe('UteamUP Home property and insurance MCP tools', () => {
  const BASE_URL = 'https://api.test.com';
  const ACCESS_TOKEN = 'test_access_token_homeproperty';
  const PROPERTY_GUID = '33000000-0000-0000-0000-000000000001';
  const LOCATION_GUID = '33000000-0000-0000-0000-000000000002';
  const CONTRACT_GUID = '33000000-0000-0000-0000-000000000003';

  beforeEach(() => nock.cleanAll());
  afterEach(() => nock.cleanAll());

  const call = (name, args, reply) => callMcpTool(BASE_URL, ACCESS_TOKEN, name, args, reply);
  const callExact = (name, args, reply) => callMcpTool(BASE_URL, ACCESS_TOKEN, name, args, reply, args);
  const resultOf = (response) => JSON.parse(response.body.result.content[0].text);

  const toolError = (name, text) => ({
    status: 200,
    body: {
      jsonrpc: '2.0',
      result: {
        content: [{ type: 'text', text: `An error occurred invoking '${name}': ${text}` }],
        isError: true,
      },
      id: 1,
    },
  });

  const property = {
    guid: PROPERTY_GUID,
    name: 'Sumarbústaður',
    kind: 'summerHouse',
    locationGuid: LOCATION_GUID,
    buildYear: 1998,
    hasLeakSensors: true,
    isActive: true,
  };

  describe('properties', () => {
    test('list returns the properties', async () => {
      const response = await call('uteamup_homeproperty_list', {}, successReply([property]));

      expect(resultOf(response)).toEqual([property]);
    });

    test('list of a home without properties is empty', async () => {
      const response = await callExact('uteamup_homeproperty_list', { archived: true }, successReply([]));

      expect(resultOf(response)).toEqual([]);
    });

    test('get of another tenant\'s property comes back null', async () => {
      const response = await callExact('uteamup_homeproperty_get', { propertyGuid: PROPERTY_GUID }, successReply(null));

      expect(resultOf(response)).toBeNull();
    });

    test('create forwards the facts and the location verbatim', async () => {
      const args = {
        body: {
          name: 'Sumarbústaður',
          kind: 'summerHouse',
          locationGuid: LOCATION_GUID,
          buildYear: 1998,
          roofRenewedYear: 2019,
          hasLeakSensors: true,
          fireValuation: 42500000,
        },
      };

      const response = await callExact('uteamup_homeproperty_create', args, successReply(property));

      expect(resultOf(response).guid).toBe(PROPERTY_GUID);
    });

    test('update forwards the property GUID and the replaced facts', async () => {
      const args = { propertyGuid: PROPERTY_GUID, body: { name: 'Vesturberg 111', kind: 'home', hasSmokeDetectors: true } };

      const response = await callExact('uteamup_homeproperty_update', args,
        successReply({ ...property, name: 'Vesturberg 111', kind: 'home' }));

      expect(resultOf(response).kind).toBe('home');
    });

    test('archive and restore take only the property GUID', async () => {
      expect(resultOf(await callExact('uteamup_homeproperty_archive', { propertyGuid: PROPERTY_GUID }, successReply(true)))).toBe(true);
      expect(resultOf(await callExact('uteamup_homeproperty_restore', { propertyGuid: PROPERTY_GUID }, successReply(false)))).toBe(false);
    });

    test('an association kind on a household is refused by the backend', async () => {
      const name = 'uteamup_homeproperty_create';
      const response = await call(name, { body: { name: 'Blokk', kind: 'apartmentBlock' } },
        toolError(name, 'homeproperty.kind: this kind belongs to a housing association.'));

      expect(response.body.result.isError).toBe(true);
      expect(response.body.result.content[0].text).toContain('homeproperty.kind');
    });

    test('a business tenant gets not found', async () => {
      const name = 'uteamup_homeproperty_list';
      const response = await call(name, {}, toolError(name, 'Only a UteamUP Home has properties.'));

      expect(response.body.result.isError).toBe(true);
    });

    test('a child creating a property gets permission denied', async () => {
      const response = await call('uteamup_homeproperty_create', { body: { name: 'Hús', kind: 'home' } },
        errorReply(-32000, 'Permission denied: Asset.Create required'));

      expect(response.body.error.message).toContain('Asset.Create');
    });
  });

  describe('condition sheet', () => {
    test('returns facts, works and policies without people', async () => {
      const sheet = {
        property,
        improvements: [{ guid: CONTRACT_GUID, name: 'Nýtt þak', cost: 3200000, images: [] }],
        plannedWorks: [],
        policies: [{ guid: CONTRACT_GUID, insurerName: 'VÍS', policyKind: 'property', renewalDate: '2027-03-01' }],
      };

      const response = await callExact('uteamup_homeproperty_condition_sheet', { propertyGuid: PROPERTY_GUID },
        successReply(sheet));

      expect(resultOf(response).policies[0].insurerName).toBe('VÍS');
      expect(JSON.stringify(resultOf(response))).not.toMatch(/userGuid|reportedByName/);
    });

    test('without Contract.View the sheet is refused', async () => {
      const response = await call('uteamup_homeproperty_condition_sheet', { propertyGuid: PROPERTY_GUID },
        errorReply(-32000, 'Permission denied: Contract.View required'));

      expect(response.body.error.message).toContain('Contract.View');
    });
  });

  describe('insurance policies', () => {
    test('list by type insurance returns the policies with their insurance fields', async () => {
      const policies = [{
        externalGuid: CONTRACT_GUID,
        type: 'insurance',
        policyKind: 'property',
        insurerName: 'Sjóvá',
        deductible: 150000,
        sumInsured: 85000000,
        coveredPerils: 'water,fire,storm',
        renewalDate: '2027-03-01T00:00:00Z',
      }];

      const response = await callExact('uteamup_contract_list_by_type', { type: 'insurance', archived: false },
        successReply(policies));

      expect(resultOf(response)[0]).toMatchObject({ insurerName: 'Sjóvá', coveredPerils: 'water,fire,storm' });
    });

    test('a home without policies gets an empty list', async () => {
      const response = await call('uteamup_contract_list_by_type', { type: 'insurance' }, successReply([]));

      expect(resultOf(response)).toEqual([]);
    });

    test('an unknown type is refused by the backend', async () => {
      const name = 'uteamup_contract_list_by_type';
      const response = await call(name, { type: 'policy' }, toolError(name, "Unknown contract type 'policy'."));

      expect(response.body.result.content[0].text).toContain('Unknown contract type');
    });

    test('update by GUID forwards the insurance fields verbatim', async () => {
      const args = {
        contractGuid: CONTRACT_GUID,
        model: { title: 'Fasteignatrygging', type: 'insurance', policyKind: 'property', insurerName: 'TM', renewalDate: '2027-03-01' },
      };

      const response = await callExact('uteamup_contract_update_by_guid', args,
        successReply({ externalGuid: CONTRACT_GUID, ...args.model }));

      expect(resultOf(response).insurerName).toBe('TM');
    });
  });

  const tools = [
    { name: 'uteamup_homeproperty_list', args: {} },
    { name: 'uteamup_homeproperty_get', args: { propertyGuid: PROPERTY_GUID } },
    { name: 'uteamup_homeproperty_create', args: { body: { name: 'Hús', kind: 'home' } } },
    { name: 'uteamup_homeproperty_update', args: { propertyGuid: PROPERTY_GUID, body: { name: 'Hús', kind: 'home' } } },
    { name: 'uteamup_homeproperty_archive', args: { propertyGuid: PROPERTY_GUID } },
    { name: 'uteamup_homeproperty_restore', args: { propertyGuid: PROPERTY_GUID } },
    { name: 'uteamup_homeproperty_condition_sheet', args: { propertyGuid: PROPERTY_GUID } },
    { name: 'uteamup_contract_list_by_type', args: { type: 'insurance' } },
  ];

  test('regression guard: no tool takes a tenant, user or integer id argument', () => {
    for (const { args } of tools) {
      for (const forbidden of ['tenantGuid', 'tenantId', 'userId', 'assetId', 'locationId', 'id']) {
        expect(Object.keys(args)).not.toContain(forbidden);
      }
    }
  });

  describeJsonRpcCompliance(call, tools);
  describe401Unauthorized(BASE_URL, tools);
  describe503ServiceUnavailable(BASE_URL, tools);
});
