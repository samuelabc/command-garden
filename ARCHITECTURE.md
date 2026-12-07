# commandGarden — Architecture & Project Context

> Living reference for agents and contributors. Keep this file current when
> architecture, runtime support, or packaging changes. For day-to-day
> commands see `DEVELOPMENT.md`; for release steps see `docs/PUBLISHING.md`.

## System overview

npm-workspaces monorepo (packages under `src/`, docs/skills/connectors at repo root):

| Package | Path | Role |
|---|---|---|
| `@commandgarden/shared` | `src/shared/` | Zod connector schema, pipeline definitions, expression engine, protocol types, daemon HTTP client, supported-Node policy (`src/node-version.ts`) |
| `@commandgarden/daemon` | `src/daemon/` | Fastify server on `127.0.0.1:9091` — auth token, connector registry, capability/domain validation, SQLite audit log, WebSocket relay to the Chrome extension |
| `@commandgarden/cli` | `src/cli/` | Commander CLI (`cg` / `commandgarden`), published as `@commandgarden/cli`. Spawns daemon + app as separate Node child processes (`src/resolve-script.ts`) |
| `@commandgarden/chrome` | `src/chrome/` | MV3 extension — service worker, content scripts, domain guard, pipeline execution in the user's authenticated browser session |
| `@commandgarden/app` | `src/app/` | Fastify app server on `127.0.0.1:9092` + React SPA (Vite) — GUI facade over the daemon |

Build order: shared → daemon → cli → chrome → app (`npm run build` at root).

Data flow: CLI/GUI → daemon (validates token + CSRF header, connector, and
pre-approved high-risk capabilities; audit-or-fail on the `command.start`
write) → WebSocket → Chrome extension executes the connector pipeline in the
target tab (re-checking declared capabilities and domains per step) →
structured rows flow back; daemon-side steps run after the first `transform`.

Approvals are two distinct gates, both in `~/.commandgarden/config.yaml`:
(1) **pre-approval (blocking)** — a connector whose declared capabilities
intersect `security.highRiskCapabilities` (default `js_evaluate`,
`cdp_attach`, `state_mutate`, `network_egress`) is denied before anything
runs unless every such capability is recorded in
`security.approvedHighRisk[site/name]` (`cg config approve`, or the GUI
connector list); (2) **runtime step approval (opt-in)** — a step pauses
mid-run only when its capability is listed in `security.approvalRequired`
(empty by default; `security.autoApproveConnectors` skips it), answered from
CLI, GUI, or the extension popup, first answer wins, timeout = rejected.
The GUI's Concepts and Architecture pages
(`src/app/src/client/pages/Concepts.tsx`, `Architecture.tsx`) are the
user-facing version of this section; the Concepts capability table imports
names/risk tiers from `@commandgarden/shared` and is covered by a drift-guard
test (`src/app/src/client/lib/capability-guide.test.ts`), so keep both in
sync when capabilities or flows change.

## The two `cg` worlds

There are two independent ways `cg` reaches a Node runtime, and they fail
differently — always ask which one a bug report used:

```mermaid
flowchart TD
    user[User runs cg up] --> which{Which cg is on PATH}
    which -->|Installer: /usr/local/bin/cg symlink| shim[installer/scripts/cg wrapper]
    shim --> bundled[Bundled Node pinned in installer/download-node.sh]
    which -->|npm / nvm global install| systemNode[System Node selected by nvm/PATH]
    systemNode --> spawn[Daemon + app spawned via resolveNodeBinary in src/cli/src/resolve-script.ts]
    bundled --> spawn
```

