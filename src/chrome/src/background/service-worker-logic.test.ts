// src/background/service-worker-logic.test.ts
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { initFromStorage, handleSetEnabled, buildStatusResponse, clearAllSessionRules, sweepOrphanedCgGroups, sweepOrphanedCgGroupsWithRetry, type CgGroupSweepApi } from './service-worker-logic.js';
import { KEPT_CG_GROUP_TTL_MS, type CgGroupRegistryEntry } from './tab-groups.js';

const mockStorage: Record<string, unknown> = {};
const mockGet = vi.fn((keys: string | string[], cb: (result: Record<string, unknown>) => void) => {
  const result: Record<string, unknown> = {};
  const keyList = typeof keys === 'string' ? [keys] : keys;
  for (const k of keyList) {
    if (k in mockStorage) result[k] = mockStorage[k];
  }
  cb(result);
});
const mockSet = vi.fn((items: Record<string, unknown>, cb?: () => void) => {
  Object.assign(mockStorage, items);
  cb?.();
});

const mockClient = {
  connect: vi.fn(),
  disconnect: vi.fn(),
  isConnected: vi.fn(() => false),
  waitConnected: vi.fn(() => Promise.resolve(false)),
};

function resetStorage() {
  for (const k of Object.keys(mockStorage)) delete mockStorage[k];
}

describe('initFromStorage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetStorage();
  });

  it('connects when storage has enabled=true', () => {
    mockStorage['enabled'] = true;
    initFromStorage(mockGet as any, mockClient);
    expect(mockClient.connect).toHaveBeenCalled();
  });

  it('connects when storage has no enabled key (defaults true)', () => {
    initFromStorage(mockGet as any, mockClient);
    expect(mockClient.connect).toHaveBeenCalled();
  });

  it('does not connect when storage has enabled=false', () => {
    mockStorage['enabled'] = false;
    initFromStorage(mockGet as any, mockClient);
    expect(mockClient.connect).not.toHaveBeenCalled();
  });
});

describe('handleSetEnabled', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetStorage();
  });

  it('disconnects and persists when set to false', async () => {
    const sendResponse = vi.fn();
    mockClient.isConnected.mockReturnValue(false);
    await handleSetEnabled(false, mockClient, mockSet as any, sendResponse);
    expect(mockClient.disconnect).toHaveBeenCalled();
    expect(mockSet).toHaveBeenCalledWith({ enabled: false }, expect.any(Function));
  });

  it('connects and persists when set to true', async () => {
    const sendResponse = vi.fn();
    mockClient.isConnected.mockReturnValue(false);
    mockClient.waitConnected.mockResolvedValue(true);
    await handleSetEnabled(true, mockClient, mockSet as any, sendResponse);
    expect(mockClient.connect).toHaveBeenCalled();
    expect(mockClient.waitConnected).toHaveBeenCalled();
    expect(mockSet).toHaveBeenCalledWith({ enabled: true }, expect.any(Function));
  });

  it('responds with enabled and connected status', async () => {
    const sendResponse = vi.fn();
    mockClient.isConnected.mockReturnValue(true);
    mockClient.waitConnected.mockResolvedValue(true);
    await handleSetEnabled(true, mockClient, mockSet as any, sendResponse);
    expect(sendResponse).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: true, connected: true }),
    );
  });
});

describe('buildStatusResponse', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetStorage();
  });

  it('includes enabled from storage and connected from client', async () => {
    mockStorage['enabled'] = true;
    mockClient.isConnected.mockReturnValue(true);
    mockClient.waitConnected.mockResolvedValue(true);
    const sendResponse = vi.fn();
    await buildStatusResponse(mockClient, mockGet as any, [], sendResponse);
    expect(sendResponse).toHaveBeenCalledWith({
      enabled: true,
      connected: true,
      recentActivity: [],
      pendingApprovals: [],
    });
  });

  it('defaults enabled to true when not in storage', async () => {
    mockClient.isConnected.mockReturnValue(false);
    mockClient.waitConnected.mockResolvedValue(false);
    const sendResponse = vi.fn();
    await buildStatusResponse(mockClient, mockGet as any, [], sendResponse);
    expect(sendResponse).toHaveBeenCalledWith({
      enabled: true,
      connected: false,
      recentActivity: [],
      pendingApprovals: [],
    });
  });
});

