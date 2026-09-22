export const NEWS_FEEDS = [
  { name: 'Kraken Blog', url: 'https://blog.kraken.com/feed/', origin: 'https://blog.kraken.com' },
  { name: 'Ethereum Foundation', url: 'https://blog.ethereum.org/feed.xml', origin: 'https://blog.ethereum.org' }
];
const decode = value => value.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/<[^>]*>/g, '')
  .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim();
const field = (s, name) => decode(s.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)<\\/${name}>`, 'i'))?.[1] || '');
export function parseNews(xml, feed, now) {
  if (!/<(?:rss|feed)(?:\s|>)/i.test(xml) || /<!DOCTYPE|<!ENTITY/i.test(xml)) throw Error('invalid_feed');
  const entries = [...xml.matchAll(/<(item|entry)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/gi)];
  const unique = new Map();
  for (const [, , body] of entries.slice(0, 60)) {
    const title = field(body, 'title').slice(0, 220);
    const link = field(body, 'link') || decode(body.match(/<link\b[^>]*href=["']([^"']+)["']/i)?.[1] || '');
    const publishedAt = Date.parse(field(body, 'pubDate') || field(body, 'published') || field(body, 'updated'));
    let url; try { url = new URL(link); } catch { continue; }
    if (!title || url.origin !== feed.origin || url.username || url.password || !Number.isFinite(publishedAt) || publishedAt > now || now - publishedAt > 30 * 86400000) continue;
    unique.set(url.href, { title, url: url.href, source: feed.name, publishedAt, observedAt: now, role: 'context_only' });
  }
  return [...unique.values()].sort((a,b) => b.publishedAt-a.publishedAt).slice(0, 8);
}
