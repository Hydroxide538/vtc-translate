/**
 * VTC Translate — optional hosted gateway
 * ---------------------------------------
 * A tiny Cloudflare Worker in front of any OpenAI-compatible upstream.
 *
 * Why: let people use your hosted inference without ever seeing your API key,
 * and keep your gateway cheap by rate-limiting it per IP and capping output size.
 *
 * Deploy (5 minutes):
 *   1. npm i -g wrangler && wrangler login
 *   2. cd hosting && wrangler deploy
 *   3. wrangler secret put API_KEY        # the real upstream key — never leaves Cloudflare
 *      wrangler secret put APP_TOKEN      # optional: a shared code users paste as "API key"
 *   4. wrangler dev                       # local test at http://127.0.0.1:8787/v1
 *
 * In the extension: Settings -> Quick setup -> "OpenAI-compatible API"
 *   URL   = https://<worker>.<account>.workers.dev/v1
 *   Model = vtc-inference        (or whatever MODEL below says)
 *   Key   = the APP_TOKEN value, if you set one
 */

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (req.method === 'OPTIONS') return cors(new Response(null, { status: 204 }));
    if (!url.pathname.startsWith('/v1/')) return cors(json({ error: 'use /v1/chat/completions' }, 404));

    // Optional shared code so the public URL alone is not enough.
    const given = req.headers.get('x-vtc-token') ||
      (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
    if (env.APP_TOKEN && given !== env.APP_TOKEN) return cors(json({ error: 'invalid token' }, 401));

    // Per-IP budget (default 20 requests / minute) — this is what protects the gateway.
    const ip = req.headers.get('cf-connecting-ip') || 'unknown';
    const limiter = env.LIMITER.get(env.LIMITER.idFromName(ip));
    const { allowed } = await (await limiter.fetch('https://limiter/check')).json();
    if (!allowed) return cors(json({ error: 'rate limited — try again in a minute' }, 429));

    // Clamp the body: nobody gets to ask for 32k tokens on your bill.
    let body = null;
    if (req.method === 'POST') {
      try { body = await req.json(); } catch { return cors(json({ error: 'invalid JSON' }, 400)); }
      body.max_tokens = Math.min(Number(body.max_tokens) || 512, Number(env.MAX_TOKENS) || 1024);
      if (env.MODEL) body.model = env.MODEL;
      delete body.n;                        // some upstreams 400 on it
    }

    const upstream = await fetch((env.UPSTREAM || '').replace(/\/$/, '') + url.pathname.replace(/^\/v1/, ''), {
      method: req.method,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${env.API_KEY}` },
      body: body ? JSON.stringify(body) : undefined
    });
    const out = new Response(upstream.body, {
      status: upstream.status,
      headers: { 'content-type': upstream.headers.get('content-type') || 'application/json' }
    });
    return cors(out);
  }
};

/** Per-IP sliding minute, stored in a Durable Object (one per client IP). */
export class Limiter {
  constructor(state, env) { this.state = state; this.env = env; }
  async fetch() {
    const now = Date.now();
    let w = (await this.state.storage.get('window')) || { start: now, n: 0 };
    if (now - w.start > 60000) w = { start: now, n: 0 };
    w.n++;
    await this.state.storage.put('window', w);
    return Response.json({ allowed: w.n <= (Number(this.env.LIMIT_PER_MIN) || 20) });
  }
}

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });
}
function cors(res) {
  res.headers.set('access-control-allow-origin', '*');
  res.headers.set('access-control-allow-methods', 'GET,POST,OPTIONS');
  res.headers.set('access-control-allow-headers', 'content-type,authorization,x-vtc-token');
  return res;
}
