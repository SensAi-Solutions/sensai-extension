# sensai-extension

Chrome side panel for the Sens Ai hotel register (a Google Sheet owned by the hotel, filled by Sens Ai's integration
worker). The panel opens on « À traiter », the clients whose message was passed to the team and is not handled yet
(runtime inbox `to_handle=1`), with « Ouvrir » and « Résoudre »; selecting a register row shows that row's request, with
« ← Retour à la liste ». Plans: `sensai-solutions/docs/plans/2026-12-10-registre-panneau-l1-l2-plan.md` v0.4 §3.3, then
`2026-12-10-panneau-liste-a-traiter-plan.md` v0.3 (lot 5, §7, §8) for 0.2.0; callbacks (« Rappeler », the receptionist's queue,
« Retirer », the callback name) since 0.3.0, the queue « préparer puis lancer » (« Ajouter à ma file », « Ma file (n) »,
« Lancer » / « Suspendre » / « Vider la file », ↑ / ↓, « Annuler ») since 0.4.0 — `2026-12-13-l3e-file-de-rappels-design.md` v0.2
§3.1; `2026-12-11-rappels-l3-plan.md` v0.5 §5 (`lib/callbacks.js`, the gateway's
`/api/callbacks` and `/api/me`).

- `extension/` — the unpacked MV3 extension (no build step): `content.js` reads the Name Box only while a panel holds a
  port to the tab; `sidepanel.js` (three states: list, detail, confirmation) + `lib/` (selection parsing, request and
  list tickets, the API calls — each bounded at 10 s — and French texts).
- Permissions: `sidePanel`, `storage`; host `https://api.sens-ai.work/*` only. Token in `chrome.storage.session`
  (gone when the browser closes); a 401 or « Se déconnecter » drops it locally — never `/auth/logout`.
- `pnpm test` (vitest on the pure modules + a raw-HTML-sink guard), `pnpm lint`, `pnpm package` (zip + SHA-256).
- `docs/` — the installation guide served by GitHub Pages (French).
