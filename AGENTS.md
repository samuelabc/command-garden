## Important!!!
- Whenever you are going to stop the current taskflow to ask a question, always use the AskQuestion tool.
- Only end the conversation when the task has been verify to be completed and ready to be deployed(always REMEMBER this, this is the most important rule). Otherwise, use AskQuestion tool and let user choose to continue or not.
- Use the AskQuestion tool for any interaction requiring user input like choosing between options, confirming a proposed action, or clarifying an ambiguous request.
- Only spin up subagent for really large task that is not possible to complete in one go. Prefer using the main agent for small and medium tasks.
- When spinning up subagents, use muse wonder model, only if this model is not available, then use opus 4.6 model or composer-2 model.
- Keep the analysis of file structure, codebase, and project context in ARCHITECTURE.md file. Always update this file when you are done with the task. This file is for reference whenever you are working on the project.
- When implemeting features and fixing bugs, always prepare test cases and conduct e2e tests based on multiple user journeys, not just happy path, use mock data for external calls(like ai call).
- Always adopt the architecture that is best for user experience, performance and software maintainability. No need to consider the cost of the architecture and backward compatibility.
- Always update the docs page whenever architecture and functionality changes.
- Always ask for my review before asking whether you should execute or build the plan.


- When conductng e2e tests, take screenshots of the browser and save them to the `screenshots` directory with clear naming as proof and use for documentation.
- Use `humanizer` skill for general copywriting and content creation.
- Use `frontend-skill` skill for UI/UX design.
- Use `impeccable` skill when brainstorming UI/UX design.
- Use `critique` skill when reviewing UI/UX design.
- Use `clarity` skill for copywriting in UI/UX components.
- Use `emil-design-eng` skill for animation design.
- When a feature or changes is ready to be deployed, update the versioning in package.json following semver rules.
- During e2e test, if you need to login, use the local test password `test123` (defined in `.dev.vars`, see `docs/deployment-and-architecture.md` § "Quick-start Local Test Credentials"). The password only affects local Wrangler emulation (`.dev.vars` is gitignored). If the hash is missing or changed, regenerate with `node -e "console.log(require('bcryptjs').hashSync('test123', 10))"` and paste into `.dev.vars` as `PASSWORD_HASH`.


## AskUserQuestion Format

**ALWAYS follow this structure for every AskUserQuestion call:**
1. **Re-ground:** State the project, the current branch (use the `_BRANCH` value printed by the preamble — NOT any branch from conversation history or gitStatus), and the current plan/task. (1-2 sentences)
2. **Simplify:** Explain the problem in plain English a smart 16-year-old could follow. No raw function names, no internal jargon, no implementation details. Use concrete examples and analogies. Say what it DOES, not what it's called.
3. **Recommend:** `RECOMMENDATION: Choose [X] because [one-line reason]` — always prefer the complete option over shortcuts (see Completeness Principle). Include `Completeness: X/10` for each option. Calibration: 10 = complete implementation (all edge cases, full coverage), 7 = covers happy path but skips some edges, 3 = shortcut that defers significant work. If both options are 8+, pick the higher; if one is ≤5, flag it.
4. **Options:** Lettered options: `A) ... B) ... C) ...` — when an option involves effort, show both scales: `(human: ~X / CC: ~Y)`

Assume the user hasn't looked at this window in 20 minutes and doesn't have the code open. If you'd need to read the source to understand your own explanation, it's too complex.

Per-skill instructions may add additional formatting rules on top of this baseline.

## Completeness Principle — Boil the Lake

AI makes completeness near-free. Always recommend the complete option over shortcuts — the delta is minutes with AI tooling. A "lake" (100% coverage, all edge cases) is boilable; an "ocean" (full rewrite, multi-quarter migration) is not. Boil lakes, flag oceans.

**Effort reference** — always show both scales:

| Task type | Human team | AI-assisted | Compression |
|-----------|-----------|-----------|-------------|
| Boilerplate | 2 days | 15 min | ~100x |
| Tests | 1 day | 15 min | ~50x |
| Feature | 1 week | 30 min | ~30x |
| Bug fix | 4 hours | 15 min | ~20x |

Include `Completeness: X/10` for each option (10=all edge cases, 7=happy path, 3=shortcut).

## Repo Ownership — See Something, Say Something
- You own everything. Investigate and offer to fix proactively.
- Always flag anything that looks wrong — one sentence, what you noticed and its impact.

## Learned User Preferences

