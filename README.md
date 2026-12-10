# sensai-extension

Chrome side panel for the Sens Ai hotel register (a Google Sheet owned by the hotel, filled by Sens Ai's integration
worker). Selecting a register row shows which Sens Ai request it is, with « Ouvrir la conversation » and
« Résoudre le fil… ». Plan: `sensai-solutions/docs/plans/2026-12-10-registre-panneau-l1-l2-plan.md` v0.4 §3.3.

- `extension/` — the unpacked MV3 extension (no build step): `content.js` reads the Name Box only while a panel holds a
  port to the tab; `sidepanel.js` + `lib/` (selection parsing, request tickets, the four API calls, French texts).
- Permissions: `sidePanel`, `storage`; host `https://api.sens-ai.work/*` only. Token in `chrome.storage.session`
  (gone when the browser closes); a 401 or « Se déconnecter » drops it locally — never `/auth/logout`.
- `pnpm test` (vitest on the pure modules + a raw-HTML-sink guard), `pnpm lint`, `pnpm package` (zip + SHA-256).
- `docs/` — the installation guide served by GitHub Pages (French).
