const tagFilter = '${{ args.tag }}';

// The main RSS feed no longer carries <category> elements, so in-feed
// tag filtering matches nothing. Category feeds are the live taxonomy:
// https://blog.trailofbits.com/categories/<tag>/index.xml (404 if unknown).
const feedUrl = tagFilter
  ? 'https://blog.trailofbits.com/categories/' + encodeURIComponent(tagFilter.toLowerCase()) + '/index.xml'
  : 'https://blog.trailofbits.com/index.xml';

const resp = await fetch(feedUrl);
if (!resp.ok) {
  throw new Error(tagFilter
    ? 'Trail of Bits has no category "' + tagFilter + '" (HTTP ' + resp.status + ' from ' + feedUrl + ') — check the category slug at https://blog.trailofbits.com/categories/'
    : 'Failed to fetch RSS feed: ' + resp.status);
}

const xml = await resp.text();
const doc = new DOMParser().parseFromString(xml, 'application/xml');

const parserError = doc.querySelector('parsererror');
if (parserError) throw new Error('RSS XML parse error: ' + parserError.textContent);

const items = doc.querySelectorAll('item');

const rows = [];
for (const item of items) {
  // Older feeds carried <category> tags; keep them when present, and
  // label category-feed rows with the requested category otherwise.
  const categories = Array.from(item.querySelectorAll('category'));
  const feedTags = categories.map(c => (c.textContent || '').trim()).filter(Boolean).join(', ');
  const tags = feedTags || tagFilter.toLowerCase();

  const title = (item.querySelector('title')?.textContent ?? '').trim();
  const url = (item.querySelector('link')?.textContent ?? '').trim();
  const published = (item.querySelector('pubDate')?.textContent ?? '').trim();

  const descHtml = item.querySelector('description')?.textContent ?? '';
  const tmp = document.createElement('div');
  tmp.innerHTML = descHtml;
  const summary = (tmp.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 300);

  rows.push({ title, url, published, summary, tags });
}

return rows;
