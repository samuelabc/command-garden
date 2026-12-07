import { Server, Eye, Puzzle, Code2, ArrowRight, ShieldCheck, ShieldAlert, Lock, CheckCircle2 } from 'lucide-react';
import { Badge } from '../components/Badge';
import { SwimlaneDiagram, type FlowDef } from '../components/SwimlaneDiagram';
import { capabilityRows } from '../lib/capability-guide';

/* ─── tiny helpers ─────────────────────────────────────────── */

function SectionKicker({ children }: { children: React.ReactNode }) {
  return (
    <div className="font-mono text-[0.6rem] font-medium opacity-40 uppercase tracking-[0.12em] mb-2">
      {children}
    </div>
  );
}

function CodeBlock({ children }: { children: string }) {
  return (
    <pre className="bg-base-200 border border-base-300 p-4 overflow-x-auto text-sm font-mono leading-relaxed">
      <code>{children}</code>
    </pre>
  );
}

/* ─── section 1: capability & world model ───────────────────── */

const ZONES = [
  {
    icon: Server,
    title: 'Daemon',
    subtitle: 'outside the browser',
    access: 'Runs in Node.js on your machine. It never sees the page; it works on data the browser has already returned.',
    steps: ['transform', 'map / filter (after a transform)'],
    tone: 'border-amber-500/40 bg-amber-500/[0.04]',
  },
  {
    icon: Puzzle,
    title: 'Background worker',
    subtitle: 'no page contact',
    access: 'The extension service worker. It talks to Chrome APIs (tabs, cookies, debugger) but has no access to the page DOM.',
    steps: ['navigate', 'cookie', 'set / map / filter (before a transform)'],
    tone: 'border-sky-500/40 bg-sky-500/[0.04]',
  },
  {
    icon: Eye,
    title: 'ISOLATED content script',
    subtitle: 'DOM only',
    access: "Shares the live page DOM, but runs in an isolated JavaScript realm, so it cannot see the page's own variables or in-memory state.",
    steps: ['wait', 'extract', 'extract_tree', 'extract_html', 'click', 'click_all', 'type', 'fetch'],
    tone: 'border-emerald-500/40 bg-emerald-500/[0.04]',
  },
  {
    icon: Code2,
    title: 'MAIN page world',
    subtitle: 'full page access',
    access: 'Runs in the exact same JS realm as the website itself. Anything the page can do, this can do too. When a connector sets cdp: true, the same code runs through the Chrome debugger instead, which gets past strict page CSP.',
    steps: ['js_evaluate'],
    tone: 'border-red-500/40 bg-red-500/[0.04]',
  },
];

const RISK_VARIANT: Record<string, 'success' | 'warning' | 'error'> = {
  low: 'success',
  medium: 'warning',
  high: 'error',
};

/* ─── section 2: connector pipeline lifecycle ───────────────── */

const LIFECYCLE_FLOW: FlowDef = {
  title: 'What happens when you run a command',
  lanes: [
    { id: 'client', label: 'CLI / GUI', color: 'client' },
    { id: 'daemon', label: 'Daemon', color: 'daemon' },
    { id: 'extension', label: 'Extension', color: 'extension' },
    { id: 'browser', label: 'Browser Tab', color: 'browser' },
  ],
  steps: [
    { type: 'arrow', from: 'client', to: 'daemon', label: 'cg run site/name' },
    { type: 'action', lane: 'daemon', label: 'check token + CSRF header' },
    { type: 'action', lane: 'daemon', label: 'check connector + pre-approved high-risk caps' },
    { type: 'action', lane: 'daemon', label: 'audit: command.start (run blocked if this write fails)' },
    { type: 'arrow', from: 'daemon', to: 'extension', label: 'send the browser steps (WebSocket)' },
    { type: 'action', lane: 'extension', label: 'check declared capabilities + domains per step' },
    { type: 'arrow', from: 'extension', to: 'browser', label: 'run each step in a managed tab' },
    { type: 'arrow', from: 'browser', to: 'extension', label: 'page data' },
    { type: 'arrow', from: 'extension', to: 'daemon', label: 'structured rows + step timings' },
    { type: 'action', lane: 'daemon', label: 'run daemon steps (transform, then any map / filter after it)' },
    { type: 'action', lane: 'daemon', label: 'audit: command.success / command.error' },
    { type: 'arrow', from: 'daemon', to: 'client', label: 'table / JSON / CSV' },
  ],
};

