'use strict';

const { spawnSync } = require('node:child_process');
const { successReply } = require('./helpers/mcp-test-helpers');

const price = 'uteamup_automation_workflow_price';
const generate = 'uteamup_automation_workflow_generate';
const apply = 'uteamup_automation_workflow_apply';
const get = 'uteamup_automation_workflow_get';
const validate = 'uteamup_automation_workflow_validate';
const save = 'uteamup_automation_workflow_save';
const publish = 'uteamup_automation_workflow_publish';
const run = 'uteamup_automation_workflow_run';
const listRuns = 'uteamup_automation_runs_list';
const getRun = 'uteamup_automation_run_get';
const rerun = 'uteamup_automation_run_rerun';
const diagnose = 'uteamup_automation_workflow_diagnose';
const approveRepair = 'uteamup_automation_workflow_approve_repair';
const rollbackRepair = 'uteamup_automation_workflow_rollback_repair';

const automationGuid = 'aaaaaaab-1234-4000-8000-000000000001';
const generationGuid = 'bbbbbbbc-1234-4000-8000-000000000002';
const resourceGuid = 'cccccccd-1234-4000-8000-000000000003';
const runGuid = 'ddddddde-1234-4000-8000-000000000004';
const stepGuid = 'eeeeeeef-1234-4000-8000-000000000005';
const updatedAt = '2026-12-01T13:00:00.1234567Z';
const reviewedAt = '2026-12-01T13:05:00.7654321Z';
const validation = { isValid: true, errors: [], warnings: [] };

function call(name, args, data) {
  return { params: { name, arguments: args }, result: successReply(data).body.result };
}

function rejected(name, args, status, message) {
  return { params: { name, arguments: args }, status, error: { code: -32000, message } };
}

// Run the actual proxy. The preload checks each full request including the bearer
// header and rejects extra calls, including automatic publication or a second run.
function throughProxy(steps) {
  const fixtures = steps.map(({ method = 'tools/call', params, result, error, status }, i) => ({
    request: { jsonrpc: '2.0', id: i + 1, method, params },
    response: { jsonrpc: '2.0', id: i + 1, ...(error ? { error } : { result }) },
    status
  }));
  const child = spawnSync(process.execPath, [
    '--require', require.resolve('./helpers/stdio-backend'), require.resolve('../index.js')
  ], {
    env: {
      UTEAMUP_API_BASE_URL: 'https://api.uteamup.com',
      UTEAMUP_API_KEY: 'a'.repeat(32), UTEAMUP_SECRET: 'b'.repeat(64),
      UTEAMUP_AUTO_BUG_ENABLED: 'false', UTEAMUP_MAX_IN_FLIGHT_REQUESTS: '1',
      UTEAMUP_LOG_LEVEL: 'ERROR', MCP_FIXTURES: JSON.stringify(fixtures)
    },
    input: fixtures.map(({ request }) => JSON.stringify(request) + '\n').join(''),
    encoding: 'utf8', timeout: 10000
  });
  expect(child.error).toBeUndefined();
  expect(child.status).toBe(0);
  expect(child.stderr).not.toMatch(/Unexpected HTTP request|Pending mocks/);
  expect(child.stdout.trim().split('\n').map(line => JSON.parse(line)))
    .toEqual(fixtures.map(({ response }) => response));
}

const read = { actionType: 'itResourceRead', config: { resourceGuid }, timeoutSeconds: 300 };
const definition = {
  nodes: [
    { id: 'start', type: 'trigger', data: { kind: 'manual' } },
    { id: 'inventory', type: 'action', data: read },
    { id: 'done', type: 'end', data: {} },
    { id: 'unavailable', type: 'end', data: {} }
  ],
  edges: [
    { id: 'a', source: 'start', target: 'inventory' },
    { id: 'b', source: 'inventory', target: 'done' },
    { id: 'c', source: 'inventory', target: 'unavailable', sourceHandle: 'failed' }
  ]
};
const workflowDefinitionJson = JSON.stringify(definition);
const execution = {
  success: true, message: 'Run succeeded',
  resultData: { runGuid, status: 'succeeded', stepCount: 3, failedStepCount: 0 }
};

