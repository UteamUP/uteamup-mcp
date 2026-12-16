UteamUP CMMS — writable OAuth connector for OpenAI (ChatGPT / Codex)

Server: https://api.uteamup.com/mcp
Authentication: OAuth dynamic client registration (RFC 7591) against
https://api.uteamup.com, resource https://api.uteamup.com/mcp, scope mcp:full.
No API key or secret is included.

This package mirrors plugins/openai (the published read-only ChatGPT/Codex
connector) but targets the full endpoint. Users sign in with their own UteamUP
account; write access is bounded by the user's role in the company they select
on the UteamUP consent page.

STATUS (2026-12-16): verified on production as a custom MCP server (in ChatGPT:
add a custom MCP server with https://api.uteamup.com/mcp and choose OAuth).
User sign-in on /mcp with mcp:full, role-scoped writes and the read-only
regression were measured against https://api.uteamup.com; the evidence is in
docs/writable-connectors.md. This package is not submitted to the OpenAI
directory: the review package for the full connector (positive write cases and
negative cases for out-of-role writes) is still to be built. The published
read-only package in plugins/openai stays on /mcp/read-only with mcp:read and
is unchanged.