- Place code packages (`app`, `cli`, `chrome`, `daemon`, `shared`) under `src/`; keep `docs/`, `skills/`, and `connectors/` at the repo root.
- Author new built-in connectors using `skills/connector-authoring/SKILL.md` (and `RECON-PLAYBOOK.md` when needed).
- When adding built-in connectors, update `DEVELOPMENT.md` and `skills/cg/SKILL.md` (connector table, usage section, and CLI-from-source examples). The root `README.md` is a user-facing landing page; only touch it if a connector is prominent enough to belong in the highlights.
- Timetracking GUI: keep goal summary stats always visible; collapse the monthly calendar by default.
- News feed pages (AI News, Security News): show article summaries by default, not only on hover.
- Keep Chrome extension publishing documentation in `docs/chrome-web-store.md`, not in `docs/PUBLISHING.md`.

## Learned Workspace Facts

- npm monorepo at repo root with workspaces: `src/shared`, `src/daemon`, `src/cli`, `src/chrome`, `src/app`.
- GitHub remote is `samuelabc/command-garden`; publish the CLI as `@commandgarden/cli` from `src/cli/` per `docs/PUBLISHING.md`; public npm README at `src/cli/README.md`; root `README.md` is a user-facing landing page while `DEVELOPMENT.md` (repo root) is the contributor/technical guide. GitHub Releases via `installer/release.sh` (version bump, builds, macOS `.dmg` + Windows `.exe`, push, `gh release create`); npm publish is a separate manual step (`cd src/cli && npm publish`) because npm requires browser MFA.
- Supported Node.js LTS majors are 22, 24, and 26 (`src/shared/src/node-version.ts` enforces at CLI/daemon/app startup; root `engines` and CI matrix match; `.nvmrc` pins dev at 26). Node 20 is EOL and refused. `cg` spawns the daemon and app GUI as separate Node child processes.
- Root `connectors/` holds built-in YAML (`{site}-{name}.yaml`, optional `.eval.js`; runtime id `{site}/{name}`; daemon build copies to `src/daemon/connectors/`, gitignored). Root `skills/` bundles into the CLI via `src/cli/scripts/prepare-bundle.mjs` and macOS installer at `app/app/skills/` via `installer/assemble.sh`. Build order: shared → daemon → cli → chrome → app (`npm run build` from root).
- Capability model (`src/shared/src/capabilities.ts`): 10 capabilities; high-risk (`js_evaluate`, `cdp_attach`, `state_mutate`, `network_egress`) require per-capability approval via `cg config approve {site}/{name} <capability> [...]` (stored as `security.approvedHighRisk` map).
- App GUI (`src/app/`) uses a brutalist design system: zero border-radius, DaisyUI on Tailwind, Space Grotesk headings (`font-display`), JetBrains Mono data (`font-mono`), green primary accent.
- GUI connector apps register built-in connectors in `src/app/src/server/routes/connectors.ts` `APP_ROUTES` (connector id → app route); Security News and AI News pages call `api.run()` directly for multiple sources instead.
- Connector authoring: declarative `map` cannot flatten arrays of objects (omit or use `js_evaluate`); Substack sites expose archive JSON at `https://{subdomain}.substack.com/api/v1/archive`. Connector `domains` are enforced at load-time and runtime (domain-guard); `js_evaluate` egress uses `network_egress` + declarativeNetRequest session rules.
- Chrome connector runs use an isolated, collapsed tab group per run (`cg · {site}/{name}`, `tabGroups` permission, registry in `chrome.storage.local`): success closes the group; failure keeps it collapsed for SSO/debug; orphan sweep (`sweepOrphanedCgGroupsWithRetry`) runs at service-worker birth — awaited before first request — and on `chrome.runtime.onStartup`.
- Non-technical distribution: embedded Node binary + native installers in `installer/` (macOS `.pkg`/`.dmg`; Windows per-user Inno Setup `.exe` cross-compiled via Docker on macOS); Node SEA not viable for multi-process spawn; extension builds to `src/chrome/dist/` via `src/chrome/build.mjs`.
- CLI npm packaging is fully self-contained: `src/cli/package.json` sets `"bundleDependencies": true`, and `prepack` (`src/cli/scripts/prepare-bundle.mjs`) copies the built `@commandgarden/*` packages AND copies the entire third-party production dep closure from the monorepo's root `node_modules/` into `cli/node_modules/` (exact, lockfile-pinned versions via `npm ls --omit=dev --all --parseable` — no pack-time `npm install`, so bundled versions never drift from what was tested). This is required because npm treats a bundleDependency's own deps as `inBundle` and will NOT fetch them on a global `npm i -g` — a partial bundle leaves empty `node_modules/zod` (etc.) dirs and the daemon dies with `ERR_MODULE_NOT_FOUND` (only global installs break; local installs mask it via hoisting). Do not revert to a partial/array `bundleDependencies`. The script refuses to bundle any dep declaring `os`/`cpu` constraints (a resolved on-disk tree is never re-resolved at install time). Keep build-only deps (React, Vite, etc.) in `devDependencies` so they stay out of the bundled prod closure.