describe('IT workflows over stdio', () => {
  test('preserves discovery pages, GUID parameters and the dry-run default', () => {
    const guid = { type: 'string', format: 'uuid' };
    const decision = { automationGuid: guid, recoveryGuid: guid, expectedUpdatedAt: { type: 'string', format: 'date-time' } };
    const tool = (name, properties, required) => ({ name, inputSchema: { type: 'object', properties, required } });
    throughProxy([
      { method: 'tools/list', params: {}, result: { tools: [
        tool(price, {}, []),
        tool(apply, { generationGuid: guid }, ['generationGuid'])
      ], nextCursor: 'next-page' } },
      { method: 'tools/list', params: { cursor: 'next-page' }, result: { tools: [
        tool(run, { automationGuid: guid, dryRun: { type: 'boolean', default: true } }, ['automationGuid']),
        tool(rerun, { runGuid: guid, stepGuid: guid }, ['runGuid', 'stepGuid']),
        tool(diagnose, { automationGuid: guid }, ['automationGuid']),
        tool(approveRepair, decision, Object.keys(decision)),
        tool(rollbackRepair, decision, Object.keys(decision))
      ] } }
    ]);
  });

  test('preserves the integer price and preview without applying it', () => {
    throughProxy([
      call(price, {}, 3),
      call(generate, { prompt: 'Check the selected server heartbeat.' }, {
        generationGuid, status: 'ready', definition, creditsCharged: 3, validation
      })
    ]);
  });

  test('forwards apply, draft editing and simulation without issuing a publish call', () => {
    const edited = JSON.stringify({
      ...definition,
      nodes: definition.nodes.map(node => node.id === 'inventory'
        ? { ...node, data: { ...read, timeoutSeconds: 1 } } : node)
    });
    throughProxy([
      call(apply, { generationGuid }, { automationGuid, name: 'Server heartbeat', validation }),
      call(get, { automationGuid }, { workflowDefinitionJson, updatedAt }),
      call(validate, { automationGuid, workflowDefinitionJson: edited }, validation),
      call(save, { automationGuid, workflowDefinitionJson: edited, expectedUpdatedAt: updatedAt },
        { workflowDefinitionJson: edited, updatedAt: reviewedAt }),
      call(run, { automationGuid, dryRun: true }, execution)
    ]);
  });

  test('keeps parallel siblings separate from loop variables and failure handling', () => {
    const graph = {
      nodes: [
        definition.nodes[0],
        { id: 'one', type: 'action', data: { ...read, parallel: true } },
        { id: 'two', type: 'action', data: { ...read, parallel: true, continueOnError: true } },
        { id: 'notify', type: 'action', data: {
          actionType: 'email', forEach: ['ops', 'support'],
          config: { subject: '{{Item}} {{Index}}', body: '{{Step_one_lastSeenAtUtc}} {{Step_one_hasHeartbeat}}' }
        } },
        { id: 'end', type: 'end', data: {} }
      ],
      edges: [
        { id: 'a', source: 'start', target: 'one' }, { id: 'b', source: 'start', target: 'two' },
        { id: 'c', source: 'one', target: 'notify' }, { id: 'd', source: 'two', target: 'end' },
        { id: 'e', source: 'notify', target: 'end' }
      ]
    };
    throughProxy([call(validate, { automationGuid, workflowDefinitionJson: JSON.stringify(graph) }, {
      isValid: false, errors: [{ nodeId: 'notify', code: 'missingConfig', message: 'Recipient required.' }], warnings: []
    })]);
  });

  test('publishes only the version explicitly requested and keeps live execution separate', () => {
    throughProxy([call(publish, { automationGuid, expectedUpdatedAt: reviewedAt, note: 'Shorter timeout' },
      { version: 2, published: true, unchanged: false, validation })]);
    throughProxy([call(run, { automationGuid, dryRun: false }, execution)]);
  });

  test.each([
    [save, { automationGuid, workflowDefinitionJson, expectedUpdatedAt: updatedAt }],
    [publish, { automationGuid, expectedUpdatedAt: updatedAt }]
  ])('%s surfaces a stale revision without retrying with a newer timestamp', (name, args) => {
    throughProxy([rejected(name, args, 409, 'Draft changed. Review the latest version.')]);
  });

  test('preserves a failed live run, step GUIDs and absent heartbeat, then forwards only the requested retry', () => {
    const failed = { guid: runGuid, automationGuid, status: 'failed', isDryRun: false };
    const outputJson = JSON.stringify({
      resourceGuid, resourceType: 'server', lastSeenAtUtc: updatedAt, lastHeartbeatAtUtc: null, hasHeartbeat: false
    });
    throughProxy([
      call(listRuns, { automationGuid, status: 'failed' }, { items: [failed], totalItems: 1 }),
      call(getRun, { runGuid }, { ...failed, steps: [
        { guid: 'ffffffff-1234-4000-8000-000000000006', nodeId: 'inventory', nodeType: 'action', status: 'succeeded', outputJson },
        { guid: stepGuid, nodeId: 'notify', nodeType: 'action', status: 'failed' }
      ] }),
      call(rerun, { runGuid, stepGuid }, execution)
    ]);
  });

  test('keeps zero credits, empty history and unavailable or unsafe operations distinct', () => {
    throughProxy([
      call(price, {}, 0),
      call(listRuns, { automationGuid }, { items: [], totalItems: 0 }),
      call(apply, { generationGuid }, null),
      call(run, { automationGuid }, null),
      call(rerun, { runGuid, stepGuid }, null)
    ]);
  });

  test('propagates credit, feature and authority refusals without fallback', () => {
    throughProxy([
      rejected(price, {}, 403, 'AI.Use required.'),
      rejected(generate, { prompt: 'Check heartbeat.' }, 402, 'AI credit quota exhausted'),
      rejected(apply, { generationGuid }, 403, 'Workflow Builder is unavailable.'),
      { params: { name: publish, arguments: { automationGuid, expectedUpdatedAt: reviewedAt } },
        result: { isError: true, content: [{ type: 'text', text: 'Protected action unavailable.' }] } },
      rejected(run, { automationGuid, dryRun: false }, 403, 'Automation.Update required.'),
      rejected(rerun, { runGuid, stepGuid }, 403, 'Automation.Update required.')
    ]);
  });

  test('does not repeat a step after an ambiguous transport failure', () => {
    throughProxy([rejected(rerun, { runGuid, stepGuid }, 503, 'Unavailable')]);
  });
});

