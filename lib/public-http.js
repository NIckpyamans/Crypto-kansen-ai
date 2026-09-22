// Fixed public endpoints only. Never sends account credentials.
export async function publicFetch(url, { text = false, timeoutMs = 3500 } = {}) {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), redirect: 'error',
    headers: { Accept: text ? 'application/rss+xml, application/atom+xml, application/xml, text/xml' : 'application/json' } });
  if (!response.ok) throw Error(`http_${response.status}`);
  const body = await response.text();
  if (body.length > 4000000) throw Error('response_too_large');
  if (text) return body;
  try { return JSON.parse(body); } catch { throw Error('invalid_json'); }
}
