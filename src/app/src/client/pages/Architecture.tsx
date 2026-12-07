import { Link } from 'react-router-dom';
import { ArrowRight } from 'lucide-react';
import { Badge } from '../components/Badge';
import { SwimlaneDiagram, type FlowDef } from '../components/SwimlaneDiagram';

const LAYERS = [
  {
    name: 'CLI Client',
    tech: 'Node.js / Commander.js',
    port: null,
    desc: 'Terminal interface (cg). Sends commands to the Daemon over HTTP at 127.0.0.1:9091, formats output as table / JSON / CSV, and manages the daemon and GUI processes (up, down, daemon, gui, audit, config).',
    pkg: '@commandgarden/cli',
  },
  {
    name: 'GUI',
    tech: 'React SPA / Vite / Tailwind / DaisyUI',
    port: null,
    desc: 'Browser-based interface. Talks to the App Server on the same origin; it never talks to the Daemon directly and never holds the daemon token.',
    pkg: null,
  },
  {
    name: 'App Server',
    tech: 'Fastify / sql.js (SQLite file)',
    port: '9092 (default)',
    desc: 'GUI backend. Proxies Daemon calls (adding the session token), enriches the connector list with approval and app-page info, and owns app-specific state: preferences, goals, saved views, and cached reports. Its own /api routes do not require auth; it relies on binding to 127.0.0.1. The port is configurable via app.port in config.yaml.',
    pkg: '@commandgarden/app',
  },
  {
    name: 'Daemon',
    tech: 'Fastify / WebSocket / sql.js (SQLite file)',
    port: '9091 (default)',
    desc: 'Core service. Validates the session token and CSRF header, loads connectors, denies connectors whose high-risk capabilities are not pre-approved, relays pipelines to the Chrome Extension, runs daemon-side steps, and writes the audit log. Port and host are configurable (daemon.port / daemon.host), but the CLI, App Server, and extension all currently expect 9091.',
    pkg: '@commandgarden/daemon',
  },
  {
    name: 'Chrome Extension',
    tech: 'MV3 / TypeScript / Service Worker',
    port: null,
    desc: 'Runs connector pipelines inside browser tabs via content scripts, MAIN-world scripting, and CDP. Connects to the Daemon at ws://127.0.0.1:9091/ws/extension. Each run gets its own collapsed tab group; successful runs close their tabs, failed runs keep them (collapsed) for inspection.',
    pkg: '@commandgarden/chrome',
  },
];

const DATA_STORES = [
  { name: 'Audit Log', tech: 'sql.js (SQLite file)', path: '~/.commandgarden/audit.db', desc: 'Every command execution, denial, auth failure, approval outcome, and config change. Path configurable via audit.dbPath; events older than audit.retentionDays (default 90) are pruned at daemon start.' },
  { name: 'App DB', tech: 'sql.js (SQLite file)', path: '~/.commandgarden/app.db', desc: 'Preferences, goals, saved views, and cached reports (timetracking, journal, news, roles, room availability, and similar GUI caches).' },
  { name: 'Config', tech: 'YAML', path: '~/.commandgarden/config.yaml', desc: 'Daemon host/port, security (high-risk list, pre-approvals, runtime approval, extension id, timeout), connector paths, audit retention, output format, and app.port.' },
  { name: 'Session Token', tech: 'File (mode 0600)', path: '~/.commandgarden/session-token', desc: '32 random bytes (hex), regenerated on every daemon start. The CLI and App Server read it to authenticate to the Daemon. The extension does not use it.' },
  { name: 'Connectors', tech: 'YAML (+ .eval.js)', path: 'bundled connectors/ + ~/.commandgarden/connectors', desc: 'Loaded once at daemon start from the configured connector paths. Files that fail schema or semantic validation are skipped and reported in the daemon log; restart the daemon to pick up new or changed connectors.' },
];