describe('IT workflow recovery over stdio', () => {
  const recoveryGuid = 'bbbbbbbc-1234-4000-8000-000000000007';
  const monitoring = {
    automationGuid, publishedVersion: 4, consecutiveFailures: 0, paused: false,
    credits: 0, comparisonExecuted: false, fixVerified: false,
    recoveryGuid: null, status: 'monitoring', reason: 'monitoring', runGuid: null,
    nodeId: null, errorCode: null, fromResourceGuid: null, toResourceGuid: null,
    comparedRuns: 0, matchingFailures: 0, previousVersion: null,
    expectedUpdatedAt: updatedAt, canApprove: false, canRollback: false
  };
  const proposed = {
    ...monitoring, consecutiveFailures: 3, paused: true, recoveryGuid,
    status: 'proposed', reason: 'resourceMoved', runGuid, nodeId: 'inventory',
    errorCode: 'inventoryUnavailable', fromResourceGuid: resourceGuid,
    toResourceGuid: 'cccccccd-1234-4000-8000-000000000006',
    comparedRuns: 8, matchingFailures: 2, previousVersion: 4, canApprove: true
  };
  const active = {
    ...proposed, status: 'active', publishedVersion: 5, paused: false, consecutiveFailures: 0,
    expectedUpdatedAt: reviewedAt, canApprove: false, canRollback: true
  };
  const approval = { automationGuid, recoveryGuid, expectedUpdatedAt: proposed.expectedUpdatedAt };
  const rollback = { automationGuid, recoveryGuid, expectedUpdatedAt: active.expectedUpdatedAt };

  test('passes through history and both targets for one step without executing or approving', () => {
    throughProxy([call(diagnose, { automationGuid }, proposed)]);
  });

  test('keeps missing, monitoring, manual and read-only diagnoses distinct', () => {
    throughProxy([
      call(diagnose, { automationGuid }, null),
      call(diagnose, { automationGuid }, monitoring),
      call(diagnose, { automationGuid }, {
        ...proposed, status: 'manual', reason: 'checkInventory', toResourceGuid: null, canApprove: false
      }),
      call(diagnose, { automationGuid }, { ...proposed, canApprove: false })
    ]);
  });

  // These success fixtures represent a human-authorized backend response.
  // Only the backend can grant that authority. The proxy must add no identity or extra calls.
  test('forwards one explicit approval and returns the refreshed active revision', () => {
    throughProxy([call(approveRepair, approval, active)]);
  });

  test('uses the active revision for rollback and leaves the restored version paused', () => {
    throughProxy([call(rollbackRepair, rollback, {
      ...active, status: 'rolledBack', reason: 'manualRollback', publishedVersion: 4,
      paused: true, canRollback: false, expectedUpdatedAt: '2026-12-01T13:10:00.000123Z'
    })]);
  });

  test('preserves manual review when the previous version cannot be restored', () => {
    throughProxy([call(rollbackRepair, rollback, {
      ...active, status: 'manual', reason: 'priorVersionUnavailable', paused: true,
      canRollback: false, expectedUpdatedAt: '2026-12-01T13:10:00.000123Z'
    })]);
  });

  test('surfaces denied diagnosis without fetching run details', () => {
    throughProxy([rejected(diagnose, { automationGuid }, 403, 'ITManagement.View required.')]);
  });

  test.each([[approveRepair, approval], [rollbackRepair, rollback]])(
    '%s preserves null, stale, denied and uncertain outcomes without retry or fallback',
    (name, args) => {
      throughProxy([
        call(name, args, null),
        rejected(name, args, 409, 'Workflow or inventory changed. Review the recovery again.'),
        rejected(name, args, 403, 'Automation.Publish required.'),
        { params: { name, arguments: args }, result: {
          isError: true, content: [{ type: 'text', text: 'Review this repair in your personal session.' }]
        } },
        rejected(name, args, 503, 'Unavailable')
      ]);
    }
  );
});
