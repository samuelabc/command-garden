// src/background/chrome-adapter.ts
import type { PipelineStep } from '@commandgarden/shared';
import type { ChromeAdapter } from '../pipeline/runner.js';
import { createDomRequest, type DomResponse } from '../messages.js';
import { buildEgressRules, MIN_RULE_ID } from './egress-rules.js';
import {
  buildCgGroupTitle,
  CG_GROUP_COLOR,
  CG_GROUP_REGISTRY_KEY,
  parseCgGroupRegistry,
  removeCgGroupEntry,
  upsertCgGroupEntry,
  type CgGroupRegistryEntry,
} from './tab-groups.js';
import { buildAllowlist, isUrlAllowed } from '../domain-guard.js';

export interface AdapterOptions {
  useCdp?: boolean;
  /** e.g. `jira/my-tickets` — used to title the run's tab group. */
  connectorKey?: string;
}

export class RealChromeAdapter implements ChromeAdapter {
  private tabId: number | null = null;
  private targetOrigin: string | null = null;
  private debuggerAttached = false;
  private readonly useCdp: boolean;
  private readonly connectorKey?: string;

  // Tab-group isolation: every tab this run touches lives in one cg-owned
  // group in the user's current window, created collapsed and never
  // activated, so automation never mixes with (or steals focus from) the
  // user's own tabs and groups.
  private groupId: number | null = null;
  private groupCreatedAt: number | null = null;
  private managedTabIds = new Set<number>();
  private tabCreatedHandler: ((tab: chrome.tabs.Tab) => void) | null = null;
  private tabRemovedHandler: ((tabId: number) => void) | null = null;

  constructor(options?: AdapterOptions) {
    this.useCdp = options?.useCdp ?? false;
    this.connectorKey = options?.connectorKey;
  }
  private cdpEventHandler: ((
    source: chrome.debugger.Debuggee,
    method: string,
    params?: object,
  ) => void) | null = null;

  async navigateTab(url: string): Promise<number> {
    try { this.targetOrigin = new URL(url).origin; } catch { this.targetOrigin = null; }
    const tabId = await this.ensureManagedTab();
    if (this.useCdp) await this.attachDebugger(tabId);
    // Expand the group while the new document loads: a page that loads
    // inside a collapsed group can be frozen before the anti-freeze lock
    // (injected by waitForTabLoad) ever runs. waitForTabLoad re-collapses
    // once the lock is held. The tab itself is still never activated.
    if (this.groupId !== null) {
      await chrome.tabGroups.update(this.groupId, { collapsed: false }).catch(() => {});
    }
    // Never `active: true`: the run stays in its group and the user's
    // focused tab is left exactly where it was.
    await chrome.tabs.update(tabId, { url });
    return tabId;
  }

  /**
   * Return the run's primary tab, creating it (grouped) on first use and
   * repairing it on later navigations: recreated if the user closed it,
   * re-grouped if the user dragged it out of the cg group. If the user
   * expanded the group or activated the tab themselves we don't fight
   * them — grouping is repaired, collapsed/focus state is not.
   */
  private async ensureManagedTab(): Promise<number> {
    if (this.tabId !== null) {
      try {
        const tab = await chrome.tabs.get(this.tabId);
        if (tab.groupId !== this.groupId) {
          await this.groupTab(this.tabId, tab.windowId);
        }
        return this.tabId;
      } catch {
        // Tab is gone (user closed it mid-run, or the window went away).
        this.managedTabIds.delete(this.tabId);
        this.tabId = null;
      }
    }

    const windowId = await this.resolveTargetWindowId();
    const tab = await chrome.tabs.create({ url: 'about:blank', active: false, windowId });
    // An id-less tab is rare but real (e.g. devtools windows). Left as
    // undefined it flows into every later chrome.* call as a bad number.
    if (typeof tab.id !== 'number') throw new Error('Could not open a tab for this connector');
    this.tabId = tab.id;
    this.managedTabIds.add(tab.id);
    // A background tab is a Memory Saver candidate; being discarded
    // mid-run would silently swap the page for a frozen snapshot.
    await chrome.tabs.update(tab.id, { autoDiscardable: false }).catch(() => {});
    this.registerTabListeners();
    await this.groupTab(tab.id, windowId);
    return tab.id;
  }

