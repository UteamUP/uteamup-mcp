/**
 * Phase 6 3D environment MCP tools: scenes with layers, wells and live signal bindings, and 4D snapshots of the
 * wells that can be listed, compared and generated from live EdgeBridge/IoT values and depth logs.
 *
 * Backend tool names:
 *   - uteamup_environment3d_scene_list / _scene_get
 *   - uteamup_environment3d_snapshot_list / _snapshot_compare / _snapshot_generate
 *
 * Generic-proxy pattern (nock-mocked backend; no real network calls).
 */

'use strict';

const { callMcpTool, successReply, errorReply } = require('./helpers/mcp-test-helpers');
const nock = require('nock');
const {
  describeJsonRpcCompliance,
  describe401Unauthorized,
  describe503ServiceUnavailable,
} = require('./helpers/mcp-error-tests');

describe('3D environment Phase 6 MCP tools', () => {
  const BASE_URL = 'https://api.test.com';
  const ACCESS_TOKEN = 'test_access_token_environment3d_phase6';
  const SCENE_LIST = 'uteamup_environment3d_scene_list';
  const SCENE_GET = 'uteamup_environment3d_scene_get';
  const SNAPSHOT_LIST = 'uteamup_environment3d_snapshot_list';
  const SNAPSHOT_COMPARE = 'uteamup_environment3d_snapshot_compare';
  const SNAPSHOT_GENERATE = 'uteamup_environment3d_snapshot_generate';

  const sceneGuid = '66666666-0000-4000-8000-000000000001';
  const layerGuid = '66666666-0000-4000-8000-000000000002';
  const wellGuid = '66666666-0000-4000-8000-000000000003';
  const bindingGuid = '66666666-0000-4000-8000-000000000004';
  const anchorGuid = '66666666-0000-4000-8000-000000000005';
  const twinGuid = '66666666-0000-4000-8000-000000000006';
  const snapshotA = '66666666-0000-4000-8000-000000000007';
  const snapshotB = '66666666-0000-4000-8000-000000000008';
  const codeGuid = '66666666-0000-4000-8000-000000000009';

  const summary = (snapshotGuid, label, source) => ({
    snapshotGuid, takenAt: '2026-11-01T12:00:00Z', label, source, signalCount: 0, wellCount: 1,
  });

  beforeEach(() => nock.cleanAll());
  afterEach(() => nock.cleanAll());

  // Passing the args as expectedArgs makes nock match only when the proxy forwards them verbatim.
  const call = (tool, args, reply) => callMcpTool(BASE_URL, ACCESS_TOKEN, tool, args, reply, args);
  const parse = (response) => JSON.parse(response.body.result.content[0].text);

  describe(SCENE_LIST, () => {
    it('returns scene summaries without integer ids', async () => {
      const data = parse(await call(SCENE_LIST, {}, successReply([
        { sceneGuid, name: 'Hellisheiði', templateKey: 'geothermal', layerCount: 6, wellCount: 2, snapshotCount: 3,
          latestSnapshotAt: '2026-11-01T12:00:00Z', isArchived: false, updatedAt: '2026-11-01T12:00:00Z' },
      ])));

      expect(data[0].templateKey).toBe('geothermal');
      expect(data[0]).not.toHaveProperty('id');
    });

    it('forwards includeArchived and returns archived scenes', async () => {
      const data = parse(await call(SCENE_LIST, { includeArchived: true }, successReply([
        { sceneGuid, name: 'Old field', templateKey: 'geothermal', layerCount: 0, wellCount: 0, snapshotCount: 0, isArchived: true },
      ])));

      expect(data[0].isArchived).toBe(true);
    });

    it('surfaces a tenant without the 3D Environment feature as permission denied', async () => {
      const response = await call(SCENE_LIST, {}, errorReply(-32000, 'permission_denied: The 3D Environment feature is not available to this company.'));

      expect(response.body.error.message).toContain('3D Environment');
    });

    it('surfaces a missing DigitalTwin.View as permission denied', async () => {
      const response = await call(SCENE_LIST, {}, errorReply(-32000, 'permission_denied: Permission denied: DigitalTwin.View required'));

      expect(response.body.error.message).toContain('DigitalTwin.View');
    });
  });

  describe(SCENE_GET, () => {
    it('returns layers without geometry, wells and bindings', async () => {
      const data = parse(await call(SCENE_GET, { sceneGuid }, successReply({
        sceneGuid, name: 'Hellisheiði', templateKey: 'geothermal', coordinateReference: 'EPSG:3057',
        originX: 388000, originY: 393000, originZ: 250, digitalTwinGuid: twinGuid, codeGuid, displayCode: '=HEL',
        layers: [{ layerGuid, kind: 'seismicity', name: 'Microseismicity', isVisible: true, isConfidential: true, displayOrder: 4,
          vertexCount: 1200, hasGeometry: true, geometryWithheld: true }],
        wells: [{ boreholeProfileGuid: wellGuid, name: 'HE-21', status: 'producing', hasCollar: true, collarX: 388100,
          collarY: 393050, collarZ: 260, totalDepthMd: 2215, stationCount: 42 }],
        bindings: [{ bindingGuid, boreholeProfileGuid: wellGuid, wellName: 'HE-21', metric: 'wellheadPressure', anchorGuid, digitalTwinGuid: twinGuid }],
      })));

      expect(data.layers[0]).not.toHaveProperty('geometryJson');
      expect(data.layers[0].geometryWithheld).toBe(true);
      expect(data.wells[0].stationCount).toBe(42);
      expect(data.bindings[0].metric).toBe('wellheadPressure');
    });

    it('returns no code GUIDs for a caller without Coding.Read', async () => {
      const data = parse(await call(SCENE_GET, { sceneGuid }, successReply({
        sceneGuid, name: 'Hellisheiði', templateKey: 'geothermal', layers: [], wells: [], bindings: [],
      })));

      expect(data).not.toHaveProperty('codeGuid');
      expect(data).not.toHaveProperty('displayCode');
    });

    it('surfaces another company scene as not_found', async () => {
      const response = await call(SCENE_GET, { sceneGuid }, errorReply(-32000, 'not_found: Scene not found.'));

      expect(response.body.error.message).toMatch(/^not_found:/);
    });

    it('surfaces a malformed scene GUID as a validation error', async () => {
      const response = await call(SCENE_GET, { sceneGuid: 'not-a-guid' }, errorReply(-32602, 'Invalid params: sceneGuid must be a GUID.'));

      expect(response.body.error.code).toBe(-32602);
    });
  });

  describe(SNAPSHOT_LIST, () => {
    it('returns snapshots newest first with their source', async () => {
      const data = parse(await call(SNAPSHOT_LIST, { sceneGuid }, successReply([
        { ...summary(snapshotB, 'After stimulation', 'edgeBridge'), takenAt: '2026-12-01T12:00:00Z', signalCount: 2, maxSignalAgeHours: 0.4 },
        summary(snapshotA, 'Before stimulation', 'manual'),
      ])));

      expect(data.map((snapshot) => snapshot.snapshotGuid)).toEqual([snapshotB, snapshotA]);
      expect(data[0].source).toBe('edgeBridge');
    });

    it('surfaces a missing scene as not_found', async () => {
      const response = await call(SNAPSHOT_LIST, { sceneGuid }, errorReply(-32000, 'not_found: Scene not found.'));

      expect(response.body.error.message).toMatch(/^not_found:/);
    });
  });

  describe(SNAPSHOT_COMPARE, () => {
    it('returns A, B and B minus A per well, with a null side for a missing well', async () => {
      const args = { sceneGuid, snapshotA, snapshotB };
      const data = parse(await call(SNAPSHOT_COMPARE, args, successReply({
        a: summary(snapshotA, 'Before', 'manual'),
        b: summary(snapshotB, 'After', 'generated'),
        wells: [
          { boreholeProfileGuid: wellGuid, wellName: 'HE-21',
            a: { boilingDepthMd: 900, maxTemperatureC: 298 }, b: { boilingDepthMd: 850, maxTemperatureC: 301.4 },
            delta: { boilingDepthMd: -50, maxTemperatureC: 3.4 } },
          { boreholeProfileGuid: codeGuid, wellName: 'HE-22', a: null, b: { boilingDepthMd: 700 }, delta: null },
        ],
      })));

      expect(data.wells[0].delta.boilingDepthMd).toBe(-50);
      expect(data.wells[1].a).toBeNull();
      expect(data.wells[1].delta).toBeNull();
    });

    it('surfaces a snapshot from another scene as not_found', async () => {
      const response = await call(SNAPSHOT_COMPARE, { sceneGuid, snapshotA, snapshotB }, errorReply(-32000, 'not_found: Snapshot not found.'));

      expect(response.body.error.message).toContain('Snapshot not found');
    });

    it('surfaces a missing snapshot B as a validation error', async () => {
      const response = await call(SNAPSHOT_COMPARE, { sceneGuid, snapshotA }, errorReply(-32602, 'Invalid params: snapshotB is required.'));

      expect(response.body.error.code).toBe(-32602);
      expect(response.body.error.message).toContain('snapshotB');
    });
  });

  describe(SNAPSHOT_GENERATE, () => {
    it('generates a snapshot with provenance and the edgeBridge source when a live value was used', async () => {
      const args = { sceneGuid, label: 'Flow test', eventLabel: 'After flow test', notes: 'Valve 60 %' };
      const data = parse(await call(SNAPSHOT_GENERATE, args, successReply({
        ...summary(snapshotB, 'Flow test', 'edgeBridge'), eventLabel: 'After flow test', signalCount: 1, maxSignalAgeHours: 0.2,
        wells: [{
          boreholeProfileGuid: wellGuid, wellName: 'HE-21',
          metrics: { boilingDepthMd: 850, maxTemperatureC: 301.4, maxTemperatureDepthMd: 2100, wellheadPressureBar: 18.2, steamCushionDepthMd: 320 },
          provenance: [
            { metric: 'wellheadPressureBar', source: 'live', reference: anchorGuid, ageHours: 0.2, unit: 'bar' },
            { metric: 'maxTemperatureC', source: 'log', reference: 'HE-21 T 2026-10', unit: '°C' },
          ],
          profile: [{ depth: 0, temperatureC: 210, pressureBar: 18.2, saturationTemperatureC: 208.6 }],
        }],
      })));

      expect(data.source).toBe('edgeBridge');
      expect(data.wells[0].provenance[0]).toEqual(expect.objectContaining({ source: 'live', reference: anchorGuid }));
      expect(data.wells[0].metrics.boilingDepthMd).toBe(850);
    });

    it('generates with only the scene GUID', async () => {
      const data = parse(await call(SNAPSHOT_GENERATE, { sceneGuid }, successReply({
        ...summary(snapshotB, 'Generated 2026-12-13 UTC', 'generated'), wells: [],
      })));

      expect(data.label).toBe('Generated 2026-12-13 UTC');
      expect(data.source).toBe('generated');
    });

    it('surfaces a tenant without 3D Model Generation or IoT Integration as permission denied', async () => {
      const response = await call(SNAPSHOT_GENERATE, { sceneGuid },
        errorReply(-32000, 'permission_denied: The 3D Model Generation and IoT Integration features are required.'));

      expect(response.body.error.message).toContain('3D Model Generation');
    });

    it('surfaces a missing DigitalTwin.Update as permission denied', async () => {
      const response = await call(SNAPSHOT_GENERATE, { sceneGuid }, errorReply(-32000, 'permission_denied: Permission denied: DigitalTwin.Update required'));

      expect(response.body.error.message).toContain('DigitalTwin.Update');
    });

    it('surfaces a scene without wells as a validation error', async () => {
      const response = await call(SNAPSHOT_GENERATE, { sceneGuid }, errorReply(-32602, 'Invalid params: The scene has no wells.'));

      expect(response.body.error.message).toContain('no wells');
    });

    it('surfaces an over-long label as a validation error', async () => {
      const label = 'x'.repeat(151);
      const response = await call(SNAPSHOT_GENERATE, { sceneGuid, label }, errorReply(-32602, 'Invalid params: label must be at most 150 characters.'));

      expect(response.body.error.message).toContain('150');
    });

    it('surfaces an archived scene as a conflict', async () => {
      const response = await call(SNAPSHOT_GENERATE, { sceneGuid }, errorReply(-32000, 'conflict: The scene is archived.'));

      expect(response.body.error.message).toMatch(/^conflict:/);
      expect(response.body.error.message).toContain('archived');
    });

    it('surfaces a missing scene as not_found', async () => {
      const response = await call(SNAPSHOT_GENERATE, { sceneGuid }, errorReply(-32000, 'not_found: Scene not found.'));

      expect(response.body.error.message).toMatch(/^not_found:/);
    });
  });

  const tools = [
    { name: SCENE_LIST, args: {} },
    { name: SCENE_GET, args: { sceneGuid } },
    { name: SNAPSHOT_LIST, args: { sceneGuid } },
    { name: SNAPSHOT_COMPARE, args: { sceneGuid, snapshotA, snapshotB } },
    { name: SNAPSHOT_GENERATE, args: { sceneGuid } },
  ];
  describeJsonRpcCompliance(call, tools);
  describe401Unauthorized(BASE_URL, tools);
  describe503ServiceUnavailable(BASE_URL, tools);
});
