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

Data flow: CLI/GUI → daemon (validates auth, domains, capabilities; audit-or-fail)
→ WebSocket → Chrome extension executes the connector pipeline in the target
tab → structured rows flow back. High-risk capabilities (`js_evaluate`,
`cdp_attach`, `state_mutate`, `network_egress`) require per-capability
approval in `~/.commandgarden/config.yaml`.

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

## Testing

- Unit/integration: Vitest per workspace, `npm test` at root (~740 tests).
  Every workspace restricts Vitest `include` to `src/**/*.test.ts` so stale
  `dist/` output is never collected.
- E2E journeys verified for the Node work: global tarball install under
  Node 22/24/26, `cg down/up/list/run` against a live daemon + extension,
  GUI screenshot in `screenshots/node26-gui-dashboard.png`, Node 20 refusal,
  and a rebuilt macOS `.app` bundle passing `installer/verify.sh` including
  the through-symlink `cg --version` check.
