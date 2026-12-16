UteamUP CMMS — writable OAuth connector for Claude

Server: https://api.uteamup.com/mcp
Authentication: UteamUP user OAuth (authorization code + PKCE, RFC 7591 dynamic
registration). Requested access: mcp:full (read + write, bounded by the
signed-in user's role).

This is the full-scope companion to the published read-only connector. It signs
in with the user's own UteamUP account; permissions follow the user's role in
the company they select on the UteamUP consent page. No API key or secret is
used.

STATUS (2026-12-16): verified on production and usable as a custom connector.
User sign-in on /mcp with mcp:full, role-scoped writes and the read-only
regression were measured against https://api.uteamup.com; the evidence is in
docs/writable-connectors.md. This package is not listed in the Claude
marketplace: it stays a custom connector until the directory submission for
the full endpoint is reviewed.

Through this connector an assistant can create and update projects
(uteamup_project_create, uteamup_project_update), project stages
(uteamup_project_stage_create, uteamup_project_stage_update), project
materials (uteamup_project_bom_create, uteamup_project_bom_update) and work
orders (uteamup_workorder_create, uteamup_workorder_update). Archive a project
with uteamup_project_archive; do not delete one that has history.

How a user connects:
- Claude.ai / Claude Desktop: Settings -> Connectors -> Add custom connector
  with the URL https://api.uteamup.com/mcp, choose "Sign in now" and "Register
  automatically", then approve on the UteamUP consent page and pick the company.
- Claude Code: add the mcpServers entry from this file to the user or project
  MCP configuration.

The company must allow assistant connections (Company -> API Keys -> Allow
members to connect AI assistants). Directory submission for the full endpoint
stays blocked until every advertised tool ships title and
readOnlyHint/destructiveHint annotations; until then this remains a custom
connector.