1. **Installer (non-technical users):** macOS `.pkg`/`.dmg` and Windows
   `.exe` bundle their own Node runtime; `nvm use` has **no effect**.
   `/usr/local/bin/cg` is a symlink into the `.app` bundle created by
   `installer/macos/scripts/postinstall`. `installer/scripts/cg` must
   resolve that symlink before locating `runtime/node` — it did not before
   v3.6.0, which broke `cg` on every machine with
   `/usr/local/runtime/node: No such file or directory` regardless of Node
   version. Regression coverage: `installer/scripts/test-cg-wrapper.sh`,
   exercised by `installer/verify.sh` (which also invokes `cg --version`
   through a fresh symlink). Windows is unaffected: `cg.cmd` lives directly
   in `{app}\bin` on `PATH` and uses `%~dp0`.
2. **npm (developers):** `npm i -g @commandgarden/cli` runs on the user's
   Node. The CLI is fully self-contained (`bundleDependencies: true` +
   `src/cli/scripts/prepare-bundle.mjs` copies the entire production
   dependency closure — do not weaken this; see `AGENTS.md`). Note: running
   `npm install <pkg> -w src/cli` rewrites `bundleDependencies: true` into
   an array — restore it if npm touches it.

## Node.js support policy

- **Supported: Node 22, 24, 26 (LTS lines only).** Declared identically in
  `engines` of every workspace `package.json` (`22.x || 24.x || 26.x`),
  enforced at startup by `assertSupportedNode()` (`src/shared/src/node-version.ts`,
  called from CLI, daemon, and app entry points) with an actionable message,
  and proven by CI (`.github/workflows/ci.yml`: build + test + CLI smoke on
  22/24/26 × Ubuntu/macOS/Windows, plus a full `npm audit` gate).
- **Dropped:** Node 20 (EOL 2026-04-30) and 25 (EOL 2026-06-01) — no security
  fixes. Odd/future majors are refused until added to the matrix.
- `.nvmrc` pins Node 26 for contributors; `@types/node` is aligned to `^22`
  in all workspaces (= oldest supported line, so newer APIs can't sneak in);
  `tsup` targets `node22`.
- **Bundled installer runtime:** pinned in `installer/download-node.sh`
  (single source of truth, currently Node 26.14.0). The script
  **mandatorily verifies** the archive against the official
  `SHASUMS256.txt` (and GPG-verifies when the release key is in the local
  keyring), and warns at build time when the pin falls behind the latest
  LTS patch. Bump the pin on every release — installer users receive Node
  security patches only via app updates. `cg --version` prints the running
  Node version (`3.6.0 (node v26.14.0)`) for auditability.
- When Node 27 becomes LTS (Oct 2027): add it to the CI matrix, and if green,
  extend `SUPPORTED_NODE_MAJORS` + `engines` in one commit. Drop Node 22
  after its EOL (2027-04-30).

## Security posture (Node-relevant)

- Daemon/app bind to `127.0.0.1` only; session token in
  `~/.commandgarden/session-token`; audit-or-fail logging; connector domain
  allowlists enforced at load and runtime.
- Dependency policy: `npm audit` (full tree, including build-time deps that
  ship inside the GUI bundle) must show no high/critical findings; CI fails
  on high+. Zod 4, Fastify 5.12, Vite 8, Vitest 5 as of v3.6.0.
- Known residual risk: installers are not yet code-signed/notarized
  (see `installer/README.md`) — next security milestone, needs certificates.

## Tab-group isolation (Chrome extension)

Every connector run is confined to its own Chrome tab group so automation
never mixes with the user's browsing (extension v1.1.0+, requires the
`tabGroups` manifest permission):

- **Creation.** On the first `navigate`, `RealChromeAdapter`
  (`src/chrome/src/background/chrome-adapter.ts`) creates a tab with
  `active: false` in the last-focused normal window (fallback: a new
  unfocused window), groups it, and titles the group `cg · {site}/{name}`
  (green). Pure helpers: `src/chrome/src/background/tab-groups.ts`.
- **Focus.** The automation tab is never activated; the user's active tab
  and focus are untouched. The group is collapsed once the page has loaded.
