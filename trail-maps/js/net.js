// Fetch with a per-attempt timeout and retries. Some tile servers (Planetary Computer,
// GitHub's raw file host) occasionally leave a request hanging with no reply; the
// browser never times those out, so one stuck tile would stop a print from finishing.
const RETRY_STATUS = new Set([408, 429, 500, 502, 503, 504]);

export async function fetchRetry(url, init = {}, { timeout = 30000, tries = 4 } = {}) {
  const outer = init.signal;
  for (let i = 1; ; i++) {
    if (outer?.aborted) throw outer.reason ?? new DOMException('Aborted', 'AbortError');
    const signal = outer ? AbortSignal.any([outer, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout);
    try {
      const res = await fetch(url, { ...init, signal });
      if (!RETRY_STATUS.has(res.status) || i >= tries) return res;
    } catch (e) {
      if (outer?.aborted || i >= tries) throw e;
    }
    await new Promise(r => setTimeout(r, 500 * 2 ** (i - 1)));   // 0.5, 1, 2 s
  }
}

// `net://<real url>` tiles go through fetchRetry (registered in main.js).
export const NET = 'net://';
export const unwrapNet = url => url.startsWith(NET) ? url.slice(NET.length) : url;

let emptyPng = null;
async function emptyTile() {
  if (!emptyPng) {
    const c = new OffscreenCanvas(1, 1);
    c.getContext('2d');                                // convertToBlob throws on a canvas that never had a context
    emptyPng = await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer();
  }
  return emptyPng.slice(0);
}

let registered = false;
export function registerNet() {
  if (registered) return;
  registered = true;
  maplibregl.addProtocol('net', async (params, abort) => {
    const res = await fetchRetry(unwrapNet(params.url), { signal: abort.signal });
    if (res.status === 204 || res.status === 404) return { data: await emptyTile() };   // no imagery here
    if (!res.ok) throw new Error(`tile ${res.status}`);
    return { data: await res.arrayBuffer() };
  });
}

// PMTiles source whose range requests also time out and retry.
export function retryingPmtilesSource(url) {
  class RetrySource extends pmtiles.FetchSource {
    async getBytes(offset, length, signal, etag) {
      for (let i = 1; ; i++) {
        if (signal?.aborted) throw signal.reason ?? new DOMException('Aborted', 'AbortError');
        const t = AbortSignal.timeout(30000);
        try {
          return await super.getBytes(offset, length, signal ? AbortSignal.any([signal, t]) : t, etag);
        } catch (e) {
          if (signal?.aborted || i >= 4 || e instanceof pmtiles.EtagMismatch) throw e;
        }
        await new Promise(r => setTimeout(r, 500 * 2 ** (i - 1)));
      }
    }
  }
  return new RetrySource(url);
}
