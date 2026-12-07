import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConnectorDef } from './testing/eval-harness';
import { PipelineRunner, type ChromeAdapter } from './runner';
import { unwrapDataPath } from '../content/dom-executor';

// Live-shaped response (Dec 2026): Substack's archive API now rejects
// any `offset` param (HTTP 400), wraps posts in { posts, nextCursor },
// and paginates with the opaque cursor instead.
const ARCHIVE = JSON.parse(
  readFileSync(join(__dirname, 'fixtures/mtslive-archive.api.json'), 'utf-8'),
) as { posts: Record<string, unknown>[]; nextCursor: string };

function mockAdapter(overrides?: Partial<ChromeAdapter>): ChromeAdapter {
  return {
    navigateTab: vi.fn().mockResolvedValue(1),
    waitForTabLoad: vi.fn().mockResolvedValue(undefined),
    executeInContent: vi.fn().mockResolvedValue(undefined),
    getCookies: vi.fn().mockResolvedValue({}),
    evaluateInPage: vi.fn().mockResolvedValue(undefined),
    addEgressRules: vi.fn().mockResolvedValue(undefined),
    removeEgressRules: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

describe('mtslive/archive — cursor-paginated Substack API', () => {
  it('has no offset arg (the API rejects it) and unwraps via dataPath posts', () => {
    const connector = loadConnectorDef('mtslive-archive.yaml');
    const argNames = (connector.args ?? []).map((a) => a.name);
    expect(argNames).not.toContain('offset');
    expect(argNames).toContain('limit');
    expect(argNames).toContain('cursor');
    const fetchStep = connector.pipeline.find((s) => s.step === 'fetch');
    expect(fetchStep).toMatchObject({ dataPath: 'posts' });
    expect(JSON.stringify(fetchStep)).not.toContain('offset');
  });

  it('content-script unwrap extracts posts from the wrapper object', () => {
    expect(unwrapDataPath(ARCHIVE, 'posts')).toEqual(ARCHIVE.posts);
  });

  it('maps archive posts to rows and builds a cursor URL', async () => {
    const connector = loadConnectorDef('mtslive-archive.yaml');
    const executeInContent = vi.fn().mockResolvedValue(ARCHIVE.posts);
    const runner = new PipelineRunner(mockAdapter({ executeInContent }));
    const result = await runner.run(connector, { limit: '12', cursor: 'abc%3D%3D' });
    expect(result.ok).toBe(true);
    expect(result.data).toEqual([
      {
        title: 'Week In Review 11/29: Vibes Shift',
        subtitle: 'Math breakthroughs continue. Nvidia reinstates Jensen.',
        url: 'https://mtslive.substack.com/p/week-in-review-1129-vibes-shift',
        date: '2026-11-30T04:28:02.811Z',
        wordcount: '2180',
        reactions: '9',
      },
      {
        title: 'Week In Review 11/15: The Fallen King',
        subtitle: 'Markets, models, and memos.',
        url: 'https://mtslive.substack.com/p/week-in-review-1115-the-fallen-king',
        date: '2026-11-16T00:20:46.358Z',
        wordcount: '1734',
        reactions: '4',
      },
    ]);
    const fetchCall = executeInContent.mock.calls.find((c) => (c[1] as { step?: string }).step === 'fetch');
    expect(fetchCall).toBeDefined();
    const fetchStep = fetchCall![1] as { url?: string; dataPath?: string };
    expect(fetchStep.dataPath).toBe('posts');
    expect(fetchStep.url).toContain('limit=12');
    expect(fetchStep.url).toContain('cursor=abc%3D%3D');
    expect(fetchStep.url).not.toContain('offset');
  });

  it('defaults to the first page (empty cursor)', async () => {
    const connector = loadConnectorDef('mtslive-archive.yaml');
    const executeInContent = vi.fn().mockResolvedValue(ARCHIVE.posts);
    const runner = new PipelineRunner(mockAdapter({ executeInContent }));
    const result = await runner.run(connector, {});
    expect(result.ok).toBe(true);
    const fetchCall = executeInContent.mock.calls.find((c) => (c[1] as { step?: string }).step === 'fetch');
    expect((fetchCall![1] as { url?: string }).url).toContain('cursor=');
  });
});
