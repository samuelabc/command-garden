import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConnectorDef, resolveEvalCode, runEvalCode } from './testing/eval-harness';
import { PipelineRunner, type ChromeAdapter } from './runner';

const TOB_RSS = readFileSync(join(__dirname, 'fixtures/trailofbits-index.xml'), 'utf-8');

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

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
  delete (window as unknown as Record<string, unknown>).__remixContext;
});

describe('socket/security-news — declarative fetch pipeline (no daemon split)', () => {
  // Live-shaped Socket JSON Feed items, as unwrapped by the content
  // script's dataPath handling (items[0] mirrors the 2026-12-04 post).
  const FEED_ITEMS = [
    {
      title: 'Socket Zero Introduces Automated Remediation PRs',
      summary: 'Put vulnerability remediation on autopilot.',
      url: 'https://socket.dev/blog/automated-remediation-prs?utm_medium=feed',
      date_published: '2026-12-04T14:43:37.251Z',
      author: { name: 'Martin Torp' },
      tags: ['Product'],
    },
    {
      title: '13 Malicious NuGet Packages Target .NET Developers',
      summary: 'Supply-chain attack summary.',
      url: 'https://socket.dev/blog/malicious-nuget-packages',
      date_published: '2026-11-25T22:50:32.756Z',
      author: { name: 'Socket Research' },
      tags: ['Product', 'Security News'],
    },
  ];

  it('has no transform/daemon step and fetches items via dataPath', () => {
    const connector = loadConnectorDef('socket-security-news.yaml');
    expect(connector.capabilities).not.toContain('daemon_transform');
    expect(connector.pipeline.some((s) => s.step === 'transform')).toBe(false);
    const fetchStep = connector.pipeline.find((s) => s.step === 'fetch');
    expect(fetchStep).toMatchObject({ dataPath: 'items', url: 'https://socket.dev/api/blog/feed.json' });
  });

  it('maps feed items to news rows (nested author, array tags)', async () => {
    const connector = loadConnectorDef('socket-security-news.yaml');
    const executeInContent = vi.fn().mockResolvedValue(FEED_ITEMS);
    const runner = new PipelineRunner(mockAdapter({ executeInContent }));
    const result = await runner.run(connector, {});
    expect(result.ok).toBe(true);
    expect(result.data).toEqual([
      {
        title: 'Socket Zero Introduces Automated Remediation PRs',
        summary: 'Put vulnerability remediation on autopilot.',
        url: 'https://socket.dev/blog/automated-remediation-prs?utm_medium=feed',
        date: '2026-12-04T14:43:37.251Z',
        author: 'Martin Torp',
        tags: 'Product',
      },
      {
        title: '13 Malicious NuGet Packages Target .NET Developers',
        summary: 'Supply-chain attack summary.',
        url: 'https://socket.dev/blog/malicious-nuget-packages',
        date: '2026-11-25T22:50:32.756Z',
        author: 'Socket Research',
        tags: 'Product,Security News',
      },
    ]);
    const fetchCall = executeInContent.mock.calls.find((c) => (c[1] as { step?: string }).step === 'fetch');
    expect(fetchCall).toBeDefined();
    expect((fetchCall![1] as { dataPath?: string }).dataPath).toBe('items');
  });

  it('filters by tag against the joined tags string', async () => {
    const connector = loadConnectorDef('socket-security-news.yaml');
    const executeInContent = vi.fn().mockResolvedValue(FEED_ITEMS);
    const runner = new PipelineRunner(mockAdapter({ executeInContent }));
    const result = await runner.run(connector, { tag: 'Security News' });
    expect(result.ok).toBe(true);
    expect(result.data).toHaveLength(1);
    expect(result.data![0].title).toContain('Malicious NuGet');
  });
});

