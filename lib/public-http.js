// Fixed public endpoints only. Never sends account credentials.
export async function publicFetch(url, { text = false, timeoutMs = 3500 } = {}) {
  const origin = new URL(url).origin;
  const signal = AbortSignal.timeout(timeoutMs);
  let response;
  for (let redirects=0; redirects<4; redirects++) {
    const headers = {Accept:text?'application/rss+xml, application/atom+xml, application/xml, text/xml':'application/json'};
    if (new URL(url).hostname === 'api.coingecko.com' && process.env.COINGECKO_DEMO_API_KEY) {
      headers['x-cg-demo-api-key'] = process.env.COINGECKO_DEMO_API_KEY;
    }
    response = await fetch(url, {signal,redirect:'manual',headers});
    if (![301,302,303,307,308].includes(response.status)) break;
    const next = new URL(response.headers.get('location'),url);
    if (next.origin!==origin || next.username || next.password) throw Error('cross_origin_redirect');
    url=next.href;
  }
  if (!response.ok) throw Error(`http_${response.status}`);
  const body = await response.text();
  if (body.length > 4000000) throw Error('response_too_large');
  if (text) return body;
  try { return JSON.parse(body); } catch { throw Error('invalid_json'); }
}
