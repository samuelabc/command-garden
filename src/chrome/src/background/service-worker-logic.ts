// src/background/service-worker-logic.ts
import type { PopupStatusResponse, ActivityEntry, ApprovalInfo } from '../popup/popup-types.js';
import {
  parseCgGroupRegistry,
  planCgGroupSweep,
  type CgGroupRegistryEntry,
} from './tab-groups.js';

export interface ClientLike {
  connect(): void;
  disconnect(): void;
  isConnected(): boolean;
  waitConnected(timeoutMs?: number): Promise<boolean>;
}

type StorageGet = (keys: string | string[], cb: (result: Record<string, unknown>) => void) => void;
type StorageSet = (items: Record<string, unknown>, cb?: () => void) => void;

export interface SessionRuleApi {
  getSessionRules(): Promise<{ id: number }[]>;
  updateSessionRules(options: { removeRuleIds?: number[] }): Promise<void>;
}

/**
 * Remove every declarativeNetRequest session rule.
 *
 * Session rules live for the whole browser session, so they outlive this
 * service worker. If a run is interrupted after egress rules are installed but
 * before they are removed — worker eviction, extension reload, crash — the
 * rules survive: the catch-all BLOCK rule keeps killing traffic in that tab,
 * and the in-memory ID counter restarts from the minimum and collides with
 * them. Every session rule belongs to this extension, so clearing them all at
 * startup is safe and fixes both problems.
 *
 * Never throws: a failed sweep must not stop the worker from starting.
 */
export async function clearAllSessionRules(dnr: SessionRuleApi): Promise<void> {
  try {
    const existing = await dnr.getSessionRules();
    if (existing.length === 0) return;
    await dnr.updateSessionRules({ removeRuleIds: existing.map(r => r.id) });
  } catch (err) {
    console.warn('Failed to clear stale session rules', err);
  }
}

export interface CgGroupSweepApi {
  getRegistry(): Promise<CgGroupRegistryEntry[]>;
  setRegistry(entries: CgGroupRegistryEntry[]): Promise<void>;
  getLiveGroupIds(): Promise<number[]>;
  /** Current tab ids in a group; registry tabIds are the fallback if this fails. */
  getGroupTabIds(groupId: number): Promise<number[]>;
  removeTabs(tabIds: number[]): Promise<void>;
}

/**
 * Close cg tab groups whose owning run no longer exists.
 *
 * Runs at service-worker birth (awaited before the first request) and on
 * chrome.runtime.onStartup. Adapters live only in worker memory, so at
 * worker birth a live `running` group can only be a leftover from a
 * dead worker or a previous browser session. `kept` failure groups
 * survive until they age past the TTL in planCgGroupSweep, so a group
 * kept for inspection is not deleted by a later worker wake in the same
 * session. Groups absent from the registry — i.e. the user's own,
 * whatever their titles — are untouched.
 *
 * Never throws: a failed sweep must not stop the worker from starting.
 */
/** Returns true when the sweep ran to completion, false when it aborted. */
export async function sweepOrphanedCgGroups(
  api: CgGroupSweepApi,
  now: number = Date.now(),
): Promise<boolean> {
  try {
    const entries = parseCgGroupRegistry(await api.getRegistry());
    if (entries.length === 0) return true;
    const liveGroupIds = new Set(await api.getLiveGroupIds());
    const { close, remaining } = planCgGroupSweep(entries, liveGroupIds, now);
    for (const entry of close) {
      const tabIds = await api.getGroupTabIds(entry.groupId).catch(() => entry.tabIds);
      if (tabIds.length > 0) await api.removeTabs(tabIds).catch(() => {});
    }
    if (remaining.length !== entries.length) {
      await api.setRegistry(remaining);
    }
    return true;
  } catch (err) {
    console.warn('Failed to sweep orphaned cg tab groups', err);
    return false;
  }
}

/**
 * Retry wrapper for worker birth: tab-group APIs can transiently fail
 * while the browser is still starting, and a single aborted attempt
 * would leave orphaned groups behind until the next restart.
 */
export async function sweepOrphanedCgGroupsWithRetry(
  api: CgGroupSweepApi,
  attempts = 3,
  delayMs = 1000,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<void> {
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (await sweepOrphanedCgGroups(api)) return;
    if (attempt < attempts - 1) await sleep(delayMs);
  }
}

export function initFromStorage(get: StorageGet, client: ClientLike): void {
  get('enabled', (result) => {
    const enabled = result.enabled ?? true;
    if (enabled) client.connect();
  });
}

export async function handleSetEnabled(
  enabled: boolean,
  client: ClientLike,
  set: StorageSet,
  sendResponse: (response: PopupStatusResponse) => void,
  recentActivity: ActivityEntry[] = [],
  pendingApprovals: ApprovalInfo[] = [],
): Promise<void> {
  if (enabled) {
    client.connect();
    await client.waitConnected();
  } else {
    client.disconnect();
  }
  set({ enabled }, () => {
    sendResponse({
      enabled,
      connected: client.isConnected(),
      recentActivity,
      pendingApprovals,
    });
  });
}

export async function buildStatusResponse(
  client: ClientLike,
  get: StorageGet,
  recentActivity: ActivityEntry[],
  sendResponse: (response: PopupStatusResponse) => void,
  pendingApprovals: ApprovalInfo[] = [],
): Promise<void> {
  await client.waitConnected();
  get('enabled', (result) => {
    sendResponse({
      enabled: (result.enabled ?? true) as boolean,
      connected: client.isConnected(),
      recentActivity,
      pendingApprovals,
    });
  });
}