/* ─── section 3: approval & risk-tiering workflow ───────────── */

const APPROVAL_FLOW: FlowDef = {
  title: 'When a step pauses to ask (runtime approval only)',
  lanes: [
    { id: 'client', label: 'CLI / GUI', color: 'client' },
    { id: 'daemon', label: 'Daemon', color: 'daemon' },
    { id: 'extension', label: 'Extension', color: 'extension' },
  ],
  steps: [
    { type: 'action', lane: 'extension', label: 'next step needs a capability listed in security.approvalRequired' },
    { type: 'arrow', from: 'extension', to: 'daemon', label: 'approval.request (WebSocket)' },
    { type: 'arrow', from: 'daemon', to: 'client', label: 'approval event (SSE)' },
    { type: 'action', lane: 'extension', label: 'same request also appears in the extension popup' },
    { type: 'arrow', from: 'client', to: 'daemon', label: 'POST /api/approval (yes / no)' },
    { type: 'arrow', from: 'extension', to: 'daemon', label: 'or answer in the popup (approval.response)' },
    { type: 'arrow', from: 'daemon', to: 'extension', label: 'approval.response (WebSocket)' },
    { type: 'action', lane: 'daemon', label: 'audit: approval.granted / approval.rejected' },
    { type: 'action', lane: 'extension', label: 'first answer wins: run the step, or abort the run' },
  ],
};

const RISK_TIERS = [
  { label: 'Low', variant: 'success', desc: 'Runs without asking. Still written to the audit log as part of the run.', icon: CheckCircle2 },
  { label: 'Medium', variant: 'warning', desc: 'Also runs without asking. The tier is a label for review, not a separate logging or prompting rule.', icon: ShieldCheck },
  { label: 'High', variant: 'error', desc: 'Blocked before anything runs unless that connector has been pre-approved for it. It only pauses mid-run if you also list it in security.approvalRequired.', icon: ShieldAlert },
] as const;

/* ─── page ─────────────────────────────────────────────────── */