- **Anti-freeze lock.** Chrome freezes tabs in collapsed groups within
  seconds-to-minutes; a frozen page's timers and scripting injections stall
  (observed: a 3 s `setTimeout` taking 247 s), which would break connectors
  whose `.eval.js` polls with `sleep()`. A page holding a Web Lock is not
  freeze-eligible, so `waitForTabLoad` injects a held
  `navigator.locks.request('__cg_automation__', …)` into each loaded
  document (best-effort, raced at 3 s so a frozen page cannot hang the
  wait). The group collapses only after the lock attempt and briefly
  re-expands around later navigations so each new document can take the
  lock first. The tab is also `autoDiscardable: false`. Verified in a real
  browser: 3 s / 5 s page timers in the collapsed group complete in
  3000 ms / 5002 ms.
- **Containment.** `chrome.tabs.onCreated` adopts tabs opened by a managed
  tab (SSO popups, `target=_blank`) into the group — the event's Tab
  snapshot may omit `openerTabId`, so the handler re-fetches the tab
  before deciding. A user-closed automation tab is recreated and
  re-grouped on the next `navigate`; a dragged-out tab is re-grouped
  (without fighting the user over collapse/focus state).
- **Lifetime.** `service-worker.ts` passes the run's ok flag to
  `adapter.cleanup(ok)`: success closes every managed tab (the empty group
  disappears); failure keeps the tabs, re-collapses the group, and marks
  its registry entry `kept` for login/debugging.
