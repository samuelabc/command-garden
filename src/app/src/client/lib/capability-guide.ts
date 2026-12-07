import { CAPABILITIES, CAPABILITY_RISK, type Capability, type RiskLevel } from '@commandgarden/shared/capabilities';

/**
 * Plain-language guide to every capability, keyed by the shared capability
 * list. This is a `Record<Capability, …>`, so adding a capability in
 * `@commandgarden/shared` without documenting it here is a compile error —
 * the Concepts page cannot silently drift out of date again.
 */
export const CAPABILITY_GUIDE: Record<Capability, { runsIn: string; description: string }> = {
  navigate: {
    runsIn: 'Background worker',
    description: 'Open a URL in the tab the extension manages for the run, and wait for it to load.',
  },
  cookie_read: {
    runsIn: 'Background worker',
    description: "Read the browser's existing cookies for a declared domain. Values stay in memory for the run; they are not saved to disk.",
  },
  dom_read: {
    runsIn: 'ISOLATED content script',
    description: 'Read text, structure, or HTML out of the page. Never modifies anything.',
  },
  dom_write: {
    runsIn: 'ISOLATED content script',
    description: 'Click, click-all, and type into page elements.',
  },
  network_fetch: {
    runsIn: 'ISOLATED content script',
    description: "Make an HTTP request from the page's context, using the session you are already signed in with. The URL is checked against the connector's declared domains.",
  },
  js_evaluate: {
    runsIn: 'MAIN page world',
    description: "Run JavaScript in the page's own realm (via CDP when the connector sets cdp: true). The escape hatch for sites with no simpler path, and the least constrained capability.",
  },
  cdp_attach: {
    runsIn: 'Background worker',
    description: 'Attach the Chrome debugger to the tab to capture network responses and to run js_evaluate past strict page CSP. Only used when a connector sets cdp: true.',
  },
  daemon_transform: {
    runsIn: 'Daemon',
    description: 'Run a named transform (for example HTML to Markdown) in the daemon, on data the browser already returned. Never touches the page.',
  },
  state_mutate: {
    runsIn: 'ISOLATED content script',
    description: 'Added automatically to a fetch step that uses a method other than GET or HEAD, because that request may change something on the server.',
  },
  network_egress: {
    runsIn: 'MAIN page world',
    description: 'Marks js_evaluate code that makes its own network calls. While it runs, the tab\'s traffic is restricted to the connector\'s declared domains.',
  },
};

export interface CapabilityRow {
  cap: Capability;
  runsIn: string;
  risk: RiskLevel;
  description: string;
}

export function capabilityRows(): CapabilityRow[] {
  return CAPABILITIES.map((cap) => ({
    cap,
    runsIn: CAPABILITY_GUIDE[cap].runsIn,
    risk: CAPABILITY_RISK[cap],
    description: CAPABILITY_GUIDE[cap].description,
  }));
}
