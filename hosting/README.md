# Hosting: optional gateway for other people

`cloudflare-worker.js` is a small Cloudflare Worker that sits in front of any
OpenAI-compatible upstream (Ollama on a VPS, llama.cpp, vLLM, a paid API).

Why use it: the extension ships with **no key at all**, so anyone who uses your
gateway never sees your upstream key, and the Worker's per-IP limiter keeps your
bill bounded. It also pins the model and caps `max_tokens`, so a user cannot ask
for 32k output on your account.

## Deploy

```bash
npm i -g wrangler
wrangler login
cd hosting
# edit wrangler.toml: UPSTREAM, MODEL, LIMIT_PER_MIN, MAX_TOKENS
wrangler deploy
wrangler secret put API_KEY      # the real upstream key — stays inside Cloudflare
wrangler secret put APP_TOKEN     # optional shared code users paste as "API key"
```

Local test:

```bash
wrangler dev            # http://127.0.0.1:8787/v1
curl -s http://127.0.0.1:8787/v1/models
```

## Users configure it as a custom provider

In the extension: **Settings → Quick setup → OpenAI-compatible API**

| Field | Value |
|---|---|
| URL | `https://vtc-translate-gateway.<account>.workers.dev/v1` |
| Model | whatever `MODEL` is set to |
| API key | the `APP_TOKEN` value, if you set one |

## What it does and does not protect

- ✅ Your upstream API key never reaches the browser.
- ✅ The gateway costs are bounded per IP per minute.
- ✅ Users cannot change the model or ask for huge outputs.
- ⚠️ It is not authentication: if you publish the URL and the `APP_TOKEN`, anyone
  can use it up to the rate limit. Rotate `APP_TOKEN` to cut people off, or put
  Cloudflare Access in front for real user accounts.