describe('wiz/blog-security — author extraction', () => {
  it('returns clean author names, skipping avatar links and deduping', async () => {
    // Live shape (2026-12): each article's author <a> appears twice — once
    // wrapping the avatar <picture> (its textContent is hidden <noscript>
    // markup) and once as the plain-text byline.
    document.body.innerHTML = `
      <article>
        <a href="/blog/sample-post"><h3>Sample Security Post</h3></a>
        <a href="/authors/snegha"><picture><source srcSet="https://www.datocms-assets.com/avatar.png?fm=webp 100w"><img src="https://www.datocms-assets.com/avatar.png" alt=""></picture></a>
        <a href="/authors/hen-perez"><span>&lt;picture&gt;&lt;source srcSet="https://www.datocms-assets.com/a.png"&gt;&lt;/picture&gt;</span></a>
        <a href="/authors/snegha">Snegha Ramnarayanan</a>
        <a href="/authors/hen-perez">Hen Perez</a>
        <a href="/authors/snegha">Snegha Ramnarayanan</a>
        <time dateTime="2026-11-24T08:00:03-05:00">Nov 24, 2026</time>
        <p class="text-sm line-clamp-3">An excerpt that summarises the post.</p>
      </article>`;
    const connector = loadConnectorDef('wiz-blog-security.yaml');
    const code = resolveEvalCode(connector, { tag: 'security' });
    const rows = await runEvalCode<Record<string, unknown>[]>(code, { fetchImpl: vi.fn() });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      title: 'Sample Security Post',
      slug: 'sample-post',
      url: 'https://www.wiz.io/blog/sample-post',
      publishedAt: '2026-11-24T08:00:03-05:00',
      excerpt: 'An excerpt that summarises the post.',
      authors: 'Snegha Ramnarayanan, Hen Perez',
    });
    expect(String(rows[0].authors)).not.toContain('<');
    expect(String(rows[0].authors)).not.toContain('datocms');
  });
});

describe('tldrsec/newsletter — remix context extraction (regression lock)', () => {
  it('maps paginatedPosts to news rows', async () => {
    (window as unknown as Record<string, unknown>).__remixContext = {
      state: {
        loaderData: {
          'routes/t/$category': {
            paginatedPosts: {
              posts: [
                {
                  web_title: '[tl;dr sec] #355 - Cyber Chaos Monkey',
                  slug: 'tldr-sec-355',
                  override_scheduled_at: '2026-11-19T15:30:00.000Z',
                  created_at: '2026-11-12T03:49:10Z',
                  web_subtitle: 'Shopify AI agent summary',
                  authors: [{ name: 'Clint Gibler' }],
                  content_tags: [{ display: 'Newsletter' }],
                },
              ],
            },
          },
        },
      },
    };
    const connector = loadConnectorDef('tldrsec-newsletter.yaml');
    const code = resolveEvalCode(connector, {});
    const rows = await runEvalCode<Record<string, unknown>[]>(code, { fetchImpl: vi.fn() });
    expect(rows).toEqual([
      {
        title: '[tl;dr sec] #355 - Cyber Chaos Monkey',
        slug: 'tldr-sec-355',
        url: 'https://tldrsec.com/p/tldr-sec-355',
        publishedAt: '2026-11-19T15:30:00.000Z',
        excerpt: 'Shopify AI agent summary',
        authors: 'Clint Gibler',
        tags: 'Newsletter',
      },
    ]);
  });
});

describe('trailofbits/blog — RSS extraction without feed categories', () => {
  function rssFetch(calls: string[], ok = true, status = 200) {
    return vi.fn(async (url: string) => {
      calls.push(String(url));
      return { ok, status, text: async () => TOB_RSS };
    });
  }

  it('parses main feed items (tags empty when the feed has none)', async () => {
    const connector = loadConnectorDef('trailofbits-blog.yaml');
    const code = resolveEvalCode(connector, { tag: '' });
    const calls: string[] = [];
    const rows = await runEvalCode<Record<string, unknown>[]>(code, { fetchImpl: rssFetch(calls) });
    expect(calls).toEqual(['https://blog.trailofbits.com/index.xml']);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      title: 'Lattice cryptography FAQ',
      url: 'https://blog.trailofbits.com/2026/12/01/lattice-cryptography-faq/',
      published: 'Tue, 01 Dec 2026 13:30:00 -0500',
      tags: '',
    });
    expect(String(rows[0].summary)).toContain('not break lattice-based cryptography');
    expect(String(rows[0].summary)).not.toContain('<');
  });

  it('fetches the category feed when a tag is given and labels rows with it', async () => {
    const connector = loadConnectorDef('trailofbits-blog.yaml');
    const code = resolveEvalCode(connector, { tag: 'cryptography' });
    const calls: string[] = [];
    const rows = await runEvalCode<Record<string, unknown>[]>(code, { fetchImpl: rssFetch(calls) });
    expect(calls).toEqual(['https://blog.trailofbits.com/categories/cryptography/index.xml']);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.tags === 'cryptography')).toBe(true);
  });

  it('throws an actionable error for an unknown category', async () => {
    const connector = loadConnectorDef('trailofbits-blog.yaml');
    const code = resolveEvalCode(connector, { tag: 'not-a-real-tag' });
    const calls: string[] = [];
    await expect(
      runEvalCode<Record<string, unknown>[]>(code, { fetchImpl: rssFetch(calls, false, 404) }),
    ).rejects.toThrow(/not-a-real-tag/);
  });
});
