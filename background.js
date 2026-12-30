// VTC Translate — background service worker.
// All network calls live here: with host_permissions "<all_urls>" a service-worker
// fetch is not subject to CORS, so the extension can reach the loopback tunnel
// (127.0.0.1:8171-8173) and https://inference.vtc-services.net alike.

// Provider presets used by the setup wizard. No secrets live in this file:
// every API key belongs to the person running the extension.
const PRESETS = {
  vtc: {
    name: 'VTC model via llama.cpp', url: 'http://127.0.0.1:8090/v1',
    model: 'hy-mt3-uk',
    doc: 'https://huggingface.co/Mdavis99/Hy-MT3-1.8B-UK',
    hint: 'Our 1.8B EN↔UK fine-tune (1.2 GB). Start it with `vtc-llama serve` — see the README.'
  },
  ollama: {
    name: 'Ollama (local)', url: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:7b-instruct',
    doc: 'https://ollama.com/download', hint: 'Start the Ollama app once, then run: ollama pull qwen2.5:7b-instruct'
  },
  lmstudio: {
    name: 'LM Studio (local)', url: 'http://127.0.0.1:1234/v1', model: 'qwen2.5-7b-instruct',
    doc: 'https://lmstudio.ai', hint: 'In LM Studio: load a model, then start the local server (Developer tab).'
  },
  llamacpp: {
    name: 'llama.cpp server (local)', url: 'http://127.0.0.1:8080/v1', model: 'local-model',
    doc: 'https://github.com/ggml-org/llama.cpp', hint: 'llama-server -m model.gguf -c 8192 --port 8080'
  },
  vllm: {
    name: 'vLLM (local or LAN)', url: 'http://127.0.0.1:8000/v1', model: 'local-model',
    doc: 'https://docs.vllm.ai', hint: 'vllm serve <model> --port 8000'
  },
  custom: {
    name: 'OpenAI-compatible API', url: 'https://api.example.com/v1', model: '',
    doc: '', hint: 'Any /v1/chat/completions endpoint: a hosted API, a gateway, or another machine on your network.'
  }
};

const DEFAULTS = {
  settings: {
    backendId: 'ollama',        // default backend
    providerId: 'ollama',       // preset that created the default backend
    target: 'English',          // 'auto' = Cyrillic ? English : Ukrainian
    bubble: true,               // show the bubble on text selection
    concurrency: 3,             // parallel requests when translating a page
    highlight: false,           // outline translated elements
    skipCode: true,             // skip <code>/<pre> blocks
    autoPush: true,             // panel: fill the page's chat box as you type
    setupDone: false            // setup wizard completed
  },
  backends: [
    {
      id: 'ollama',
      name: 'Ollama (local)',
      url: 'http://127.0.0.1:11434/v1',
      model: 'qwen2.5:7b-instruct',
      key: '',
      kind: 'generic',
      temperature: 0.2, topP: 0.9, maxTokens: 2048,
      noThink: true,
      timeoutSec: 180
    }
  ]
};

const MT3_PROMPT =
  'Translate the following text into {target}. Note that you should **only output the translated result ' +
  'without any additional explanation**:\n\n{text}';

const GENERIC_SYSTEM =
  'You are a precise translation engine. Translate the text into {target}. Output only the translation — ' +
  'no commentary, no quotes, no explanations. Preserve line breaks, formatting and emoji.';

// ---------- storage ----------

async function getConfig() {
  const { vtcConfig } = await chrome.storage.local.get('vtcConfig');
  if (!vtcConfig || !Array.isArray(vtcConfig.backends) || !vtcConfig.backends.length) return structuredClone(DEFAULTS);
  // merge in any new default settings keys
  const merged = { settings: { ...DEFAULTS.settings, ...vtcConfig.settings }, backends: vtcConfig.backends };
  // configs saved before the setup wizard existed are already configured
  if (vtcConfig.settings == null || vtcConfig.settings.setupDone === undefined) merged.settings.setupDone = true;
  return merged;
}

async function saveConfig(cfg) {
  await chrome.storage.local.set({ vtcConfig: cfg });
}

async function seed() {
  const { vtcConfig } = await chrome.storage.local.get('vtcConfig');
  if (!vtcConfig || !Array.isArray(vtcConfig.backends) || !vtcConfig.backends.length) {
    await saveConfig(structuredClone(DEFAULTS));
  }
}

// ---------- context menus + commands ----------

function buildMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: 'vtc-selection', title: 'Translate selection with VTC', contexts: ['selection'] });
    chrome.contextMenus.create({ id: 'vtc-page', title: 'Translate page with VTC', contexts: ['page'] });
    chrome.contextMenus.create({ id: 'vtc-restore', title: 'Restore original text', contexts: ['page'] });
  });
}

