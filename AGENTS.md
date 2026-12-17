# MCP · generic proxy

Read ../AGENTS.md once for workspace policy. GitHub Actions is off. Finish all code and test
updates before asking for explicit local test approval. No dev changes unless requested.
Read MCPGuidelines.md before changes. Only https://api.uteamup.com/mcp for MCP connections
and verification. Never use localhost, tunnels or dev. No deploy from a check task.

- Add tools in Backend via Command, Handler and Tool method. Keep index.js generic.
  Match CLI registry, typed clients, tests, permissions and JSON wiki seeds in the same batch.
- Use the repo queue client for heavy checks (npm lint/Jest scripts or node scripts/serial-run.mjs).
  No external wrapper paths, PAPERCLIP_SERIAL_HELD, watch mode, queue restart, bypass or duplicate.
  The bundled client handles FIFO on 127.0.0.1:3197 and reports fallback if unavailable.
- Only the designated primary agent runs approved tests with UTEAMUP_FINAL_GOAL_GATE=1.
  Record actual output and limitations in the task or PR.