describe('clearAllSessionRules', () => {
  it('removes every rule left behind by an earlier worker', async () => {
    const dnr = {
      getSessionRules: vi.fn().mockResolvedValue([{ id: 1 }, { id: 2 }, { id: 3 }]),
      updateSessionRules: vi.fn().mockResolvedValue(undefined),
    };
    await clearAllSessionRules(dnr);
    expect(dnr.updateSessionRules).toHaveBeenCalledWith({ removeRuleIds: [1, 2, 3] });
  });

  it('does not call updateSessionRules when there is nothing to clear', async () => {
    const dnr = {
      getSessionRules: vi.fn().mockResolvedValue([]),
      updateSessionRules: vi.fn().mockResolvedValue(undefined),
    };
    await clearAllSessionRules(dnr);
    expect(dnr.updateSessionRules).not.toHaveBeenCalled();
  });

  it('never throws when the rule API rejects', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const dnr = {
      getSessionRules: vi.fn().mockRejectedValue(new Error('no permission')),
      updateSessionRules: vi.fn(),
    };
    await expect(clearAllSessionRules(dnr)).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('never throws when removal rejects', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const dnr = {
      getSessionRules: vi.fn().mockResolvedValue([{ id: 1 }]),
      updateSessionRules: vi.fn().mockRejectedValue(new Error('gone')),
    };
    await expect(clearAllSessionRules(dnr)).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('sweepOrphanedCgGroups', () => {
  const now = 10_000_000;

  function sweepEntry(overrides: Partial<CgGroupRegistryEntry>): CgGroupRegistryEntry {
    return {
      groupId: 1, tabIds: [10], connectorKey: 'jira/my-tickets',
      createdAt: now - 1000, state: 'running', ...overrides,
    };
  }

  function makeApi(
    entries: CgGroupRegistryEntry[],
    liveGroupIds: number[],
    groupTabs: Record<number, number[]> = {},
  ) {
    const state = { registry: entries, removed: [] as number[][] };
    const api: CgGroupSweepApi = {
      getRegistry: vi.fn(async () => state.registry),
      setRegistry: vi.fn(async (next: CgGroupRegistryEntry[]) => { state.registry = next; }),
      getLiveGroupIds: vi.fn(async () => liveGroupIds),
      getGroupTabIds: vi.fn(async (groupId: number) => groupTabs[groupId] ?? []),
      removeTabs: vi.fn(async (tabIds: number[]) => { state.removed.push(tabIds); }),
    };
    return { api, state };
  }

  it('closes tabs of a live running group and clears its entry', async () => {
    const { api, state } = makeApi([sweepEntry({})], [1], { 1: [10, 11] });
    await sweepOrphanedCgGroups(api, now);
    expect(state.removed).toEqual([[10, 11]]);
    expect(state.registry).toEqual([]);
  });

  it('falls back to registry tabIds when querying group tabs fails', async () => {
    const { api, state } = makeApi([sweepEntry({ tabIds: [42] })], [1]);
    (api.getGroupTabIds as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('gone'));
    await sweepOrphanedCgGroups(api, now);
    expect(state.removed).toEqual([[42]]);
  });

  it('preserves fresh kept groups and their tabs', async () => {
    const kept = sweepEntry({ state: 'kept' });
    const { api, state } = makeApi([kept], [1], { 1: [10] });
    await sweepOrphanedCgGroups(api, now);
    expect(state.removed).toEqual([]);
    expect(state.registry).toEqual([kept]);
    expect(api.setRegistry).not.toHaveBeenCalled();
  });

  it('expires kept groups older than the TTL', async () => {
    const stale = sweepEntry({ state: 'kept', createdAt: now - KEPT_CG_GROUP_TTL_MS - 1 });
    const { api, state } = makeApi([stale], [1], { 1: [10] });
    await sweepOrphanedCgGroups(api, now);
    expect(state.removed).toEqual([[10]]);
    expect(state.registry).toEqual([]);
  });

  it('drops entries for groups that no longer exist, closing nothing', async () => {
    const { api, state } = makeApi([sweepEntry({})], [], { 1: [10] });
    await sweepOrphanedCgGroups(api, now);
    expect(state.removed).toEqual([]);
    expect(state.registry).toEqual([]);
  });

  it('does nothing with an empty registry', async () => {
    const { api } = makeApi([], [1]);
    await sweepOrphanedCgGroups(api, now);
    expect(api.getLiveGroupIds).not.toHaveBeenCalled();
    expect(api.setRegistry).not.toHaveBeenCalled();
  });

  it('never throws when the registry read rejects', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { api } = makeApi([], []);
    (api.getRegistry as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('storage gone'));
    await expect(sweepOrphanedCgGroups(api, now)).resolves.toBe(false);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('reports success when the sweep completes', async () => {
    const { api } = makeApi([sweepEntry({})], [1], { 1: [10] });
    await expect(sweepOrphanedCgGroups(api, now)).resolves.toBe(true);
  });

  it('retry wrapper recovers from a transient first-attempt failure', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { api, state } = makeApi([sweepEntry({})], [1], { 1: [10] });
    (api.getLiveGroupIds as ReturnType<typeof vi.fn>)
      .mockRejectedValueOnce(new Error('browser still starting'))
      .mockResolvedValue([1]);
    const sleep = vi.fn(async () => {});
    await sweepOrphanedCgGroupsWithRetry(api, 3, 10, sleep);
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(state.removed).toEqual([[10]]);
    expect(state.registry).toEqual([]);
    warn.mockRestore();
  });

  it('retry wrapper gives up after the configured attempts', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { api } = makeApi([], []);
    (api.getRegistry as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('down'));
    const sleep = vi.fn(async () => {});
    await sweepOrphanedCgGroupsWithRetry(api, 3, 10, sleep);
    expect(api.getRegistry).toHaveBeenCalledTimes(3);
    expect(sleep).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });
});
