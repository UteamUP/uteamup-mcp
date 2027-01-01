# Checklist from Video (MCP Bridge)

`@uteamup/mcp-server` is a transparent OAuth 2.0 + PKCE stdio proxy. It forwards `tools/list` and `tools/call` requests to `/mcp` on `https://api.uteamup.com` (or the tenant's dedicated API origin when enabled) without hardcoding tool schemas.

## Exposed Tools

The backend exposes three read/draft tools under `/api/listgeneration/video`:

1. `uteamup_checklist_video_price` (`{}`)
   - Returns `{ maximumCredits, maxBytes: 20971520, maxSeconds: 60 }`.
   - Call and display the credit ceiling and input limits before uploading video bytes.
2. `uteamup_checklist_from_video` (`{ videoBase64, contentType, maximumCredits, privacyConfirmed }`)
   - Accepts `video/mp4` or `video/quicktime` (`MP4`/`MOV`), up to `20971520` bytes and `60` seconds.
   - `privacyConfirmed` must be `true` only after explicit user confirmation of permission for all visible faces/names and analysis of sampled frames.
   - `maximumCredits` must match the price returned by `uteamup_checklist_video_price`.
   - Retrying with identical file bytes returns `replayed: true` with no second credit charge.
   - A non-empty `errorCode` in the response is not a success.
3. `uteamup_checklist_video_draft` (`{ draftGuid }`)
   - Returns the private draft without invoking AI.

## Human-Only Approval Boundary

- **Never** expose `POST /api/listgeneration/video/{draftGuid}/approve` over MCP.
- Drafts created via MCP/API key must be reviewed and approved by the same human owner in the web or mobile app (selecting the original local video, reviewing `[startMs, endMs)` clips, and confirming `safetyReviewed: true` and `privacyConfirmed: true`).