const FLOWS: FlowDef[] = [
  {
    title: 'Command execution (CLI path)',
    lanes: [
      { id: 'cli', label: 'CLI', color: 'client' },
      { id: 'daemon', label: 'Daemon :9091', color: 'daemon' },
      { id: 'ext', label: 'Extension', color: 'extension' },
      { id: 'browser', label: 'Browser Tab', color: 'browser' },
    ],
    steps: [
      { type: 'arrow', from: 'cli', to: 'daemon', label: 'POST /api/run (HTTP)' },
      { type: 'action', lane: 'daemon', label: 'check CSRF header, then token' },
      { type: 'action', lane: 'daemon', label: 'check connector exists + high-risk caps pre-approved' },
      { type: 'action', lane: 'daemon', label: 'check extension connected (else 503)' },
      { type: 'action', lane: 'daemon', label: 'audit: command.start' },
      { type: 'action', lane: 'daemon', label: 'split pipeline at first transform step' },
      { type: 'arrow', from: 'daemon', to: 'ext', label: 'relay browser steps (WS)' },
      { type: 'arrow', from: 'ext', to: 'browser', label: 'execute pipeline steps' },
      { type: 'arrow', from: 'browser', to: 'ext', label: 'page data' },
      { type: 'arrow', from: 'ext', to: 'daemon', label: 'results + step timings (WS)' },
      { type: 'action', lane: 'daemon', label: 'run daemon steps (transform, then trailing map / filter)' },
      { type: 'action', lane: 'daemon', label: 'audit: command.success / command.error' },
      { type: 'arrow', from: 'daemon', to: 'cli', label: 'structured data response' },
    ],
  },
  {
    title: 'Command execution (GUI path)',
    lanes: [
      { id: 'gui', label: 'GUI', color: 'client' },
      { id: 'app', label: 'App Server :9092', color: 'daemon' },
      { id: 'daemon', label: 'Daemon :9091', color: 'daemon' },
    ],
    steps: [
      { type: 'arrow', from: 'gui', to: 'app', label: 'POST /api/run (HTTP, no token in browser)' },
      { type: 'arrow', from: 'app', to: 'daemon', label: 'proxy to daemon (adds token + CSRF header)' },
      { type: 'action', lane: 'daemon', label: 'validate, execute, audit (same as CLI path)' },
      { type: 'arrow', from: 'daemon', to: 'app', label: 'structured data, or 202 + requestId' },
      { type: 'arrow', from: 'app', to: 'gui', label: 'proxied response; approval results arrive over SSE' },
    ],
  },
  {
    title: 'Step approval flow (only when security.approvalRequired is set)',
    lanes: [
      { id: 'client', label: 'CLI / GUI', color: 'client' },
      { id: 'daemon', label: 'Daemon', color: 'daemon' },
      { id: 'ext', label: 'Extension', color: 'extension' },
    ],
    steps: [
      { type: 'action', lane: 'ext', label: 'step needs a capability listed in approvalRequired' },
      { type: 'arrow', from: 'ext', to: 'daemon', label: 'approval.request (WS)' },
      { type: 'arrow', from: 'daemon', to: 'client', label: 'approval event (SSE)' },
      { type: 'action', lane: 'ext', label: 'same request listed in the extension popup' },
      { type: 'arrow', from: 'client', to: 'daemon', label: 'POST /api/approval' },
      { type: 'arrow', from: 'ext', to: 'daemon', label: 'or popup answer (approval.response)' },
      { type: 'arrow', from: 'daemon', to: 'ext', label: 'approval.response (WS)' },
      { type: 'action', lane: 'daemon', label: 'first answer wins; timeout counts as rejected' },
      { type: 'action', lane: 'daemon', label: 'audit: approval.granted / approval.rejected' },
    ],
  },
  {
    title: 'Extension connection',
    lanes: [
      { id: 'ext', label: 'Extension', color: 'extension' },
      { id: 'daemon', label: 'Daemon', color: 'daemon' },
    ],
    steps: [
      { type: 'action', lane: 'ext', label: 'probe daemon at /api/status (if extension is enabled)' },
      { type: 'arrow', from: 'ext', to: 'daemon', label: 'WS connect ws://127.0.0.1:9091/ws/extension' },
      { type: 'action', lane: 'daemon', label: 'check Origin only if security.extensionId is set' },
      { type: 'action', lane: 'daemon', label: 'attach WS relay (replaces any previous socket)' },
      { type: 'action', lane: 'ext', label: 'ready for commands' },
      { type: 'arrow', from: 'ext', to: 'daemon', label: 'ping every 20s; reconnect with backoff (1s to 30s)' },
    ],
  },
];

