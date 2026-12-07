import { describe, expect, it } from 'vitest';
import {
  buildCgGroupTitle,
  isCgGroupTitle,
  parseCgGroupRegistry,
  planCgGroupSweep,
  removeCgGroupEntry,
  upsertCgGroupEntry,
  KEPT_CG_GROUP_TTL_MS,
  type CgGroupRegistryEntry,
} from './tab-groups.js';

function entry(overrides: Partial<CgGroupRegistryEntry>): CgGroupRegistryEntry {
  return {
    groupId: 1,
    tabIds: [10],
    connectorKey: 'jira/my-tickets',
    createdAt: 1_000,
    state: 'running',
    ...overrides,
  };
}

describe('buildCgGroupTitle', () => {
  it('prefixes the connector key', () => {
    expect(buildCgGroupTitle('jira/my-tickets')).toBe('cg · jira/my-tickets');
  });

  it('falls back to a generic label without a connector key', () => {
    expect(buildCgGroupTitle()).toBe('cg · automation');
    expect(buildCgGroupTitle('  ')).toBe('cg · automation');
  });

  it('truncates very long connector keys', () => {
    const title = buildCgGroupTitle('a'.repeat(100));
    expect(title.length).toBeLessThanOrEqual(40);
    expect(title.endsWith('…')).toBe(true);
  });
});

describe('isCgGroupTitle', () => {
  it('recognises cg titles and rejects user titles', () => {
    expect(isCgGroupTitle('cg · jira/my-tickets')).toBe(true);
    expect(isCgGroupTitle('my research')).toBe(false);
    expect(isCgGroupTitle(undefined)).toBe(false);
  });
});

describe('registry helpers', () => {
  it('parses only well-formed entries', () => {
    const good = entry({});
    expect(parseCgGroupRegistry([good, { groupId: 'x' }, null, 42])).toEqual([good]);
    expect(parseCgGroupRegistry(undefined)).toEqual([]);
    expect(parseCgGroupRegistry('nope')).toEqual([]);
  });

  it('upserts by groupId and removes by groupId', () => {
    const a = entry({ groupId: 1 });
    const b = entry({ groupId: 2 });
    const kept = entry({ groupId: 1, state: 'kept' });
    expect(upsertCgGroupEntry([a, b], kept)).toEqual([b, kept]);
    expect(removeCgGroupEntry([a, b], 1)).toEqual([b]);
    expect(removeCgGroupEntry([a, b], 99)).toEqual([a, b]);
  });
});

describe('planCgGroupSweep', () => {
  const now = 10_000_000;

  it('closes live running groups (orphans of a dead session)', () => {
    const e = entry({ groupId: 1, state: 'running' });
    const plan = planCgGroupSweep([e], new Set([1]), now);
    expect(plan.close).toEqual([e]);
    expect(plan.remaining).toEqual([]);
  });

  it('preserves fresh kept groups', () => {
    const e = entry({ groupId: 1, state: 'kept', createdAt: now - 1000 });
    const plan = planCgGroupSweep([e], new Set([1]), now);
    expect(plan.close).toEqual([]);
    expect(plan.remaining).toEqual([e]);
  });

  it('closes kept groups older than the TTL', () => {
    const e = entry({ groupId: 1, state: 'kept', createdAt: now - KEPT_CG_GROUP_TTL_MS - 1 });
    const plan = planCgGroupSweep([e], new Set([1]), now);
    expect(plan.close).toEqual([e]);
    expect(plan.remaining).toEqual([]);
  });

  it('drops entries whose group is already gone without closing anything', () => {
    const running = entry({ groupId: 1, state: 'running' });
    const kept = entry({ groupId: 2, state: 'kept', createdAt: now });
    const plan = planCgGroupSweep([running, kept], new Set(), now);
    expect(plan.close).toEqual([]);
    expect(plan.remaining).toEqual([]);
  });

  it('handles a mix of entries independently', () => {
    const orphan = entry({ groupId: 1, state: 'running' });
    const fresh = entry({ groupId: 2, state: 'kept', createdAt: now - 5 });
    const gone = entry({ groupId: 3, state: 'running' });
    const plan = planCgGroupSweep([orphan, fresh, gone], new Set([1, 2]), now);
    expect(plan.close).toEqual([orphan]);
    expect(plan.remaining).toEqual([fresh]);
  });
});
