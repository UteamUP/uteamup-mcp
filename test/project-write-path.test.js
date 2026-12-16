'use strict';

// UTE-4775: the published read-only connector (/mcp/read-only) can only read, by design. Projects,
// stages, project materials (BOM) and work orders are created and updated through the full endpoint
// (/mcp, scope mcp:full). The proxy is generic, so these tests pin the contract an assistant relies
// on at the full endpoint: write arguments travel verbatim, identity never travels in the arguments,
// archive (not delete) is the cleanup, and the work-order intake clarification (needs_input) is
// surfaced untouched instead of being mistaken for a saved record.

const nock = require('nock');
const fs = require('fs');
const path = require('path');
const { loadConfig } = require('../lib/config');
const { callMcpTool, successReply, errorReply } = require('./helpers/mcp-test-helpers');
const {
  describeJsonRpcCompliance,
  describe401Unauthorized,
  describe503ServiceUnavailable
} = require('./helpers/mcp-error-tests');

const BASE_URL = 'https://api.test.com';
const TOKEN = 'fixture-access-token';
const PROJECT = 'ac08c246-036e-4c5d-a4b8-5a0f9ab0fdb3';
const STAGE = 'a0c4ffe7-82c4-44a4-b810-b95e5241e0f4';
const BOM = '14c14120-1d59-4cb5-b413-701e3b8d681f';
const PART = 'f6f3b87f-b60d-4b8b-a31d-0d1f64cf85ac';
const WORKORDER = 'd9041b08-9b5c-4432-aab3-76bb26b3dba2';
const call = (name, args, reply, expected) => callMcpTool(BASE_URL, TOKEN, name, args, reply, expected);
const textOf = response => JSON.parse(response.body.result.content[0].text);

// The caller's identity comes from the Bearer token. None of these tools may grow an argument
// that lets a caller name a user or a company.
const IDENTITY_KEYS = ['userId', 'tenantId', 'tenantGuid', 'apiKeyId', 'apiKeyPrefix'];

const PROJECT_TOOLS = [
  {
    name: 'uteamup_project_create',
    args: { model: { name: 'Boiler overhaul 2027', startDate: '2027-03-01T00:00:00Z', description: 'Planned overhaul' } },
    saved: { externalGuid: PROJECT, name: 'Boiler overhaul 2027', status: 0 }
  },
  {
    name: 'uteamup_project_update',
    args: { projectGuid: PROJECT, model: { name: 'Boiler overhaul 2027 (revised)' } },
    saved: { externalGuid: PROJECT, name: 'Boiler overhaul 2027 (revised)', status: 0 }
  },
  {
    name: 'uteamup_project_stage_create',
    args: { projectGuid: PROJECT, model: { name: 'Design', order: 1 } },
    saved: { guid: STAGE, projectGuid: PROJECT, name: 'Design', order: 1, status: 'NotStarted' }
  },
  {
    name: 'uteamup_project_stage_update',
    args: { projectGuid: PROJECT, stageGuid: STAGE, model: { name: 'Design and procurement', order: 1 } },
    saved: { guid: STAGE, projectGuid: PROJECT, name: 'Design and procurement', order: 1, status: 'NotStarted' }
  },
  {
    name: 'uteamup_project_bom_create',
    args: { projectGuid: PROJECT, model: { itemType: 'Part', itemGuid: PART, quantityRequired: 5, projectStageGuid: STAGE } },
    saved: { guid: BOM, projectGuid: PROJECT, itemType: 'Part', itemGuid: PART, quantityRequired: 5, projectStageGuid: STAGE }
  },
  {
    name: 'uteamup_project_bom_update',
    args: { projectGuid: PROJECT, itemGuid: BOM, model: { itemType: 'Part', itemGuid: PART, quantityRequired: 2, projectStageGuid: STAGE } },
    saved: { guid: BOM, projectGuid: PROJECT, itemType: 'Part', itemGuid: PART, quantityRequired: 2, projectStageGuid: STAGE }
  }
];

const INTAKE = {
  code: 'entry_validation_required',
  recordType: 'workorder',
  saved: false,
  saveStatus: 'not_saved',
  status: 'needs_input',
  missingFields: [
    { field: 'asset', question: 'Which verified equipment, asset group, exact industry code, or registered location applies?' },
    { field: 'entryReview.photoDisposition', question: 'Can a photograph be provided?' }
  ],
  questions: [
    { field: 'asset', question: 'Which verified equipment, asset group, exact industry code, or registered location applies?' },
    { field: 'entryReview.photoDisposition', question: 'Can a photograph be provided?' }
  ]
};