chrome.runtime.onInstalled.addListener(async (details) => {
  await seed();
  buildMenus();
  // First run: open the setup wizard so nobody has to find it.
  if (details && details.reason === 'install') {
    const url = chrome.runtime.getURL('options.html?setup=1');
    chrome.tabs.create({ url }).catch(() => {
      chrome.windows.create({ url, type: 'popup', width: 820, height: 860 }).catch(() => {});
    });
  }
});
chrome.runtime.onStartup.addListener(async () => { await seed(); });

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!tab || tab.id == null) return;
  const type = info.menuItemId === 'vtc-selection' ? 'translate-selection-cmd'
    : info.menuItemId === 'vtc-page' ? 'translate-page-cmd'
    : 'restore-page-cmd';
  chrome.tabs.sendMessage(tab.id, { type }).catch(() => {});
});

chrome.commands.onCommand.addListener(async (command) => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => []);
  const tabId = tab ? tab.id : await lastTabId();
  if (tabId == null) return;
  const type = command === 'translate-page' ? 'translate-page-cmd' : 'translate-selection-cmd';
  chrome.tabs.sendMessage(tabId, { type }).catch(() => {});
});

// ---------- backend call ----------

function baseUrl(b) { return b.url.replace(/\/+$/, ''); }

function buildBody(b, text, target) {
  const messages = [];
  if (b.kind === 'generic') {
    messages.push({ role: 'system', content: GENERIC_SYSTEM.replace('{target}', target) });
    messages.push({ role: 'user', content: text });
  } else {
    messages.push({ role: 'user', content: MT3_PROMPT.replace('{target}', target).replace('{text}', text) });
  }
  const body = { model: b.model, messages, temperature: b.temperature ?? 0.3, max_tokens: b.maxTokens || 1024, stream: false };
  if (b.topP) body.top_p = b.topP;
  if (b.topK) body.top_k = b.topK;
  if (b.repPenalty) body.repetition_penalty = b.repPenalty;
  if (b.noThink) body.chat_template_kwargs = { enable_thinking: false };
  return body;
}

function clean(text) {
  let out = (text || '').trim();
  const fence = out.match(/^```[a-zA-Z]*\n([\s\S]*?)\n```$/);
  if (fence) out = fence[1].trim();
  return out;
}

// 'auto' must be resolved before it reaches the model: a literal "translate into auto"
// confuses every model and hid the Ukrainian/Russian retry guard.
function resolveTarget(text, target) {
  if (target && target !== 'auto') return target;
  const cyr = (String(text).match(/[\u0400-\u04FF]/g) || []).length;
  const lat = (String(text).match(/[A-Za-z]/g) || []).length;
  return cyr > lat * 0.25 ? 'English' : 'Ukrainian';
}

async function callBackend(b, text, target) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), (b.timeoutSec || 90) * 1000);

  async function once(body) {
    const headers = { 'Content-Type': 'application/json' };
    if (b.key) headers['Authorization'] = 'Bearer ' + b.key;
    const res = await fetch(baseUrl(b) + '/chat/completions', {
      method: 'POST', headers, body: JSON.stringify(body), signal: ac.signal
    });
    const raw = await res.text();
    if (!res.ok) throw new Error('HTTP ' + res.status + ' — ' + raw.slice(0, 300));
    let j;
    try { j = JSON.parse(raw); } catch { throw new Error('Non-JSON reply: ' + raw.slice(0, 200)); }
    const msg = j.choices && j.choices[0] && (j.choices[0].message || j.choices[0]);
    const out = clean(typeof msg?.content === 'string' ? msg.content : msg?.text);
    if (!out) throw new Error('Empty translation returned');
    return out;
  }

  try {
    const body = buildBody(b, text, target);
    const out = await once(body);
    // Models occasionally slip into Russian inside a Ukrainian answer
    // ("Спасибо за обновление."). One colder retry with an explicit nudge fixes it.
    const RU_TELL = /[ыэёъЫЭЁЪ]|\b(что|чтобы|это|куда|очень|сейчас|тоже|ещё|если|когда|спасибо|обновление|пожалуйста)\b/i;
    if (target === 'Ukrainian' && RU_TELL.test(out)) {
      try {
        const nudge = ' Use Ukrainian only — never Russian words such as "что", "спасибо", "это", "пожалуйста".';
        const retryBody = {
          ...body,
          temperature: 0.1,
          messages: (body.messages || []).map((m, i) =>
            i === 0 ? { ...m, content: m.content + nudge } : m)
        };
        const retry = await once(retryBody);
        if (!RU_TELL.test(retry)) return retry;
      } catch { /* keep the first answer */ }
    }
    return out;
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('Timed out after ' + (b.timeoutSec || 90) + 's');
    if (String(e.message).includes('Failed to fetch')) {
      throw new Error('Cannot reach ' + baseUrl(b) + ' — open Settings and check the provider URL, and make sure the model server is running.');
    }
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

// ---------- last-seen tab registry ----------
// Comet (Chromium fork) sometimes reports no windows/tabs through chrome.tabs.query,
// but sender.tab is always populated for content-script messages. Content scripts
// announce themselves; the panel asks for the most recent one.

async function noteHello(tabId, info) {
  if (tabId == null) return;
  const { vtcTabs } = await chrome.storage.session.get('vtcTabs').catch(() => ({ vtcTabs: {} }));
  const map = vtcTabs || {};
  map[tabId] = { url: info.url || '', title: info.title || '', ts: Date.now() };
  // keep the registry small
  const ids = Object.keys(map);
  if (ids.length > 40) {
    ids.sort((a, b) => map[a].ts - map[b].ts).slice(0, ids.length - 40).forEach(id => delete map[id]);
  }
  await chrome.storage.session.set({ vtcTabs: map });
}

async function lastTabId() {
  const { vtcTabs } = await chrome.storage.session.get('vtcTabs').catch(() => ({ vtcTabs: {} }));
  const map = vtcTabs || {};
  const ids = Object.keys(map).sort((a, b) => map[b].ts - map[a].ts);
  return ids.length ? Number(ids[0]) : null;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg.type === 'vtc-hello') {
    noteHello(sender.tab && sender.tab.id, msg).finally(() => sendResponse({ ok: true }));
    return true;
  }
});