- **Orphan sweep.** Owned groups are registered in `chrome.storage.local`
  (`cgTabGroups`). `sweepOrphanedCgGroups` (plus a retry wrapper for
  transient startup API failures) runs at service-worker birth — awaited
  before the first request, mirroring the declarativeNetRequest
  session-rule sweep — and on `chrome.runtime.onStartup`. Adapters live
  only in worker memory, so a `running` entry at worker birth is always
  orphaned; `kept` entries survive until a 24 h TTL. Groups absent from
  the registry (the user's own, whatever their titles) are never touched.

## Fetch-pipeline hardening (Security News fix, Dec 2026)

The four Security News connectors (`socket/security-news`,
`wiz/blog-security`, `tldrsec/newsletter`, `trailofbits/blog`) exposed a
class of silent failures; the pipeline now fails loudly instead of
returning `ok: true` with 0 rows:

- **Root cause of the Socket outage was process staleness, not the
  connector YAML**: the long-running daemon predated a rebuild and served
  stale in-memory code/connectors. Probing each boundary (content-script
  fetch → runner vars → WebSocket → daemon `json_unwrap` → map/filter)
  showed every layer correct once restarted. Lesson: after a rebuild,
  restart the daemon (and reload the extension) before debugging a
  connector. The connector was still simplified to remove the fragile
  boundary: Socket now unwraps its JSON Feed extension-side via
  `dataPath: "items"` + `map`/`filter` (no `fetch … as:` var, no daemon
  transform split).
- **`fetchFromPage`** (`src/chrome/src/content/dom-executor.ts`) reads
  the body as text and parses JSON whenever the body looks like JSON,
  regardless of the content-type label (Socket serves
  `application/feed+json`); it throws `Fetch failed: HTTP <status>` on
  error responses instead of returning an error body as data.
- **`unwrapDataPath`** (same file, used by the content script) throws
  when a `dataPath` is missing or not an array — an upstream API shape
  change is an error, not an empty feed.
- **PipelineRunner fetch case**: without `as:`, a non-array fetch result
  throws (`Fetch step returned <kind>, expected a JSON array of rows…`)
  instead of being dropped.
- **Daemon `json_unwrap`** parses a JSON-string input before unwrapping,
  so a feed that arrives as text still yields rows.
- **Site drift fixed in the same pass**: Wiz author bylines are taken
  only from plain-text author links (avatar links wrap a `<picture>`
  whose hidden `<noscript>` text polluted `authors` with markup,
  deduped by name); Trail of Bits' RSS dropped `<category>` elements,
  so `--tag` now fetches `https://blog.trailofbits.com/categories/<tag>/index.xml`
  and labels rows with the category (unknown categories error with the
  404 and the categories-index URL). tl;dr sec was verified healthy and
  locked with a fixture.
- Regression coverage: `src/chrome/src/pipeline/security-news-connectors.test.ts`
  (live-shaped fixtures for all four sources), fetch/unwrap cases in
  `dom-executor.test.ts`, non-array fetch cases in `runner.test.ts`, and
  string-input cases in `src/daemon/src/transforms.test.ts`. Live proof:
  3× `cg run` per connector plus the GUI journey in
  `screenshots/security-news-fixed-30d.png` (Socket 10, Wiz 6,
  tl;dr sec 2, Trail of Bits 1 in the 30-day window).

## Substack archive API change (AI News, Dec 2026)

`mtslive/archive` (an AI News source) broke the same week: Substack's
`api/v1/archive` now rejects any `offset` parameter (and `limit` > 25)
with HTTP 400, wraps results as `{ posts, nextCursor }`, and paginates
with that opaque cursor. The connector (v1.2) drops `offset`, adds a
URL-encoded `cursor` arg, unwraps via `dataPath: "posts"`, and caps
limit guidance at 25; the new fetch hardening surfaces the API's 400 as
a run error instead of an empty page. Regression coverage:
`src/chrome/src/pipeline/mtslive-archive.test.ts` with
`fixtures/mtslive-archive.api.json`; live proof includes a cursor
page-2 run and the GUI journey in
`screenshots/ai-news-mtslive-fixed-30d.png` (MTS: 4 posts in 30 days).
Note the CLI's generic arg parser silently ignores unknown args, so a
stale `--offset 12` command now quietly returns page 1 — documented in
`DEVELOPMENT.md` rather than fixed platform-wide.

Daemon addressing: the daemon honors `daemon.host` / `daemon.port` from
`~/.commandgarden/config.yaml` (defaults `127.0.0.1:9091`). Clients resolve
the same file via `resolveDaemonBaseUrl()` in `@commandgarden/shared` —
the CLI (`src/cli/src/main.ts`) and the app server
(`src/app/src/server/main.ts`) both use it; neither hardcodes the port.
The Chrome extension still connects to `ws://127.0.0.1:9091` (extensions
cannot read the config file and there is no options UI yet), so a custom
daemon port currently still expects the extension on the default port.

E2E rig notes (browser verification, Dec 2026; proof screenshots
`screenshots/tabgroup-happy-collapsed.png` and
`screenshots/tabgroup-kept-on-failure.png`): branded Chrome 158 ignores
`--load-extension` — use the Playwright "Google Chrome for Testing" build.
**Use a fresh `--user-data-dir` per extension build**: Chrome serves a
stale service-worker script snapshot from an existing profile even after
the files on disk change. The extension hardcodes `ws://127.0.0.1:9091`;
for isolated tests copy `src/chrome/dist/` aside, rewrite the port in the
copy, and run a second daemon with `HOME` at a temp dir — never share a
daemon with the user's browser (the relay keeps one extension socket; a
second connection evicts the first). Assertions can be driven through the
service worker via CDP (`Runtime.evaluate` on the service-worker target):
`chrome.tabGroups.query({})`, `chrome.tabs.query({})`, `cgTabGroups`.

## Testing

- Unit/integration: Vitest per workspace, `npm test` at root
  (shared 236, daemon 120, chrome 221, cli 126, app 75 after the
  Dec 2026 news-connector fixes — root `npm test` is fully green;
  a missing local `vitest` binary in any workspace is install
  corruption, repaired by `npm install` against the lockfile).
  Every workspace restricts Vitest `include` to `src/**/*.test.ts` so stale
  `dist/` output is never collected.
- E2E journeys verified for the Node work: global tarball install under
  Node 22/24/26, `cg down/up/list/run` against a live daemon + extension,
  GUI screenshot in `screenshots/node26-gui-dashboard.png`, Node 20 refusal,
  and a rebuilt macOS `.app` bundle passing `installer/verify.sh` including
  the through-symlink `cg --version` check.