export default function Concepts() {
  const rows = capabilityRows();
  return (
    <div className="max-w-4xl mx-auto pb-20">
      <h2 className="font-display text-xl font-bold uppercase tracking-[0.06em] mb-1">Concepts</h2>
      <p className="text-sm opacity-60 mb-10">
        Three ideas worth understanding before you dig deeper into commandGarden.
      </p>

      {/* ── 1. Capability & world model ─────────────────────── */}
      <section id="concepts-worlds" className="mb-16 scroll-mt-4">
        <SectionKicker>Not every step is equally trusted</SectionKicker>
        <h3 className="font-display text-base font-semibold mb-3">Capability &amp; world model</h3>
        <p className="text-sm opacity-70 max-w-[65ch] leading-relaxed mb-6">
          A connector's pipeline is a list of steps: <span className="font-mono text-xs">navigate</span>,{' '}
          <span className="font-mono text-xs">extract</span>, <span className="font-mono text-xs">click</span>, and so
          on. There are 16 step types. Each step needs zero or more of the 10 capabilities below, and each capability
          carries a risk tier. Where a step runs depends on what it has to touch: the daemon, the extension's
          background worker, a content script in the page, or the page's own JavaScript realm.
        </p>

        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3 mb-4">
          {ZONES.map((z, i) => (
            <div key={z.title} className="relative">
              <div className={`border p-4 h-full ${z.tone}`}>
                <div className="flex items-center gap-2 mb-2">
                  <z.icon className="w-4 h-4 opacity-50" />
                  <span className="font-display font-semibold text-sm">{z.title}</span>
                </div>
                <Badge size="xs" className="mb-2">{z.subtitle}</Badge>
                <p className="text-xs opacity-60 leading-relaxed mb-3">{z.access}</p>
                <div className="flex flex-wrap gap-1.5">
                  {z.steps.map((s) => (
                    <span key={s} className="font-mono text-[0.65rem] px-1.5 py-0.5 bg-base-200 border border-base-300">
                      {s}
                    </span>
                  ))}
                </div>
              </div>
              {i < ZONES.length - 1 && (
                <ArrowRight className="hidden md:block w-4 h-4 opacity-30 absolute top-1/2 -right-2 -translate-y-1/2 translate-x-1/2 z-10" />
              )}
            </div>
          ))}
        </div>
        <p className="text-xs opacity-40 mb-8">
          Among the three browser zones, page access grows left to right. The daemon sits outside that ladder: it can
          reshape returned data, but it cannot reach into a page. The <span className="font-mono">intercept</span> step
          is deprecated and fails if a connector still uses it. <span className="font-mono">map</span>,{' '}
          <span className="font-mono">filter</span>, and <span className="font-mono">set</span> need no capability of
          their own.
        </p>

        <div className="overflow-x-auto border border-base-300">
          <table className="table table-sm w-full">
            <thead>
              <tr className="bg-base-200">
                <th>Capability</th>
                <th>Runs in</th>
                <th>Risk</th>
                <th>What it does</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.cap}>
                  <td className="font-mono text-xs font-semibold">{r.cap}</td>
                  <td className="text-xs opacity-60">{r.runsIn}</td>
                  <td><Badge variant={RISK_VARIANT[r.risk]} size="xs">{r.risk}</Badge></td>
                  <td className="text-sm opacity-70">{r.description}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="text-xs opacity-40 mt-2">
          Capability names and risk levels on this page are imported from{' '}
          <span className="font-mono">@commandgarden/shared</span>, the same list the daemon validates connectors
          against. Two capabilities are not steps of their own: <span className="font-mono">state_mutate</span> is
          added to a non-GET/HEAD <span className="font-mono">fetch</span>, and{' '}
          <span className="font-mono">network_egress</span> and <span className="font-mono">cdp_attach</span> qualify
          how a <span className="font-mono">js_evaluate</span> step is allowed to run.
        </p>
      </section>

      {/* ── 2. Connector pipeline lifecycle ─────────────────── */}
      <section id="concepts-lifecycle" className="mb-16 scroll-mt-4">
        <SectionKicker>From command to structured data</SectionKicker>
        <h3 className="font-display text-base font-semibold mb-3">Connector pipeline lifecycle</h3>
        <p className="text-sm opacity-70 max-w-[65ch] leading-relaxed mb-6">
          A connector is a YAML file describing a pipeline. Running it walks the same hops every time, whether you
          typed the command, clicked Run in the GUI, or an AI agent ran it for you. If the extension is not connected,
          the daemon answers 503 and nothing runs. The browser steps and the daemon steps are split at the first{' '}
          <span className="font-mono text-xs">transform</span> step: everything before it runs in the browser,
          everything from it onward runs in the daemon.
        </p>

        <div className="grid grid-cols-1 lg:grid-cols-[1.3fr_1fr] gap-4 mb-2">
          <SwimlaneDiagram flow={LIFECYCLE_FLOW} />
          <div>
            <h4 className="font-semibold text-sm mb-3">A minimal connector pipeline</h4>
            <CodeBlock>{`pipeline:
  - step: navigate
    url: "https://example.com/tickets"
  - step: wait
    selector: ".ticket-row"
  - step: extract
    selector: ".ticket-row"
    fields:
      id: ".ticket-id"
      title: ".ticket-title"`}</CodeBlock>
            <p className="text-xs opacity-50 mt-2">
              Each <span className="font-mono">step</span> above maps to one hop in the diagram: navigate opens the
              tab, wait confirms it loaded, extract reads structured rows back out. Runs happen in a tab group the
              extension creates collapsed, so a run does not steal focus. A successful run closes its tabs; a failed
              run keeps them, collapsed, so you can sign in or see what went wrong.
            </p>
          </div>
        </div>
      </section>

      {/* ── 3. Approval & risk-tiering workflow ─────────────── */}
      <section id="concepts-approval" className="scroll-mt-4">
        <SectionKicker>Not everything runs unattended</SectionKicker>
        <h3 className="font-display text-base font-semibold mb-3">Approval &amp; risk-tiering workflow</h3>
        <p className="text-sm opacity-70 max-w-[65ch] leading-relaxed mb-6">
          Risk tiers on their own do not pause anything. Two separate gates do the actual work, and they are easy to
          confuse, so they are spelled out separately below.
        </p>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-8">
          {RISK_TIERS.map((t, i) => (
            <div key={t.label} className="relative">
              <div className="border border-base-300 p-4 h-full">
                <div className="flex items-center gap-2 mb-2">
                  <t.icon className="w-4 h-4 opacity-50" />
                  <Badge variant={t.variant} size="xs">{t.label}</Badge>
                </div>
                <p className="text-xs opacity-60 leading-relaxed">{t.desc}</p>
              </div>
              {i < RISK_TIERS.length - 1 && (
                <ArrowRight className="hidden sm:block w-4 h-4 opacity-30 absolute top-1/2 -right-2 -translate-y-1/2 translate-x-1/2 z-10" />
              )}
            </div>
          ))}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 mb-8">
          <div className="border border-base-300 p-4">
            <h4 className="font-semibold text-sm mb-2">Gate 1: pre-approval (blocking)</h4>
            <p className="text-xs opacity-60 leading-relaxed mb-3">
              Before a run starts, the daemon intersects the connector's declared capabilities with{' '}
              <span className="font-mono">security.highRiskCapabilities</span> (by default the four high-risk
              capabilities above). Every capability in that intersection must already be recorded in{' '}
              <span className="font-mono">security.approvedHighRisk</span> for that connector. If any is missing, the
              run is denied, an <span className="font-mono">command.denied</span> audit event is written, and the
              extension is never contacted.
            </p>
            <CodeBlock>{`cg config approve jira/my-tickets js_evaluate network_egress`}</CodeBlock>
            <p className="text-xs opacity-50 mt-2">
              Approving from the GUI's connector list does the same thing, for exactly the high-risk capabilities the
              connector declares today. <span className="font-mono">cg config revoke</span> removes them again.
            </p>
          </div>
          <div className="border border-base-300 p-4">
            <h4 className="font-semibold text-sm mb-2">Gate 2: runtime step approval (opt-in)</h4>
            <p className="text-xs opacity-60 leading-relaxed">
              A step only pauses mid-run when its capability is listed in{' '}
              <span className="font-mono">security.approvalRequired</span>. That list is empty by default, so most
              installs never see a runtime prompt. Connectors listed in{' '}
              <span className="font-mono">security.autoApproveConnectors</span> skip this gate. Answer in the CLI, in
              the GUI, or in the extension popup; whichever answers first wins, and no answer within{' '}
              <span className="font-mono">security.approvalTimeoutMs</span> (default 120 seconds) counts as a no.
              Enum fan-out runs (<span className="font-mono">--region all</span>) cannot be combined with this gate.
            </p>
          </div>
        </div>

        <SwimlaneDiagram flow={APPROVAL_FLOW} />

        <div className="mt-6 border border-primary/20 bg-primary/[0.03] p-4 flex items-center gap-3">
          <Lock className="w-4 h-4 text-primary shrink-0" />
          <p className="text-sm opacity-70">
            Site passwords and cookies are never stored to make this work: runs reuse the Chrome session you are
            already signed in with, and cookie values stay in memory for that run. Approval only decides whether a
            step may run. The one credential on disk is the daemon's own session token, regenerated on every daemon
            start.
          </p>
        </div>
      </section>
    </div>
  );
}