const WORKSPACE_PACKAGES = [
  { name: '@commandgarden/shared', desc: 'Connector schema (Zod), capability list and risk tiers, pipeline step definitions and splitting, protocol messages, audit events, expression engine, daemon HTTP client', distribution: 'bundled with CLI' },
  { name: '@commandgarden/daemon', desc: 'Fastify HTTP + WebSocket server, token/CSRF auth, connector registry, capability validation, sql.js audit store, WS relay, daemon-side transforms', distribution: 'bundled with CLI' },
  { name: '@commandgarden/cli', desc: 'Commander.js CLI (cg): run, list, inspect, validate, daemon/gui lifecycle, audit queries, config show/set/approve/revoke, extension setup', distribution: 'npm' },
  { name: '@commandgarden/chrome', desc: 'Chrome MV3 extension: service worker, WS client, content scripts, domain guard, pipeline execution, tab-group isolation, popup approvals', distribution: 'bundled with CLI' },
  { name: '@commandgarden/app', desc: 'Web GUI: Fastify app server + React SPA (Vite, Tailwind, DaisyUI)', distribution: 'bundled with CLI' },
];

export default function Architecture() {
  return (
    <div className="max-w-4xl mx-auto">
      <h2 className="font-display text-xl font-bold uppercase tracking-[0.06em] mb-1">Architecture</h2>
      <p className="text-sm opacity-60 mb-6">How commandGarden's components fit together. Ports shown are the defaults.</p>

      {/* Architecture diagram */}
      <div id="arch-diagram" className="border border-base-300 p-5 mb-8 overflow-x-auto scroll-mt-4">
        <svg viewBox="0 0 780 300" className="w-full text-base-content" style={{ minWidth: 620 }}>
          <defs>
            <marker id="arch-ah" viewBox="0 0 10 8" refX="10" refY="4" markerWidth="7" markerHeight="5" orient="auto">
              <path d="M0 0L10 4L0 8z" fill="currentColor" fillOpacity={0.5} />
            </marker>
            <marker id="arch-ah-rev" viewBox="0 0 10 8" refX="0" refY="4" markerWidth="7" markerHeight="5" orient="auto">
              <path d="M10 0L0 4L10 8z" fill="currentColor" fillOpacity={0.5} />
            </marker>
          </defs>

          {/* ── CLI Client ── */}
          <rect x={15} y={8} width={120} height={50} rx={3}
            fill="rgba(56,189,248,0.15)" stroke="rgba(56,189,248,0.6)" strokeWidth={1} />
          <text x={75} y={29} textAnchor="middle" fill="currentColor" fontSize={11} fontWeight={600}>CLI Client</text>
          <text x={75} y={44} textAnchor="middle" fill="currentColor" fontSize={9} opacity={0.6}
            fontFamily="ui-monospace,monospace">Node.js</text>

          {/* ── GUI ── */}
          <rect x={15} y={120} width={120} height={50} rx={3}
            fill="rgba(56,189,248,0.15)" stroke="rgba(56,189,248,0.6)" strokeWidth={1} />
          <text x={75} y={141} textAnchor="middle" fill="currentColor" fontSize={11} fontWeight={600}>GUI</text>
          <text x={75} y={156} textAnchor="middle" fill="currentColor" fontSize={9} opacity={0.6}
            fontFamily="ui-monospace,monospace">React SPA</text>

          {/* ── App Server ── */}
          <rect x={190} y={120} width={145} height={50} rx={3}
            fill="rgba(251,191,36,0.15)" stroke="rgba(251,191,36,0.6)" strokeWidth={1} />
          <text x={262} y={141} textAnchor="middle" fill="currentColor" fontSize={11} fontWeight={600}>App Server</text>
          <text x={262} y={156} textAnchor="middle" fill="currentColor" fontSize={9} opacity={0.6}
            fontFamily="ui-monospace,monospace">Fastify :9092</text>

          {/* ── Daemon (hub, larger) ── */}
          <rect x={395} y={10} width={160} height={84} rx={3}
            fill="rgba(251,191,36,0.15)" stroke="rgba(251,191,36,0.7)" strokeWidth={1.5} />
          <text x={475} y={38} textAnchor="middle" fill="currentColor" fontSize={13} fontWeight={700}>Daemon</text>
          <text x={475} y={56} textAnchor="middle" fill="currentColor" fontSize={9} opacity={0.6}
            fontFamily="ui-monospace,monospace">Fastify :9091</text>
          <text x={475} y={78} textAnchor="middle" fill="currentColor" fontSize={8} opacity={0.45}
            fontFamily="ui-monospace,monospace">auth · registry · audit</text>

          {/* ── Extension ── */}
          <rect x={615} y={20} width={150} height={60} rx={3}
            fill="rgba(52,211,153,0.15)" stroke="rgba(52,211,153,0.6)" strokeWidth={1} />
          <text x={690} y={44} textAnchor="middle" fill="currentColor" fontSize={11} fontWeight={600}>Extension</text>
          <text x={690} y={62} textAnchor="middle" fill="currentColor" fontSize={9} opacity={0.6}
            fontFamily="ui-monospace,monospace">Chrome MV3</text>

          {/* ── Browser Tab ── */}
          <rect x={630} y={200} width={130} height={50} rx={3}
            fill="rgba(167,139,250,0.15)" stroke="rgba(167,139,250,0.6)" strokeWidth={1} />
          <text x={695} y={221} textAnchor="middle" fill="currentColor" fontSize={11} fontWeight={600}>Browser Tab</text>
          <text x={695} y={237} textAnchor="middle" fill="currentColor" fontSize={9} opacity={0.6}
            fontFamily="ui-monospace,monospace">target page</text>

          {/* ── Data stores ── */}

          {/* App DB */}
          <rect x={195} y={240} width={100} height={36} rx={3}
            fill="currentColor" fillOpacity={0.08} stroke="currentColor" strokeOpacity={0.25} strokeWidth={1} />
          <text x={245} y={257} textAnchor="middle" fill="currentColor" fontSize={9} fontWeight={500} opacity={0.65}>App DB</text>
          <text x={245} y={269} textAnchor="middle" fill="currentColor" fontSize={8} opacity={0.45}
            fontFamily="ui-monospace,monospace">SQLite</text>

          {/* Audit Log */}
          <rect x={390} y={200} width={105} height={36} rx={3}
            fill="currentColor" fillOpacity={0.08} stroke="currentColor" strokeOpacity={0.25} strokeWidth={1} />
          <text x={442} y={217} textAnchor="middle" fill="currentColor" fontSize={9} fontWeight={500} opacity={0.65}>Audit Log</text>
          <text x={442} y={229} textAnchor="middle" fill="currentColor" fontSize={8} opacity={0.45}
            fontFamily="ui-monospace,monospace">SQLite</text>

          {/* Config */}
          <rect x={500} y={200} width={85} height={36} rx={3}
            fill="currentColor" fillOpacity={0.08} stroke="currentColor" strokeOpacity={0.25} strokeWidth={1} />
          <text x={542} y={217} textAnchor="middle" fill="currentColor" fontSize={9} fontWeight={500} opacity={0.65}>Config</text>
          <text x={542} y={229} textAnchor="middle" fill="currentColor" fontSize={8} opacity={0.45}
            fontFamily="ui-monospace,monospace">YAML</text>

          {/* Session Token */}
          <rect x={75} y={200} width={105} height={36} rx={3}
            fill="currentColor" fillOpacity={0.08} stroke="currentColor" strokeOpacity={0.25} strokeWidth={1} />
          <text x={127} y={217} textAnchor="middle" fill="currentColor" fontSize={9} fontWeight={500} opacity={0.65}>Session Token</text>
          <text x={127} y={229} textAnchor="middle" fill="currentColor" fontSize={8} opacity={0.45}
            fontFamily="ui-monospace,monospace">file</text>

          {/* ═══ Connection arrows ═══ */}

          {/* CLI → Daemon (direct HTTP) */}
          <line x1={137} y1={33} x2={393} y2={45}
            stroke="currentColor" strokeOpacity={0.35} markerEnd="url(#arch-ah)" />
          <text x={255} y={28} textAnchor="middle" fill="currentColor" fontSize={8} opacity={0.6}
            fontFamily="ui-monospace,monospace">HTTP :9091</text>

          {/* GUI → App Server */}
          <line x1={137} y1={145} x2={188} y2={145}
            stroke="currentColor" strokeOpacity={0.35} markerEnd="url(#arch-ah)" />

          {/* App Server → Daemon (proxy) */}
          <line x1={337} y1={138} x2={393} y2={78}
            stroke="currentColor" strokeOpacity={0.35} markerEnd="url(#arch-ah)" />
          <text x={354} y={97} textAnchor="middle" fill="currentColor" fontSize={8} opacity={0.6}
            fontFamily="ui-monospace,monospace">proxy</text>

          {/* Daemon ↔ Extension (WebSocket) */}
          <line x1={557} y1={50} x2={613} y2={50}
            stroke="currentColor" strokeOpacity={0.4} strokeWidth={1.5}
            markerEnd="url(#arch-ah)" markerStart="url(#arch-ah-rev)" />
          <text x={585} y={40} textAnchor="middle" fill="currentColor" fontSize={8} opacity={0.6}
            fontFamily="ui-monospace,monospace">WebSocket</text>

          {/* Extension → Browser Tab */}
          <line x1={695} y1={82} x2={695} y2={198}
            stroke="currentColor" strokeOpacity={0.35} markerEnd="url(#arch-ah)" />
          <text x={720} y={132} fill="currentColor" fontSize={8} opacity={0.55}
            fontFamily="ui-monospace,monospace">Content</text>
          <text x={720} y={144} fill="currentColor" fontSize={8} opacity={0.55}
            fontFamily="ui-monospace,monospace">Scripts</text>
          <text x={720} y={160} fill="currentColor" fontSize={8} opacity={0.55}
            fontFamily="ui-monospace,monospace">+ CDP</text>

          {/* App Server ↓ App DB (dashed) */}
          <line x1={245} y1={172} x2={245} y2={238}
            stroke="currentColor" strokeOpacity={0.2} strokeDasharray="3 2" />

          {/* Daemon ↓ Audit Log (dashed) */}
          <line x1={442} y1={96} x2={442} y2={198}
            stroke="currentColor" strokeOpacity={0.2} strokeDasharray="3 2" />

          {/* Daemon ↓ Config (dashed) */}
          <line x1={520} y1={96} x2={542} y2={198}
            stroke="currentColor" strokeOpacity={0.2} strokeDasharray="3 2" />

          {/* Session Token read by CLI + App Server (dashed) */}
          <line x1={75} y1={60} x2={110} y2={198}
            stroke="currentColor" strokeOpacity={0.18} strokeDasharray="3 2" />
          <line x1={200} y1={172} x2={155} y2={198}
            stroke="currentColor" strokeOpacity={0.18} strokeDasharray="3 2" />
        </svg>
      </div>

      {/* Components */}
      <h3 id="arch-components" className="font-display text-base font-semibold mb-3 scroll-mt-4">Components</h3>
      <div className="space-y-2 mb-8">
        {LAYERS.map((l) => (
          <div key={l.name} className="border border-base-300 p-4">
            <div className="flex items-center gap-3 flex-wrap mb-1">
              <span className="font-semibold">{l.name}</span>
              <Badge size="xs">{l.tech}</Badge>
              {l.port && <Badge variant="info" size="xs">{l.port}</Badge>}
              {l.pkg && <Badge variant="secondary" size="xs">{l.pkg}</Badge>}
            </div>
            <p className="text-sm opacity-60">{l.desc}</p>
          </div>
        ))}
      </div>

      {/* Data stores */}
      <h3 id="arch-stores" className="font-display text-base font-semibold mb-3 scroll-mt-4">Data Stores</h3>
      <div className="overflow-x-auto border border-base-300 mb-8">
        <table className="table table-sm w-full">
          <thead>
            <tr className="bg-base-200">
              <th>Store</th>
              <th>Format</th>
              <th>Path</th>
              <th>Purpose</th>
            </tr>
          </thead>
          <tbody>
            {DATA_STORES.map((s) => (
              <tr key={s.name} className="hover:bg-base-200">
                <td className="font-semibold text-sm">{s.name}</td>
                <td><Badge size="xs">{s.tech}</Badge></td>
                <td className="font-mono text-xs opacity-60">{s.path}</td>
                <td className="text-sm opacity-60">{s.desc}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Data flows */}
      <h3 id="arch-flows" className="font-display text-base font-semibold mb-3 scroll-mt-4">Data Flows</h3>
      <p className="text-sm opacity-60 mb-4">
        For a plain-language walkthrough of these same flows, see{' '}
        <Link to="/concepts" className="text-primary hover:underline inline-flex items-center gap-1">
          Concepts <ArrowRight className="w-3 h-3" />
        </Link>.
      </p>
      <div className="space-y-4 mb-8">
        {FLOWS.map((f) => (
          <SwimlaneDiagram key={f.title} flow={f} />
        ))}
      </div>

      {/* Security model */}
      <h3 id="arch-security" className="font-display text-base font-semibold mb-3 scroll-mt-4">Security Model</h3>
      <div className="border border-base-300 p-4 mb-8">
        <ul className="space-y-2">
          <li className="text-sm opacity-70"><span className="font-semibold opacity-100">Session token</span> — regenerated on every daemon start and stored at ~/.commandgarden/session-token (mode 0600). Every Daemon API call except GET /api/status and the /ws/extension upgrade requires an <span className="font-mono text-xs">Authorization: Bearer</span> header plus the <span className="font-mono text-xs">X-CommandGarden</span> CSRF header. The App Server's own routes do not check a token; they are protected only by the loopback bind below, and the App Server uses the token when it calls the Daemon.</li>
          <li className="text-sm opacity-70"><span className="font-semibold opacity-100">Domain guard</span> — a connector declares its domains in YAML. At load time the daemon skips connectors whose navigate, fetch, or cookie steps (or domain-shaped vars) use undeclared domains; at run time the extension rechecks navigate and fetch URLs, and the loaded tab, against that same list.</li>
          <li className="text-sm opacity-70"><span className="font-semibold opacity-100">Capability gating</span> — each step's required capabilities are inferred and must be declared, at load time and again in the extension before the step runs. Before a run, the daemon blocks any connector whose high-risk capabilities (default js_evaluate, cdp_attach, state_mutate, network_egress; configurable as security.highRiskCapabilities) are not all pre-approved for it in security.approvedHighRisk.</li>
          <li className="text-sm opacity-70"><span className="font-semibold opacity-100">Runtime approval</span> — separate from pre-approval: a step pauses mid-run only when its capability is listed in security.approvalRequired (empty by default), and connectors in security.autoApproveConnectors skip that pause. The request can be answered from the CLI, the GUI, or the extension popup; the first answer wins and a timeout counts as rejected.</li>
          <li className="text-sm opacity-70"><span className="font-semibold opacity-100">Extension origin</span> — the /ws/extension WebSocket checks the Origin header only when security.extensionId is set in config. Set it to your installed extension's ID so no other extension (or page) can relay pipelines.</li>
          <li className="text-sm opacity-70"><span className="font-semibold opacity-100">Audit-or-fail</span> — if writing the command.start audit event fails, POST /api/run returns 500 and the command does not run. Other audit writes are best-effort so a logging hiccup does not abort a run already in progress.</li>
          <li className="text-sm opacity-70"><span className="font-semibold opacity-100">No stored site credentials</span> — commandGarden reuses existing Chrome sessions. Site passwords are never handled, and cookie values live only in memory during a run. Data a connector returns may still be cached by GUI pages in the App DB, and the daemon's own session token is the one credential written to disk.</li>
          <li className="text-sm opacity-70"><span className="font-semibold opacity-100">Localhost only</span> — the App Server always binds 127.0.0.1; the Daemon binds 127.0.0.1 by default (daemon.host). Nothing listens on a network interface unless you change daemon.host yourself.</li>
          <li className="text-sm opacity-70"><span className="font-semibold opacity-100">Tab isolation</span> — runs execute in a collapsed tab group the extension owns, never in your active tab. A successful run closes its tabs; a failed run keeps them collapsed, and orphaned groups from a crashed session are swept on browser startup.</li>
        </ul>
      </div>

      {/* Workspace packages */}
      <h3 id="arch-packages" className="font-display text-base font-semibold mb-3 scroll-mt-4">Workspace Packages</h3>
      <div className="overflow-x-auto border border-base-300 mb-4">
        <table className="table table-sm w-full">
          <thead>
            <tr className="bg-base-200">
              <th>Package</th>
              <th>Description</th>
              <th>Distribution</th>
            </tr>
          </thead>
          <tbody>
            {WORKSPACE_PACKAGES.map((p) => (
              <tr key={p.name} className="hover:bg-base-200">
                <td className="font-mono text-sm font-semibold">{p.name}</td>
                <td className="text-sm opacity-60">{p.desc}</td>
                <td>
                  {p.distribution === 'npm'
                    ? <Badge variant="success" size="xs">npm</Badge>
                    : <Badge size="xs">{p.distribution}</Badge>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-sm opacity-60 mb-8">
        Built-in connectors are not a workspace package. They live as YAML in the repo-root{' '}
        <span className="font-mono text-xs">connectors/</span> directory and are copied into the daemon package at
        build time. Agent skills live in repo-root <span className="font-mono text-xs">skills/</span> and are bundled
        into the CLI and the GUI.
      </p>

      {/* Build order */}
      <h3 id="arch-build" className="font-display text-base font-semibold mb-3 scroll-mt-4">Build Order</h3>
      <div className="border border-base-300 p-4">
        <div className="flex flex-wrap items-center gap-2 font-mono text-sm">
          {['shared', 'daemon', 'cli', 'chrome', 'app'].map((pkg, i) => (
            <span key={pkg} className="flex items-center gap-2">
              <span className="px-2 py-1 border border-base-300 bg-base-200">{pkg}</span>
              {i < 4 && <span className="opacity-40">→</span>}
            </span>
          ))}
        </div>
        <p className="text-sm opacity-60 mt-2">Run <code className="font-mono text-xs bg-base-200 px-1 py-0.5">npm run build</code> from the commandGarden root to build all five workspace packages in dependency order. Requires Node.js 22, 24, or 26 (LTS); other major versions are refused at startup.</p>
      </div>
    </div>
  );
}
