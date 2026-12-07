import { afterEach, describe, expect, it, vi } from 'vitest';
import { RealChromeAdapter } from './chrome-adapter.js';
import { CG_GROUP_REGISTRY_KEY, type CgGroupRegistryEntry } from './tab-groups.js';

interface FakeTab {
  id: number;
  url: string;
  status: string;
  groupId: number;
  windowId: number;
  openerTabId?: number;
}

interface FakeGroup {
  id: number;
  title?: string;
  color?: string;
  collapsed: boolean;
  windowId: number;
}

/** Stateful in-memory stand-in for the chrome.* APIs the adapter uses. */
function makeFakeChrome(options?: { redirectUrl?: string; hasWindow?: boolean }) {
  const tabs = new Map<number, FakeTab>();
  const groups = new Map<number, FakeGroup>();
  const storage = new Map<string, unknown>();
  const createdHandlers: Array<(tab: FakeTab) => void> = [];
  const removedHandlers: Array<(tabId: number) => void> = [];
  let nextTabId = 7;
  let nextGroupId = 100;

  const dissolveEmptyGroups = () => {
    for (const groupId of [...groups.keys()]) {
      if (![...tabs.values()].some((t) => t.groupId === groupId)) groups.delete(groupId);
    }
  };

  const fake = {
    tabs: {
      create: vi.fn(async (props: { url: string; active: boolean; windowId: number }) => {
        const tab: FakeTab = {
          id: nextTabId++, url: props.url, status: 'complete', groupId: -1, windowId: props.windowId,
        };
        tabs.set(tab.id, tab);
        return { id: tab.id };
      }),
      update: vi.fn(async (tabId: number, props: { url: string }) => {
        const tab = tabs.get(tabId);
        if (!tab) throw new Error(`No tab with id: ${tabId}`);
        tab.url = options?.redirectUrl ?? props.url;
        return tab;
      }),
      get: vi.fn(async (tabId: number) => {
        const tab = tabs.get(tabId);
        if (!tab) throw new Error(`No tab with id: ${tabId}`);
        return { ...tab };
      }),
      group: vi.fn(async (props: { tabIds: number | number[]; groupId?: number; createProperties?: { windowId?: number } }) => {
        const ids = Array.isArray(props.tabIds) ? props.tabIds : [props.tabIds];
        if (typeof props.groupId === 'number') {
          if (!groups.has(props.groupId)) throw new Error(`No group with id: ${props.groupId}`);
          for (const id of ids) tabs.get(id)!.groupId = props.groupId;
          dissolveEmptyGroups();
          return props.groupId;
        }
        const groupId = nextGroupId++;
        const first = tabs.get(ids[0])!;
        groups.set(groupId, { id: groupId, collapsed: false, windowId: props.createProperties?.windowId ?? first.windowId });
        for (const id of ids) tabs.get(id)!.groupId = groupId;
        dissolveEmptyGroups();
        return groupId;
      }),
      remove: vi.fn(async (tabIds: number | number[]) => {
        const ids = Array.isArray(tabIds) ? tabIds : [tabIds];
        for (const id of ids) {
          tabs.delete(id);
          for (const handler of [...removedHandlers]) handler(id);
        }
        dissolveEmptyGroups();
      }),
      onCreated: {
        addListener: vi.fn((fn: (tab: FakeTab) => void) => { createdHandlers.push(fn); }),
        removeListener: vi.fn((fn: (tab: FakeTab) => void) => {
          const i = createdHandlers.indexOf(fn);
          if (i >= 0) createdHandlers.splice(i, 1);
        }),
      },
      onRemoved: {
        addListener: vi.fn((fn: (tabId: number) => void) => { removedHandlers.push(fn); }),
        removeListener: vi.fn((fn: (tabId: number) => void) => {
          const i = removedHandlers.indexOf(fn);
          if (i >= 0) removedHandlers.splice(i, 1);
        }),
      },
    },
    tabGroups: {
      update: vi.fn(async (groupId: number, props: { title?: string; color?: string; collapsed?: boolean }) => {
        const group = groups.get(groupId);
        if (!group) throw new Error(`No group with id: ${groupId}`);
        Object.assign(group, props);
        return { ...group };
      }),
      query: vi.fn(async () => [...groups.values()].map((g) => ({ ...g }))),
    },
    windows: {
      getLastFocused: vi.fn(async () => {
        if (options?.hasWindow === false) throw new Error('No window found');
        return { id: 1 };
      }),
      create: vi.fn(async () => ({ id: 2 })),
    },
    storage: {
      local: {
        get: vi.fn(async (key: string) => ({ [key]: storage.get(key) })),
        set: vi.fn(async (items: Record<string, unknown>) => {
          for (const [k, v] of Object.entries(items)) storage.set(k, v);
        }),
      },
    },
    debugger: {
      attach: vi.fn(async () => {}),
      detach: vi.fn(async () => {}),
      sendCommand: vi.fn(async () => ({})),
      getTargets: vi.fn(async () => []),
      onEvent: { addListener: vi.fn(), removeListener: vi.fn() },
    },
    scripting: {
      executeScript: vi.fn(async () => [{ result: 'held' }]),
    },
  };

  /** Simulate the user (or the page) doing something outside the adapter. */
  const user = {
    closeTab(tabId: number) {
      tabs.delete(tabId);
      for (const handler of [...removedHandlers]) handler(tabId);
      dissolveEmptyGroups();
    },
    dragTabOut(tabId: number) {
      const tab = tabs.get(tabId);
      if (tab) tab.groupId = -1;
      dissolveEmptyGroups();
    },
    openPopup(tab: FakeTab) {
      tabs.set(tab.id, tab);
      for (const handler of [...createdHandlers]) handler(tab);
    },
    /** Real Chrome's onCreated snapshot may omit openerTabId; the stored tab has it. */
    openPopupShy(tab: FakeTab) {
      tabs.set(tab.id, tab);
      const eventTab = { ...tab, openerTabId: undefined };
      for (const handler of [...createdHandlers]) handler(eventTab as FakeTab);
    },
    setGroupCollapsed(groupId: number, collapsed: boolean) {
      const group = groups.get(groupId);
      if (group) group.collapsed = collapsed;
    },
  };

  const registry = (): CgGroupRegistryEntry[] =>
    (storage.get(CG_GROUP_REGISTRY_KEY) as CgGroupRegistryEntry[] | undefined) ?? [];

  return { fake, tabs, groups, storage, user, registry };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('RealChromeAdapter redirects', () => {
  it.each([
    'https://outlook.cloud.microsoft/calendar/deeplink/compose',
    'https://outlook.cloud.microsoft.mcas.ms/calendar/deeplink/compose',
    'https://mcas-proxyweb.mcas.ms/path',
  ])('accepts a completed load on declared domain %s', async (finalUrl) => {
    const env = makeFakeChrome({ redirectUrl: finalUrl });
    vi.stubGlobal('chrome', env.fake);
    const adapter = new RealChromeAdapter();

    const tabId = await adapter.navigateTab(
      'https://outlook.cloud.microsoft/calendar/deeplink/compose',
    );
    await adapter.waitForTabLoad(tabId, [
      'outlook.cloud.microsoft',
      'outlook.cloud.microsoft.mcas.ms',
      'mcas-proxyweb.mcas.ms',
    ]);

    expect(tabId).toBe(7);
    expect(env.fake.tabs.get).toHaveBeenCalledWith(7);
  });
});

describe('RealChromeAdapter tab-group isolation', () => {
  it('creates the tab inactive and grouped, collapsing after load once the lock is held', async () => {
    const env = makeFakeChrome();
    vi.stubGlobal('chrome', env.fake);
    const adapter = new RealChromeAdapter({ connectorKey: 'jira/my-tickets' });

    const tabId = await adapter.navigateTab('https://example.com/start');

    expect(env.fake.tabs.create).toHaveBeenCalledWith({
      url: 'about:blank', active: false, windowId: 1,
    });
    expect(env.fake.tabGroups.update).toHaveBeenCalledWith(100, {
      title: 'cg · jira/my-tickets', color: 'green',
    });
    expect(env.tabs.get(tabId)?.groupId).toBe(100);
    // Not collapsed yet: a page loading in a collapsed group can freeze
    // before the anti-freeze lock is injected.
    expect(env.groups.get(100)?.collapsed).toBe(false);
    expect(env.registry()).toEqual([
      expect.objectContaining({ groupId: 100, tabIds: [tabId], state: 'running' }),
    ]);

    await adapter.waitForTabLoad(tabId, ['example.com']);
    expect(env.groups.get(100)?.collapsed).toBe(true);
  });

  it('never activates a tab across create, navigate and reuse', async () => {
    const env = makeFakeChrome();
    vi.stubGlobal('chrome', env.fake);
    const adapter = new RealChromeAdapter({ connectorKey: 'jira/my-tickets' });

    await adapter.navigateTab('https://example.com/a');
    await adapter.navigateTab('https://example.com/b');

    for (const call of env.fake.tabs.create.mock.calls) {
      expect(call[0]).not.toMatchObject({ active: true });
    }
    for (const call of env.fake.tabs.update.mock.calls) {
      expect(call[1]).not.toMatchObject({ active: true });
    }
  });

  it('reuses the grouped tab on a second navigate', async () => {
    const env = makeFakeChrome();
    vi.stubGlobal('chrome', env.fake);
    const adapter = new RealChromeAdapter({ connectorKey: 'jira/my-tickets' });

    const first = await adapter.navigateTab('https://example.com/a');
    const second = await adapter.navigateTab('https://example.com/b');

    expect(second).toBe(first);
    expect(env.fake.tabs.create).toHaveBeenCalledTimes(1);
    expect(env.fake.tabs.group).toHaveBeenCalledTimes(1);
  });

  it('recreates and re-groups the tab after the user closes it mid-run', async () => {
    const env = makeFakeChrome();
    vi.stubGlobal('chrome', env.fake);
    const adapter = new RealChromeAdapter({ connectorKey: 'jira/my-tickets' });

    const first = await adapter.navigateTab('https://example.com/a');
    env.user.closeTab(first);
    const second = await adapter.navigateTab('https://example.com/b');

    expect(second).not.toBe(first);
    expect(env.fake.tabs.create).toHaveBeenCalledTimes(2);
    expect(env.tabs.get(second)?.groupId).not.toBe(-1);
    expect(env.groups.get(env.tabs.get(second)!.groupId)?.title).toBe('cg · jira/my-tickets');
  });

  it('re-groups the tab after the user drags it out of the cg group', async () => {
    const env = makeFakeChrome();
    vi.stubGlobal('chrome', env.fake);
    const adapter = new RealChromeAdapter({ connectorKey: 'jira/my-tickets' });

    const tabId = await adapter.navigateTab('https://example.com/a');
    env.user.dragTabOut(tabId);
    expect(env.tabs.get(tabId)?.groupId).toBe(-1);

    const again = await adapter.navigateTab('https://example.com/b');

    expect(again).toBe(tabId);
    expect(env.fake.tabs.create).toHaveBeenCalledTimes(1);
    expect(env.tabs.get(tabId)?.groupId).not.toBe(-1);
    await adapter.waitForTabLoad(tabId, ['example.com']);
    expect(env.groups.get(env.tabs.get(tabId)!.groupId)?.collapsed).toBe(true);
  });

  it('adopts popup tabs opened by the page into the cg group', async () => {
    const env = makeFakeChrome();
    vi.stubGlobal('chrome', env.fake);
    const adapter = new RealChromeAdapter({ connectorKey: 'sso/login' });

    const tabId = await adapter.navigateTab('https://example.com/a');
    env.user.openPopup({
      id: 99, url: 'https://idp.example.com/', status: 'complete',
      groupId: -1, windowId: 1, openerTabId: tabId,
    });

    expect(env.fake.tabs.group).toHaveBeenCalledWith({ tabIds: 99, groupId: 100 });
    expect(env.tabs.get(99)?.groupId).toBe(100);
  });

  it('adopts popups whose onCreated snapshot omits openerTabId', async () => {
    const env = makeFakeChrome();
    vi.stubGlobal('chrome', env.fake);
    const adapter = new RealChromeAdapter({ connectorKey: 'sso/login' });

    const tabId = await adapter.navigateTab('https://example.com/a');
    env.user.openPopupShy({
      id: 98, url: 'https://idp.example.com/', status: 'complete',
      groupId: -1, windowId: 1, openerTabId: tabId,
    });
    await vi.waitFor(() => {
      expect(env.tabs.get(98)?.groupId).toBe(100);
    });
  });

  it('does not adopt tabs opened by the user (opener is not managed)', async () => {
    const env = makeFakeChrome();
    vi.stubGlobal('chrome', env.fake);
    const adapter = new RealChromeAdapter({ connectorKey: 'jira/my-tickets' });

    await adapter.navigateTab('https://example.com/a');
    env.user.openPopup({
      id: 55, url: 'https://news.example.com/', status: 'complete',
      groupId: -1, windowId: 1, openerTabId: 12345,
    });

    expect(env.tabs.get(55)?.groupId).toBe(-1);
  });

  it('cleanup(true) closes every managed tab and drops the registry entry', async () => {
    const env = makeFakeChrome();
    vi.stubGlobal('chrome', env.fake);
    const adapter = new RealChromeAdapter({ connectorKey: 'jira/my-tickets' });

    const tabId = await adapter.navigateTab('https://example.com/a');
    env.user.openPopup({
      id: 99, url: 'https://idp.example.com/', status: 'complete',
      groupId: -1, windowId: 1, openerTabId: tabId,
    });
    await adapter.cleanup(true);

    expect(env.fake.tabs.remove).toHaveBeenCalledWith([tabId, 99]);
    expect(env.tabs.size).toBe(0);
    expect(env.groups.size).toBe(0);
    expect(env.registry()).toEqual([]);
  });

  it('cleanup(false) keeps tabs, re-collapses the group and marks it kept', async () => {
    const env = makeFakeChrome();
    vi.stubGlobal('chrome', env.fake);
    const adapter = new RealChromeAdapter({ connectorKey: 'jira/my-tickets' });

    const tabId = await adapter.navigateTab('https://example.com/a');
    env.user.setGroupCollapsed(100, false); // user peeked mid-run
    await adapter.cleanup(false);

    expect(env.fake.tabs.remove).not.toHaveBeenCalled();
    expect(env.tabs.has(tabId)).toBe(true);
    expect(env.groups.get(100)?.collapsed).toBe(true);
    expect(env.registry()).toEqual([
      expect.objectContaining({ groupId: 100, state: 'kept' }),
    ]);
  });

  it('injects the anti-freeze Web Lock once the page has loaded', async () => {
    const env = makeFakeChrome();
    vi.stubGlobal('chrome', env.fake);
    const adapter = new RealChromeAdapter({ connectorKey: 'jira/my-tickets' });

    const tabId = await adapter.navigateTab('https://example.com/a');
    await adapter.waitForTabLoad(tabId, ['example.com']);

    expect(env.fake.scripting.executeScript).toHaveBeenCalledWith(
      expect.objectContaining({ target: { tabId }, world: 'MAIN' }),
    );
  });

  it('falls back to an unfocused new window when no normal window exists', async () => {
    const env = makeFakeChrome({ hasWindow: false });
    vi.stubGlobal('chrome', env.fake);
    const adapter = new RealChromeAdapter({ connectorKey: 'jira/my-tickets' });

    await adapter.navigateTab('https://example.com/a');

    expect(env.fake.windows.create).toHaveBeenCalledWith({ focused: false });
    expect(env.fake.tabs.create).toHaveBeenCalledWith({
      url: 'about:blank', active: false, windowId: 2,
    });
  });
});
