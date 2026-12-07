// Pure helpers for cg-owned Chrome tab groups, kept free of the chrome.*
// API surface so they can be unit tested (same pattern as egress-rules.ts).
//
// Every connector run gets one group titled `cg · {site}/{name}`. The
// registry persisted in chrome.storage.local is what lets a later browser
// startup tell cg's groups apart from the user's own groups — title alone
// is never trusted for closing anything.

export const CG_GROUP_TITLE_PREFIX = 'cg · ';
export const CG_GROUP_REGISTRY_KEY = 'cgTabGroups';
export const CG_GROUP_COLOR: chrome.tabGroups.ColorEnum = 'green';

// Kept failure groups are a debugging aid, not an archive: after a day
// they are swept on browser startup like any other orphan.
export const KEPT_CG_GROUP_TTL_MS = 24 * 60 * 60 * 1000;

const MAX_CG_GROUP_TITLE_LENGTH = 40;
const TAB_GROUP_ID_NONE = -1;

export function buildCgGroupTitle(connectorKey?: string): string {
  const key = connectorKey?.trim() ? connectorKey.trim() : 'automation';
  const title = `${CG_GROUP_TITLE_PREFIX}${key}`;
  if (title.length <= MAX_CG_GROUP_TITLE_LENGTH) return title;
  return `${title.slice(0, MAX_CG_GROUP_TITLE_LENGTH - 1)}…`;
}

export function isCgGroupTitle(title?: string): boolean {
  return typeof title === 'string' && title.startsWith(CG_GROUP_TITLE_PREFIX);
}

export interface CgGroupRegistryEntry {
  groupId: number;
  tabIds: number[];
  connectorKey: string;
  createdAt: number;
  state: 'running' | 'kept';
}

export function isCgGroupRegistryEntry(value: unknown): value is CgGroupRegistryEntry {
  if (typeof value !== 'object' || value === null) return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.groupId === 'number' &&
    Array.isArray(entry.tabIds) &&
    entry.tabIds.every((id) => typeof id === 'number') &&
    typeof entry.connectorKey === 'string' &&
    typeof entry.createdAt === 'number' &&
    (entry.state === 'running' || entry.state === 'kept')
  );
}

export function parseCgGroupRegistry(value: unknown): CgGroupRegistryEntry[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isCgGroupRegistryEntry);
}

export function upsertCgGroupEntry(
  entries: CgGroupRegistryEntry[],
  entry: CgGroupRegistryEntry,
): CgGroupRegistryEntry[] {
  return [...entries.filter((e) => e.groupId !== entry.groupId), entry];
}

export function removeCgGroupEntry(
  entries: CgGroupRegistryEntry[],
  groupId: number,
): CgGroupRegistryEntry[] {
  return entries.filter((e) => e.groupId !== groupId);
}

export interface CgGroupSweepPlan {
  /** Registry entries whose tabs should be closed; entries are dropped. */
  close: CgGroupRegistryEntry[];
  /** Registry entries to keep (live, fresh `kept` groups). */
  remaining: CgGroupRegistryEntry[];
}

/**
 * Decide what a browser-startup sweep does with the persisted registry.
 *
 * - Group no longer live (user closed it, or it emptied out): drop the
 *   entry, close nothing.
 * - `running` but still live: the run that owned it died with the previous
 *   browser session (worker state does not survive a restart), so close
 *   its tabs.
 * - `kept` but older than the TTL: close its tabs.
 * - `kept` and fresh: leave tabs and entry alone so the user can still
 *   inspect / log in.
 */
export function planCgGroupSweep(
  entries: CgGroupRegistryEntry[],
  liveGroupIds: ReadonlySet<number>,
  now: number,
): CgGroupSweepPlan {
  const close: CgGroupRegistryEntry[] = [];
  const remaining: CgGroupRegistryEntry[] = [];
  for (const entry of entries) {
    if (!liveGroupIds.has(entry.groupId)) continue;
    if (entry.state === 'running') {
      close.push(entry);
    } else if (now - entry.createdAt > KEPT_CG_GROUP_TTL_MS) {
      close.push(entry);
    } else {
      remaining.push(entry);
    }
  }
  return { close, remaining };
}

export { TAB_GROUP_ID_NONE };