  private async resolveTargetWindowId(): Promise<number> {
    try {
      const win = await chrome.windows.getLastFocused({ windowTypes: ['normal'] });
      if (typeof win?.id === 'number') return win.id;
    } catch { /* fall through to creating a window */ }
    // No normal window exists (e.g. only a devtools window). Create one
    // unfocused rather than failing the run or stealing focus.
    const win = await chrome.windows.create({ focused: false });
    if (typeof win?.id !== 'number') throw new Error('Could not open a window for this connector');
    return win.id;
  }

  /**
   * Put a tab into the run's group, creating (and titling/collapsing) the
   * group when there isn't a live one. A stale groupId — the group
   * dissolved after its last tab left — falls back to a fresh group.
   */
  private async groupTab(tabId: number, windowId: number): Promise<void> {
    if (this.groupId !== null) {
      try {
        await chrome.tabs.group({ tabIds: tabId, groupId: this.groupId });
        return;
      } catch {
        this.groupId = null;
      }
    }
    this.groupId = await chrome.tabs.group({
      tabIds: tabId,
      createProperties: { windowId },
    });
    this.groupCreatedAt = Date.now();
    // Deliberately not collapsed yet: collapsing happens in
    // waitForTabLoad once the anti-freeze lock is held (see navigateTab).
    await chrome.tabGroups.update(this.groupId, {
      title: buildCgGroupTitle(this.connectorKey),
      color: CG_GROUP_COLOR,
    });
    await this.persistRegistryEntry('running');
  }

  /**
   * Containment: tabs the page itself opens (SSO popups, target=_blank)
   * inherit the managed tab as opener — adopt them into the cg group so
   * nothing a run spawns lands loose in the user's window. Listeners are
   * registered for the life of the run and removed in cleanup().
   */
  private registerTabListeners(): void {
    if (this.tabCreatedHandler) return;
    this.tabCreatedHandler = (tab: chrome.tabs.Tab) => {
      if (typeof tab.id !== 'number' || tab.id === this.tabId) return;
      if (this.groupId === null) return;
      const tabId = tab.id;
      const groupId = this.groupId;
      void (async () => {
        // The onCreated Tab snapshot does not always carry openerTabId
        // (observed in real Chrome for extension-created tabs); re-fetch
        // before deciding this tab is not one of ours.
        let openerTabId = tab.openerTabId;
        if (typeof openerTabId !== 'number') {
          try { openerTabId = (await chrome.tabs.get(tabId)).openerTabId; } catch { return; }
        }
        if (typeof openerTabId !== 'number' || !this.managedTabIds.has(openerTabId)) return;
        this.managedTabIds.add(tabId);
        chrome.tabs.group({ tabIds: tabId, groupId }).catch(() => {
          // Popup may already be closed; nothing to contain.
          this.managedTabIds.delete(tabId);
        });
      })();
    };
    this.tabRemovedHandler = (tabId: number) => {
      this.managedTabIds.delete(tabId);
      if (tabId === this.tabId) this.tabId = null;
    };
    chrome.tabs.onCreated.addListener(this.tabCreatedHandler);
    chrome.tabs.onRemoved.addListener(this.tabRemovedHandler);
  }

  private unregisterTabListeners(): void {
    if (this.tabCreatedHandler) {
      chrome.tabs.onCreated.removeListener(this.tabCreatedHandler);
      this.tabCreatedHandler = null;
    }
    if (this.tabRemovedHandler) {
      chrome.tabs.onRemoved.removeListener(this.tabRemovedHandler);
      this.tabRemovedHandler = null;
    }
  }

  /** Read-modify-write the cg group registry; storage failures never fail a run. */
  private async persistRegistryEntry(state: CgGroupRegistryEntry['state']): Promise<void> {
    if (this.groupId === null) return;
    try {
      const stored = await chrome.storage.local.get(CG_GROUP_REGISTRY_KEY);
      const entries = parseCgGroupRegistry(stored[CG_GROUP_REGISTRY_KEY]);
      const next = upsertCgGroupEntry(entries, {
        groupId: this.groupId,
        tabIds: [...this.managedTabIds],
        connectorKey: this.connectorKey ?? '',
        createdAt: this.groupCreatedAt ?? Date.now(),
        state,
      });
      await chrome.storage.local.set({ [CG_GROUP_REGISTRY_KEY]: next });
    } catch { /* registry is bookkeeping for the startup sweep only */ }
  }

