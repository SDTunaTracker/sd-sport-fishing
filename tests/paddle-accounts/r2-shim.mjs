// In-memory stand-in for a Cloudflare R2 binding (put/get/delete), for tests and the local dev server.
export function createR2() {
  const m = new Map();
  return {
    _map: m,
    async put(key, value, opts) { m.set(key, { buf: new Uint8Array(value instanceof ArrayBuffer ? value : await new Response(value).arrayBuffer()), meta: opts && opts.httpMetadata }); },
    async get(key) { const o = m.get(key); return o ? { body: o.buf, httpMetadata: o.meta } : null; },
    async delete(key) { m.delete(key); },
  };
}
