# Writable connectors (mcp:full) — setup and activation status

UTE-493 / UTE-4775. Full-scope (read + write) OAuth connectors for the UteamUP MCP endpoint
`https://api.uteamup.com/mcp`, sign-in with the user's own UteamUP account (no tenant API key).
Permissions follow the user's role in the company selected on the UteamUP consent page, exactly like
the published read-only connectors.

| Directory | Client | Transport / auth | Scope |
|---|---|---|---|
| `plugins/claude-full` | Claude (custom connector, Claude Code) | HTTP + OAuth 2.0 authorization code + PKCE | `mcp:full` |
| `plugins/openai-full` | ChatGPT / Codex (custom MCP server) | HTTP + OAuth DCR (`com.openai` extension) | `mcp:full` |

The published read-only connectors (`plugins/openai`, `plugins/claude`,
`plugins/uteamup-zcode`, `plugins/minimax`) are unchanged and keep serving `/mcp/read-only` with
`mcp:read`. Grok Bot is intentionally omitted until its marketplace supports a full-scope remote
connector; until then users can keep the read-only custom connector and, where needed, the Node proxy
with an API key.

## Activation status: verified on production 16 December 2026 (UTE-4775)

The full endpoint is usable as a **custom connector**. The directory listings stay read-only until
the reviews described under [Promotion](#promotion-remaining-work) are complete.

Measured against `https://api.uteamup.com` with the shared headless browser and the production demo
account (it owns the company it connected to). Every record the check created was named
`MCPVAL-UTE4775-<UTC timestamp>` and cleaned up by archive or cancel; nothing was deleted.

| # | Checklist item | Result | Evidence |
|---|---|---|---|
| 1 | Backend release is live | ✅ | `GET https://api.uteamup.com/version` → `8.1.1-alpha.0.813+93842b469bf851520d0b7569559a5a40d1d0a65b` (after `c0a09cbe`) |
| 2 | Metadata consistency | ✅ | `/.well-known/oauth-protected-resource/mcp` → `resource …/mcp`, `scopes_supported: ["mcp:full"]`; read-only metadata still `["mcp:read"]` |
| 3 | User login without an API key | ✅ | RFC 7591 `POST /oauth/register` → 201 (native client, loopback redirect accepted); `/oauth/authorize` → UteamUP consent page → sign-in → approve; `POST /oauth/token` → 200, `scope=mcp:full`, `expires_in=3600`, refresh token issued; `POST /mcp` `initialize` → 200, server `uteamup` |
| 4 | Role-scoped access | ✅ (see note) | Inside the grants: `uteamup_project_create`, `uteamup_project_get`, `uteamup_project_update`, `uteamup_project_stage_create`, `uteamup_project_stage_update`, `uteamup_project_bom_create`, `uteamup_project_bom_update`, `uteamup_project_archive` and `uteamup_workorder_create` all succeeded. Outside the scope: `uteamup_project_get` on a random GUID returned nothing; `uteamup_project_stage_create` on a random project → `permission_denied: Project not available to the acting user.` |
| 5 | Read-only regression | ✅ | `/mcp/read-only` metadata unchanged (`mcp:read`); the `mcp:full` token on `/mcp/read-only` → `403 insufficient_scope, scope="mcp:read"`; published read-only manifests untouched |

Note on item 4: "a write the user's role lacks is denied" was **not** demonstrated, because the demo
account owns the company it connected to and holds `Tenant.Update` there. Permission enforcement for
MCP commands runs in `McpAuthorizationBehavior` before any handler and is covered by the backend's
own tests; the out-of-scope refusal above shows the acting-user scoping for linked users.

Tool catalogue seen by the signed-in user on `/mcp`: 2,272 tools; the ChatGPT connector path (no
platform admin) narrows that to 370 tools and loads only the head of that list. In that list
`uteamup_project_stage_create` sat 191st, `uteamup_project_bom_create` 213th and
`uteamup_project_create` 238nd, and `uteamup_project_archive` was not served at all (no `_archive`
suffix). UTE-4775 moves the project write path into the priority prefix and lists the archive tool
by name; that takes effect when the backend change is released.

`uteamup_workorder_create` runs the intake contract first: without an asset, location or industry
code it answers `status: "needs_input"` (`entry_validation_required`, `saved: false`) with the
questions to ask, and saves only when the call is repeated with the **same** `idempotencyKey` and the
answers in `entryReview`. That is intended behaviour, not a failure.

One observation for the frontend owner: the global auth middleware returns a visitor with an
undecided `cookie_consent` cookie to `/login`, so a person who signs in without accepting or
declining the cookie notice never reaches the consent page. The README now tells users to decide
first.

## Why they were staged

Advertising `mcp:full` while user login is not actually possible on `/mcp` would have recreated bug
180c49a7 (metadata promising an authority the endpoint does not grant). The backend side (UTE-492,
PR #250 `fix(mcp): allow full-scope assistant OAuth on /mcp`, merge `c0a09cbe`) was merged to `main`
in UteamUP/uteamup-backend, and the checklist above is now verified.

## Promotion — remaining work

- Claude: the custom-connector flow is live (see the README section "Full (writable) access for
  Claude and ChatGPT"). Directory submission for the full endpoint stays blocked until every
  advertised tool ships `title` and `readOnlyHint`/`destructiveHint` annotations (see
  `docs/claude-connectors-directory-submission.md` for the read-only precedent).
- OpenAI: build the `.codex-plugin/plugin.json` review package for the full connector (positive write
  cases + negative cases for out-of-role writes), then submit through the OpenAI directory flow. Keep
  the read-only package published and unchanged.
- Grok Bot: revisit when its marketplace allows a full-scope remote connector.

No step here may incur paid subscriptions or hosting cost (default deny,
`Gísli: deny subscription/hosting cost`). Production releases belong to the SRE & Release Engineer
on UTE-534.