  private async dropRegistryEntry(): Promise<void> {
    if (this.groupId === null) return;
    try {
      const stored = await chrome.storage.local.get(CG_GROUP_REGISTRY_KEY);
      const entries = parseCgGroupRegistry(stored[CG_GROUP_REGISTRY_KEY]);
      const next = removeCgGroupEntry(entries, this.groupId);
      if (next.length !== entries.length) {
        await chrome.storage.local.set({ [CG_GROUP_REGISTRY_KEY]: next });
      }
    } catch { /* see persistRegistryEntry */ }
  }

  /**
   * Chrome freezes tabs in collapsed tab groups (verified empirically:
   * a collapsed-group tab is `frozen: true` within ~90s, its timers and
   * scripting injections stall until a periodic thaw, and a 3s
   * setTimeout took 247s). A page holding a Web Lock is not
   * freeze-eligible, so hold one for the life of each loaded document.
   * The lock releases automatically on navigation, and waitForTabLoad
   * re-injects after every load. Best-effort: insecure contexts have no
   * Web Locks API, and some pages cannot be scripted at all.
   */
  private async injectAntiFreezeLock(tabId: number): Promise<void> {
    try {
      // Raced against a timeout: scripting into an already-frozen page
      // never settles, and waitForTabLoad must not hang on this guard.
      const injection = chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN',
        func: () => {
          const nav = navigator as unknown as {
            locks?: { request(name: string, callback: () => Promise<never>): Promise<unknown> };
          };
          if (!nav.locks) return 'unsupported';
          const holder = globalThis as Record<string, unknown>;
          if (holder.__cgAntiFreezeLock) return 'already-held';
          holder.__cgAntiFreezeLock = true;
          nav.locks.request('__cg_automation__', () => new Promise<never>(() => {}));
          return 'held';
        },
      });
      await Promise.race([
        injection,
        new Promise((resolve) => setTimeout(resolve, 3000)),
      ]);
    } catch { /* page cannot be scripted (e.g. chrome://) — run continues unguarded */ }
  }

  async waitForTabLoad(tabId: number, allowedDomains: string[]): Promise<void> {
    const deadline = Date.now() + 60000;
    const allowlist = buildAllowlist(allowedDomains);
    while (Date.now() < deadline) {
      const tab = await chrome.tabs.get(tabId);
      const onTarget = tab.url ? isUrlAllowed(tab.url, allowlist) : false;
      if (tab.status === 'complete' && onTarget) {
        // Redirects may land on a different declared domain. Track the final
        // origin so CDP can find the service worker that actually owns the page.
        try { this.targetOrigin = new URL(tab.url!).origin; } catch { this.targetOrigin = null; }
        await this.injectAntiFreezeLock(tabId);
        // Lock held (or best-effort attempted): now the group can safely
        // collapse for the rest of the run.
        if (this.groupId !== null) {
          await chrome.tabGroups.update(this.groupId, { collapsed: true }).catch(() => {});
        }
        if (this.useCdp) await this.attachToServiceWorker();
        return;
      }
      await new Promise(r => setTimeout(r, 500));
    }
    throw new Error('Tab load timed out — if SSO login is required, log in and retry');
  }

  private async attachDebugger(tabId: number): Promise<void> {
    if (this.debuggerAttached) return;
    try {
      await chrome.debugger.attach({ tabId }, '1.3');
      this.debuggerAttached = true;
      await chrome.debugger.sendCommand({ tabId }, 'Network.enable');
      // Fetch.enable intercepts at the network stack level — captures
      // requests even when a Service Worker mediates them.
      await chrome.debugger.sendCommand({ tabId }, 'Fetch.enable', {
        patterns: [
          { urlPattern: '*graphql*', requestStage: 'Response' },
          { urlPattern: '*_apis/*', requestStage: 'Response' },
        ],
      }).catch(() => {});
      this.startCapture(tabId);
    } catch (_e) {
      // Debugger may fail (e.g. another debugger attached, or user dismissed).
      // Fall back to running without CDP — window.fetch interception may
      // miss Service Worker-handled requests.
      this.debuggerAttached = false;
    }
  }

  /**
   * Find and attach to the Service Worker target for the target origin.
   * SW network events are on a separate CDP target — the tab's Network
   * domain doesn't see them. Must be called AFTER the page has loaded
   * (so the SW is registered).
   */
  private async attachToServiceWorker(): Promise<void> {
    if (!this.targetOrigin) return;
    try {
      const targets = await chrome.debugger.getTargets();
      const swTarget = targets.find(t =>
        t.type === 'service_worker' && t.url.startsWith(this.targetOrigin!),
      );
      if (!swTarget?.id) return;

      await chrome.debugger.attach({ targetId: swTarget.id }, '1.3');
      await chrome.debugger.sendCommand({ targetId: swTarget.id }, 'Network.enable');
      // Also enable Fetch domain on SW target
      await chrome.debugger.sendCommand({ targetId: swTarget.id }, 'Fetch.enable', {
        patterns: [
          { urlPattern: '*graphql*', requestStage: 'Response' },
          { urlPattern: '*_apis/*', requestStage: 'Response' },
        ],
      }).catch(() => {});

      const captureTabId = this.tabId;
      const swId = swTarget.id;
      const swDebuggee = { targetId: swId };
      const handler = (source: chrome.debugger.Debuggee, method: string, params?: object) => {
        if (!('targetId' in source) || source.targetId !== swId) return;
        if (!captureTabId) return;

        if (method === 'Fetch.requestPaused') {
          const p = params as { requestId: string };
          this.handleGraphqlResponse(swDebuggee, captureTabId, p.requestId, true);
          return;
        }

        if (method === 'Network.responseReceived') {
          const p = params as { requestId: string; response: { url: string } };
          if (!p.response.url.includes('graphql')) return;
          this.handleGraphqlResponse(swDebuggee, captureTabId, p.requestId, false);
        }
      };

      const origHandler = this.cdpEventHandler;
      this.cdpEventHandler = (source, method, params) => {
        if (origHandler) origHandler(source, method, params);
        handler(source, method, params);
      };
      if (origHandler) chrome.debugger.onEvent.removeListener(origHandler);
      chrome.debugger.onEvent.addListener(this.cdpEventHandler);

      this._swTargetId = swTarget.id;
    } catch (_e) {
      // SW may not be available — fall back silently
    }
  }

  private _swTargetId: string | null = null;

  /** Inject an ADO API response body into the page's globalThis.__cdpCapture array.
   *  Used by ado/git-commits and similar connectors that need CDP-intercepted data. */
  private injectCdpCapture(tabId: number, body: string): void {
    chrome.scripting.executeScript({
      target: { tabId }, world: 'MAIN', args: [body],
      func: (data: string) => {
        if (!(globalThis as Record<string, unknown>).__cdpCapture) (globalThis as Record<string, unknown>).__cdpCapture = [];
        ((globalThis as Record<string, unknown>).__cdpCapture as string[]).push(data);
      },
    });
  }

  /** Inject a getSchedule response body into the page's globalThis.__rfb array. */
  private injectRfb(tabId: number, body: string): void {
    chrome.scripting.executeScript({
      target: { tabId }, world: 'MAIN', args: [body],
      func: (data: string) => {
        if (!(globalThis as Record<string, unknown>).__rfb) (globalThis as Record<string, unknown>).__rfb = [];
        ((globalThis as Record<string, unknown>).__rfb as Array<{ req: string; body: string }>).push({ req: '', body: data });
      },
    });
  }

  /**
   * Handle a CDP graphql response: decode, check for getSchedule, inject into __rfb.
   * For Fetch domain responses, also calls Fetch.continueRequest in .finally().
   */
  private handleGraphqlResponse(
    debuggee: chrome.debugger.Debuggee,
    tabId: number,
    requestId: string,
    isFetchDomain: boolean,
  ): void {
    const cmd = isFetchDomain ? 'Fetch.getResponseBody' : 'Network.getResponseBody';
    chrome.debugger.sendCommand(debuggee, cmd, { requestId }).then((result) => {
      const raw = result as { body: string; base64Encoded: boolean };
      const body = isFetchDomain && raw.base64Encoded ? atob(raw.body) : (raw.body || '');
      // Inject getSchedule responses into __rfb (room-availability / outlook)
      if (body.includes('getSchedule') && body.includes('availabilityView')) {
        this.injectRfb(tabId, body);
      }
      // Inject ADO API responses into __cdpCapture (git-commits / work items)
      if (body.includes('commitId') || body.includes('pushId') || body.includes('workItems')) {
        this.injectCdpCapture(tabId, body);
      }
    }).catch(() => {}).finally(() => {
      if (isFetchDomain) {
        chrome.debugger.sendCommand(debuggee, 'Fetch.continueRequest', { requestId }).catch(() => {});
      }
    });
  }

  /**
   * Primary capture via Fetch.requestPaused (intercepts at network stack level,
   * works across SW boundaries). Falls back to Network.responseReceived.
   */
  private startCapture(tabId: number): void {
    this.cdpEventHandler = (source, method, params) => {
      if (source.tabId !== tabId) return;

      // ── Fetch.requestPaused — primary capture path ──
      if (method === 'Fetch.requestPaused') {
        const p = params as { requestId: string };
        this.handleGraphqlResponse({ tabId }, tabId, p.requestId, true);
        return;
      }

      // ── Network.responseReceived — fallback capture path ──
      if (method === 'Network.responseReceived') {
        const p = params as { requestId: string; response: { url: string } };
        if (!p.response.url.includes('graphql')) return;
        this.handleGraphqlResponse({ tabId }, tabId, p.requestId, false);
      }
    };
    chrome.debugger.onEvent.addListener(this.cdpEventHandler);
  }

  async executeInContent(tabId: number, step: PipelineStep): Promise<unknown> {
    // Inject content script if not already injected
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content-script.js'],
    });

    const action = step.step as 'wait' | 'extract' | 'extract_tree' | 'extract_html' | 'click' | 'click_all' | 'type' | 'fetch';
    const req = createDomRequest(action, step as unknown as Record<string, unknown>);
    const response = await chrome.tabs.sendMessage(tabId, req) as DomResponse;
    if (!response.ok) throw new Error(response.error ?? 'Content script error');
    return response.data;
  }

  /**
   * Run eval.js code via CDP Runtime.evaluate — bypasses CSP because it
   * executes at the debugger level (like typing in DevTools console).
   * Required for sites like ADO that use strict-dynamic CSP with nonces,
   * which blocks new AsyncFunction() / eval() from chrome.scripting.
   */
  private async evaluateViaCdp(tabId: number, code: string): Promise<unknown> {
    // Wrap in async IIFE so eval.js `return` statements work correctly.
    // Race against a 90s timeout since Runtime.evaluate with awaitPromise
    // will wait indefinitely otherwise.
    const expression = `
      Promise.race([
        (async () => { ${code} })(),
        new Promise((_, rej) => setTimeout(() => rej(new Error('js_evaluate timed out (90s)')), 90000))
      ])
    `;
    const result = await chrome.debugger.sendCommand(
      { tabId }, 'Runtime.evaluate',
      { expression, awaitPromise: true, returnByValue: true },
    );
    const r = result as {
      result?: { type: string; value?: unknown; description?: string };
      exceptionDetails?: { text: string; exception?: { description?: string } };
    };
    if (r.exceptionDetails) {
      const errMsg = r.exceptionDetails.exception?.description || r.exceptionDetails.text;
      throw new Error(errMsg);
    }
    return r.result?.value;
  }

  async evaluateInPage(tabId: number, code: string): Promise<unknown> {
    // When the debugger is attached, use CDP Runtime.evaluate to bypass
    // the page's CSP (ADO's strict-dynamic CSP blocks AsyncFunction).
    if (this.debuggerAttached) {
      return this.evaluateViaCdp(tabId, code);
    }

    const nonce = '__cg_' + Math.random().toString(36).slice(2);
    // Step 1: inject the async code; it stores result on globalThis when done.
    // try-catch inside the func ensures CSP rejections (which throw
    // synchronously from the AsyncFunction constructor) are captured
    // as {ok:false} instead of leaving the nonce stuck at {pending:true}.
    await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      args: [code, nonce],
      func: (codeStr: string, key: string) => {
        (globalThis as Record<string, unknown>)[key] = { pending: true };
        try {
          const AsyncFunction = Object.getPrototypeOf(async function(){}).constructor;
          new AsyncFunction(codeStr)().then(
            (r: unknown) => { (globalThis as Record<string, unknown>)[key] = { ok: true, result: r }; },
            (e: Error) => { (globalThis as Record<string, unknown>)[key] = { ok: false, error: e.message || String(e) }; },
          );
        } catch (syncErr: unknown) {
          // CSP or other sync error creating/invoking the AsyncFunction
          const msg = syncErr instanceof Error ? syncErr.message : String(syncErr);
          (globalThis as Record<string, unknown>)[key] = { ok: false, error: '[sync] ' + msg };
        }
      },
    });
    // Step 2: poll for the result (long timeout for SSO/MFA flows and multi-room checks)
    const deadline = Date.now() + 280000;
    while (Date.now() < deadline) {
      const [poll] = await chrome.scripting.executeScript({
        target: { tabId },
        world: 'MAIN',
        args: [nonce],
        func: (key: string) => (globalThis as Record<string, unknown>)[key],
      });
      const val = poll?.result as { pending?: boolean; ok?: boolean; result?: unknown; error?: string } | undefined;
      if (val && !val.pending) {
        // Cleanup
        await chrome.scripting.executeScript({
          target: { tabId }, world: 'MAIN', args: [nonce],
          func: (key: string) => { delete (globalThis as Record<string, unknown>)[key]; },
        });
        if (val.ok) return val.result;
        throw new Error(val.error ?? 'js_evaluate failed');
      }
      await new Promise(r => setTimeout(r, 200));
    }
    throw new Error('js_evaluate timed out (90s)');
  }

  async getCookies(domain: string): Promise<Record<string, string>> {
    const cookies = await chrome.cookies.getAll({ domain });
    const result: Record<string, string> = {};
    for (const c of cookies) result[c.name] = c.value;
    return result;
  }

  private egressRuleIds: number[] = [];
  // Rule IDs must be unique among the session rules currently installed, and
  // those outlive this service worker. The worker clears all session rules on
  // startup (see clearAllSessionRules) so a counter starting from the minimum
  // cannot collide with rules left behind by an interrupted earlier run.
  private static nextRuleId = MIN_RULE_ID;

  async addEgressRules(tabId: number, allowedDomains: string[]): Promise<void> {
    const { rules, ids, nextId } = buildEgressRules(tabId, allowedDomains, RealChromeAdapter.nextRuleId);
    RealChromeAdapter.nextRuleId = nextId;
    // Record before the call: if it fails partway we still know which IDs to
    // attempt to clean up, and a stranded catch-all BLOCK rule would otherwise
    // silently kill every request in the tab for the rest of the session.
    this.egressRuleIds = ids;
    try {
      await chrome.declarativeNetRequest.updateSessionRules({
        removeRuleIds: ids,
        addRules: rules,
      });
    } catch (err) {
      // Chrome's schema validator names the offending property but not the
      // value it saw, which makes these unfixable from the log alone.
      const msg = err instanceof Error ? err.message : String(err);
      throw new Error(`${msg} — rejected payload: ${JSON.stringify(rules)}`);
    }
  }

  async removeEgressRules(_tabId: number): Promise<void> {
    const ids = this.egressRuleIds;
    if (ids.length === 0) return;
    try {
      await chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds: ids });
    } finally {
      this.egressRuleIds = [];
    }
  }

  /**
   * Detach debugger/listeners and settle the run's tab group.
   * `closeTab` true (successful run): close every managed tab — primary
   * plus any adopted popups — and the now-empty group disappears with
   * them. `closeTab` false (failed run): leave the tabs in place,
   * re-collapse the group so it stays out of the user's way, and mark
   * the registry entry `kept` so the user can expand it to log in or
   * inspect what went wrong. service-worker.ts passes the run's ok flag.
   */
  async cleanup(closeTab = false): Promise<void> {
    this.unregisterTabListeners();
    if (this.cdpEventHandler) {
      chrome.debugger.onEvent.removeListener(this.cdpEventHandler);
      this.cdpEventHandler = null;
    }
    if (this._swTargetId) {
      chrome.debugger.detach({ targetId: this._swTargetId }).catch(() => {});
      this._swTargetId = null;
    }
    if (this.debuggerAttached && this.tabId) {
      chrome.debugger.detach({ tabId: this.tabId }).catch(() => {});
      this.debuggerAttached = false;
    }
    // No-op if the runner already removed this run's egress rules.
    await this.removeEgressRules(this.tabId ?? -1).catch(() => {});
    const tabIds = [...this.managedTabIds];
    if (closeTab) {
      if (tabIds.length > 0) {
        await chrome.tabs.remove(tabIds).catch(() => {});
      }
      await this.dropRegistryEntry();
    } else if (this.groupId !== null && tabIds.length > 0) {
      await chrome.tabGroups.update(this.groupId, { collapsed: true }).catch(() => {});
      await this.persistRegistryEntry('kept');
    } else {
      await this.dropRegistryEntry();
    }
    this.managedTabIds.clear();
    this.tabId = null;
    this.groupId = null;
  }
}