// ---------- page port relay ----------
// One persistent port per page. The panel sends {type:'relay', action}, the worker
// forwards it to the most recent page port and passes the page's answer back.

const pagePorts = [];
const relayPending = new Map();
let relaySeq = 0;

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'vtc-page') return;
  const entry = { port, info: {}, ts: Date.now() };
  pagePorts.push(entry);
  if (pagePorts.length > 20) pagePorts.shift();
  port.onMessage.addListener((m) => {
    if (!m) return;
    if (m.type === 'hello') {
      entry.info = { url: m.url || '', title: m.title || '' };
      entry.ts = Date.now();
    } else if (m.type === 'cmd-reply') {
      const done = relayPending.get(m.reqId);
      if (done) { relayPending.delete(m.reqId); done(m.result); }
    }
  });
  port.onDisconnect.addListener(() => {
    const i = pagePorts.indexOf(entry);
    if (i >= 0) pagePorts.splice(i, 1);
  });
});

function relayToPage(action, text) {
  if (!pagePorts.length) return Promise.resolve({ ok: false, error: 'no page connected' });
  const entry = pagePorts[pagePorts.length - 1];        // most recently active page
  const reqId = ++relaySeq;
  return new Promise((resolve) => {
    relayPending.set(reqId, resolve);
    try {
      entry.port.postMessage({ type: 'cmd', action, text, reqId });
    } catch {
      relayPending.delete(reqId);
      return resolve({ ok: false, error: 'page went away' });
    }
    setTimeout(() => {
      if (relayPending.has(reqId)) { relayPending.delete(reqId); resolve({ ok: false, error: 'page did not answer' }); }
    }, 3000);
  });
}

// ---------- messages ----------

const HANDLED = new Set(['get-settings', 'panel-target', 'save-settings', 'translate', 'ping', 'relay', 'presets']);

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  // Only claim the messages we answer: another listener may handle the rest,
  // and answering "unknown" here would race its reply.
  if (!HANDLED.has(msg.type)) return false;
  (async () => {
    try {
      if (msg.type === 'get-settings') {
        sendResponse({ ok: true, config: await getConfig() });
      } else if (msg.type === 'panel-target') {
        // Which tab should the panel drive? Prefer a live query, fall back to the
        // most recent content-script announcement.
        let id = null;
        try {
          const tabs = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
          if (tabs && tabs.length) id = tabs[0].id;
        } catch { /* Comet quirk */ }
        if (id == null) id = await lastTabId();
        sendResponse({ ok: id != null, tabId: id });
      } else if (msg.type === 'save-settings') {
        await saveConfig(msg.config);
        sendResponse({ ok: true });
      } else if (msg.type === 'translate') {
        const cfg = await getConfig();
        const b = cfg.backends.find(x => x.id === msg.backendId)
          || cfg.backends.find(x => x.id === cfg.settings.backendId)
          || cfg.backends[0];
        const texts = Array.isArray(msg.texts) ? msg.texts : [msg.text];
        const translations = [];
        for (const t of texts) translations.push(await callBackend(b, t, resolveTarget(t, msg.target || 'English')));
        sendResponse({ ok: true, translations, backend: b.name });
      } else if (msg.type === 'presets') {
        sendResponse({ ok: true, presets: PRESETS });
      } else if (msg.type === 'relay') {
        sendResponse(await relayToPage(msg.action, msg.text));
      } else if (msg.type === 'ping') {
        const cfg = await getConfig();
        const b = cfg.backends.find(x => x.id === msg.backendId) || cfg.backends[0];
        const headers = {};
        if (b.key) headers['Authorization'] = 'Bearer ' + b.key;
        const res = await fetch(baseUrl(b) + '/models', { headers });
        const j = await res.json().catch(() => ({}));
        const ids = (j.data || j.models || []).map(m => m.id || m.name).filter(Boolean);
        sendResponse({ ok: res.ok, models: ids, status: res.status });
      }
    } catch (e) {
      sendResponse({ ok: false, error: String(e.message || e) });
    }
  })();
  return true; // async
});