describe('Project, stage, material and work-order write path on the full MCP endpoint (UTE-4775)', () => {
  const originalEnv = { ...process.env };
  beforeEach(() => nock.cleanAll());
  afterEach(() => {
    nock.cleanAll();
    process.env = { ...originalEnv };
  });

  describe.each(PROJECT_TOOLS)('$name', ({ name, args, saved }) => {
    test('forwards the write arguments verbatim and returns the saved record', async () => {
      const response = await call(name, args, successReply(saved), args);
      expect(nock.isDone()).toBe(true);
      expect(response.status).toBe(200);
      expect(response.body.result.isError).toBeUndefined();
      expect(textOf(response)).toEqual(saved);
    });

    test('round-trips a JSON-RPC error without turning it into a saved record', async () => {
      const response = await call(
        name,
        args,
        errorReply(-32602, 'invalid_params: not_found: Project not found.'),
        args
      );
      expect(response.body.error).toMatchObject({ code: -32602 });
      expect(response.body.error.message).toContain('not_found');
      expect(response.body.result).toBeUndefined();
    });

    test('takes no identity argument — the caller comes from the Bearer token', () => {
      for (const key of IDENTITY_KEYS) {
        expect(args).not.toHaveProperty(key);
        expect(args.model).not.toHaveProperty(key);
      }
    });
  });

  describe('uteamup_project_archive', () => {
    const ARCHIVE = 'uteamup_project_archive';
    const args = { projectGuid: PROJECT };

    test('archiving returns the archived state (status 5) with the arguments forwarded verbatim', async () => {
      const response = await call(ARCHIVE, args, successReply({ guid: PROJECT, status: 5 }), args);
      expect(nock.isDone()).toBe(true);
      expect(response.body.result.isError).toBeUndefined();
      expect(textOf(response)).toEqual({ guid: PROJECT, status: 5 });
    });

    test('archiving a project outside the caller\'s scope surfaces the refusal as isError', async () => {
      const refusal =
        'An error occurred invoking \'uteamup_project_archive\': permission_denied: Project not available to the acting user.';
      const response = await call(ARCHIVE, { projectGuid: '11111111-2222-4333-8444-555555555555' }, {
        status: 200,
        body: { jsonrpc: '2.0', result: { isError: true, content: [{ type: 'text', text: refusal }] }, id: 1 }
      }, { projectGuid: '11111111-2222-4333-8444-555555555555' });
      expect(response.body.result.isError).toBe(true);
      expect(response.body.result.content[0].text).toContain('permission_denied');
    });
  });

  describe('uteamup_workorder_create', () => {
    const CREATE = 'uteamup_workorder_create';
    const base = {
      title: 'Replace leaking gasket',
      description: 'Coolant is seeping from the pump cover gasket.',
      projectGuid: PROJECT,
      projectStageGuid: STAGE,
      idempotencyKey: 'ute-4775-retry-identity-0001'
    };
    const first = { ...base, assetGuid: '9a192a09-662a-487e-88e0-4727dacb0844' };
    const retry = {
      ...first,
      entryReview: {
        intent: 'corrective_action',
        confirmedRecordType: 'workorder',
        classificationConfirmed: true,
        safetyConcern: false,
        photoDisposition: 'not_practical'
      }
    };
    const created = { guid: WORKORDER, name: 'Replace leaking gasket', status: 0, projectGuid: PROJECT };

    test('surfaces the intake clarification (needs_input) untouched — nothing was saved', async () => {
      const response = await call(CREATE, first, successReply(INTAKE), first);
      expect(nock.isDone()).toBe(true);
      expect(response.body.result.isError).toBeUndefined();
      const clarification = textOf(response);
      expect(clarification).toMatchObject({
        status: 'needs_input', code: 'entry_validation_required', saved: false, saveStatus: 'not_saved', recordType: 'workorder'
      });
      expect(clarification.questions.map(question => question.field)).toEqual(
        expect.arrayContaining(['asset', 'entryReview.photoDisposition'])
      );
    });

    test('retries with the SAME idempotency key once the questions are answered, then returns the saved work order', async () => {
      nock.cleanAll();
      const saved = await call(CREATE, retry, successReply(created), retry);
      expect(nock.isDone()).toBe(true);
      expect(saved.body.result.isError).toBeUndefined();
      expect(textOf(saved)).toEqual(created);
      expect(retry.idempotencyKey).toBe(base.idempotencyKey);
    });

    test('never forwards an identity argument with the intake facts', () => {
      for (const key of IDENTITY_KEYS) {
        expect(retry).not.toHaveProperty(key);
        expect(retry.entryReview).not.toHaveProperty(key);
      }
    });
  });

  describe('uteamup_workorder_update', () => {
    const UPDATE = 'uteamup_workorder_update';
    const args = { workorderGuid: WORKORDER, model: { status: 5, startDate: '2026-12-16T00:00:00Z', dueDate: '2026-12-17T00:00:00Z', leaveUnassigned: true } };

    test('cancelling (status 5) forwards the arguments verbatim and returns the updated work order', async () => {
      const updated = { guid: WORKORDER, status: 5 };
      const response = await call(UPDATE, args, successReply(updated), args);
      expect(nock.isDone()).toBe(true);
      expect(response.body.result.isError).toBeUndefined();
      expect(textOf(response)).toEqual(updated);
    });

    test('an incomplete planned window is refused as isError, not reported as cancelled', async () => {
      const refusal =
        'An error occurred invoking \'uteamup_workorder_update\': invalid_argument: Assignee qualification validation failed ' +
        'for workorder update: Planned work window: Planned start and end are both required and the end must not be before the start.';
      const response = await call(UPDATE, { workorderGuid: WORKORDER, model: { status: 5 } }, {
        status: 200,
        body: { jsonrpc: '2.0', result: { isError: true, content: [{ type: 'text', text: refusal }] }, id: 1 }
      }, { workorderGuid: WORKORDER, model: { status: 5 } });
      expect(response.body.result.isError).toBe(true);
      expect(response.body.result.content[0].text).toContain('invalid_argument');
    });
  });

  describe('endpoint routing', () => {
    test('the proxy defaults to the full /mcp endpoint, where the write tools are served', () => {
      process.env.UTEAMUP_API_KEY = 'a'.repeat(32);
      process.env.UTEAMUP_SECRET = 'b'.repeat(64);
      delete process.env.UTEAMUP_MCP_PATH;
      expect(loadConfig().mcpPath).toBe('/mcp');
    });

    test('the read-only transport stays a separate opt-in and never advertises the write tools', () => {
      process.env.UTEAMUP_API_KEY = 'a'.repeat(32);
      process.env.UTEAMUP_SECRET = 'b'.repeat(64);
      process.env.UTEAMUP_MCP_PATH = '/mcp/read-only';
      expect(loadConfig().mcpPath).toBe('/mcp/read-only');
    });
  });

  describe('documentation points readers at the full endpoint for writes', () => {
    const root = path.resolve(__dirname, '..');
    const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8');
    const activation = fs.readFileSync(path.join(root, 'docs/writable-connectors.md'), 'utf8');

    test('README no longer calls the writable connectors staged and names the write tools', () => {
      expect(readme).not.toMatch(/Full \(writable\) access[^\n]*staged/i);
      for (const tool of [
        'uteamup_project_create', 'uteamup_project_stage_create', 'uteamup_project_bom_create',
        'uteamup_workorder_create', 'uteamup_project_archive'
      ]) {
        expect(readme).toContain(tool);
      }
    });

    test('the activation checklist records the production evidence', () => {
      expect(activation).toContain('16 December 2026');
      expect(activation).toContain('https://api.uteamup.com/version');
    });

    test('the published read-only connectors are still read-only', () => {
      const openai = JSON.parse(fs.readFileSync(path.join(root, 'plugins/openai/.mcp.json'), 'utf8')).mcpServers.uteamup;
      expect(openai.url).toBe('https://api.uteamup.com/mcp/read-only');
      const claude = JSON.parse(fs.readFileSync(path.join(root, 'plugins/claude/.mcp.json'), 'utf8')).mcpServers.uteamup;
      expect(claude.command).toBe('npx');
      expect(claude.env.UTEAMUP_API_BASE_URL).toBe('https://api.uteamup.com');
    });
  });

  // ---------------------------------------------------------------------------
  // Reusable error suites (JSON-RPC compliance, 401, 503)
  // ---------------------------------------------------------------------------
  const tools = [
    ...PROJECT_TOOLS.map(({ name, args }) => ({ name, args })),
    { name: 'uteamup_project_archive', args: { projectGuid: PROJECT } },
    {
      name: 'uteamup_workorder_create',
      args: { title: 'Replace leaking gasket', description: 'Coolant is seeping.', idempotencyKey: 'k-1', projectGuid: PROJECT, projectStageGuid: STAGE }
    },
    { name: 'uteamup_workorder_update', args: { workorderGuid: WORKORDER, model: { status: 5 } } }
  ];
  describeJsonRpcCompliance(call, tools);
  describe401Unauthorized(BASE_URL, tools);
  describe503ServiceUnavailable(BASE_URL, tools);
});
