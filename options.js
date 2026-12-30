const LANGS = ['auto', 'English', 'Ukrainian', 'Spanish', 'French', 'German', 'Italian', 'Portuguese',
  'Polish', 'Dutch', 'Turkish', 'Japanese', 'Korean', 'Chinese (Simplified)', 'Arabic', 'Hebrew', 'Hindi', 'Russian'];

let cfg = null;
let presets = {};
let presetKey = 'ollama';
const $ = (id) => document.getElementById(id);

async function load() {
  const r = await chrome.runtime.sendMessage({ type: 'get-settings' });
  cfg = r.config;
  const p = await chrome.runtime.sendMessage({ type: 'presets' });
  presets = (p && p.presets) || {};
  render();
  initWizard();
}

function render() {
  $('defBackend').innerHTML = cfg.backends.map(b =>
    `<option value="${b.id}" ${b.id === cfg.settings.backendId ? 'selected' : ''}>${b.name}</option>`).join('');
  $('defTarget').innerHTML = LANGS.map(l =>
    `<option value="${l}" ${l === cfg.settings.target ? 'selected' : ''}>${l === 'auto' ? 'Auto (EN↔UK)' : l}</option>`).join('');
  $('conc').value = cfg.settings.concurrency ?? 3;
  $('bubble').checked = cfg.settings.bubble !== false;
  $('autopush').checked = cfg.settings.autoPush !== false;
  $('highlight').checked = !!cfg.settings.highlight;
  $('skipCode').checked = cfg.settings.skipCode !== false;

  const wrap = $('backends');
  wrap.innerHTML = '';
  cfg.backends.forEach((b, i) => wrap.appendChild(backendCard(b, i)));
}

// ---------- setup wizard ----------

function initWizard() {
  const forced = new URLSearchParams(location.search).get('setup') === '1';
  const show = forced || cfg.settings.setupDone !== true;
  $('setup').classList.toggle('hidden', !show);
  if (!show && !cfg.settings.providerId) return;

  presetKey = cfg.settings.providerId && presets[cfg.settings.providerId] ? cfg.settings.providerId : 'ollama';
  const current = cfg.backends.find(b => b.id === 'primary');
  $('setupUrl').value = current ? current.url : presets[presetKey].url;
  $('setupModel').value = current ? current.model : presets[presetKey].model;
  $('setupKey').value = current ? (current.key || '') : '';
  paintPresets();
}

function paintPresets() {
  const wrap = $('presetBtns');
  wrap.innerHTML = '';
  Object.entries(presets).forEach(([key, p]) => {
    const b = document.createElement('button');
    b.className = 'preset' + (key === presetKey ? ' sel' : '');
    b.innerHTML = `<strong>${p.name}</strong><div class="hint">${p.url.replace(/^https?:\/\//, '')}</div>`;
    b.onclick = () => {
      presetKey = key;
      $('setupUrl').value = p.url;
      $('setupModel').value = p.model;
      paintPresets();
    };
    wrap.appendChild(b);
  });
  const p = presets[presetKey] || {};
  $('presetHint').innerHTML = (p.hint || '') +
    (p.doc ? ` &nbsp;<a href="${p.doc}" target="_blank" rel="noreferrer">Get ${p.name}</a>` : '');
}

function wizardBackend() {
  const p = presets[presetKey] || {};
  const model = $('setupModel').value.trim();
  return {
    id: 'primary',
    name: p.name || 'My provider',
    url: $('setupUrl').value.trim(),
    model,
    key: $('setupKey').value.trim(),
    // Hy-MT3 models expect their own model-card prompt; everything else gets the generic one.
    kind: /hy-?mt3/i.test(model) ? 'mt3' : 'generic',
    temperature: /hy-?mt3/i.test(model) ? 0.7 : 0.2,
    topP: /hy-?mt3/i.test(model) ? 0.6 : 0.9,
    topK: /hy-?mt3/i.test(model) ? 20 : undefined,
    repPenalty: /hy-?mt3/i.test(model) ? 1.05 : undefined,
    maxTokens: 2048,
    noThink: !/hy-?mt3/i.test(model),
    timeoutSec: 180
  };
}

function wizardConfig() {
  const b = wizardBackend();
  const rest = cfg.backends.filter(x => x.id !== 'primary');
  return {
    settings: {
      backendId: 'primary',
      providerId: presetKey,
      target: $('defTarget').value || 'auto',
      concurrency: Number($('conc').value) || 3,
      bubble: $('bubble').checked,
      autoPush: $('autopush').checked,
      highlight: $('highlight').checked,
      skipCode: $('skipCode').checked,
      setupDone: false
    },
    backends: [b, ...rest.filter(x => x.id !== cfg.settings.backendId || rest.length === 0)]
  };
}

$('setupTest').onclick = async () => {
  const st = $('setupStatus');
  st.className = 'status';
  st.textContent = 'Testing…';
  const config = wizardConfig();
  await chrome.runtime.sendMessage({ type: 'save-settings', config });
  cfg = (await chrome.runtime.sendMessage({ type: 'get-settings' })).config;
  const r = await chrome.runtime.sendMessage({ type: 'ping', backendId: 'primary' });
  if (r.ok && r.models && r.models.length) {
    st.className = 'status';
    st.textContent = '✓ Connected — models: ' + r.models.join(', ');
  } else {
    st.className = 'status bad';
    st.textContent = '⚠ ' + (r.error || ('HTTP ' + r.status)) +
      ' — is the server running and the URL ending in /v1?';
  }
};

$('setupSave').onclick = async () => {
  const st = $('setupStatus');
  const config = wizardConfig();
  config.settings.setupDone = true;
  const r = await chrome.runtime.sendMessage({ type: 'save-settings', config });
  if (!r.ok) { st.className = 'status bad'; st.textContent = '⚠ ' + r.error; return; }
  cfg = (await chrome.runtime.sendMessage({ type: 'get-settings' })).config;
  render();
  $('setup').classList.add('hidden');
  $('saveStatus').textContent = 'Setup complete — select text in any page to try it.';
  setTimeout(() => { $('saveStatus').textContent = ''; }, 4000);
};

// ---------- backend cards ----------

function field(label, value, key, idx, opts = {}) {
  const id = `f-${idx}-${key}`;
  return `<div><label for="${id}">${label}</label>
    <input id="${id}" data-idx="${idx}" data-key="${key}" type="${opts.type || 'text'}"
      ${opts.step ? `step="${opts.step}" min="${opts.min ?? 0}"` : ''} value="${String(value ?? '').replace(/"/g, '&quot;')}"></div>`;
}

function backendCard(b, idx) {
  const el = document.createElement('div');
  el.className = 'card';
  el.innerHTML = `
    <div class="behead">
      <strong>${b.name || '(unnamed)'}</strong>
      <span class="tag">${b.kind === 'mt3' ? 'Hy-MT3 prompt' : 'generic prompt'}</span>
      <span class="tag">${b.url}</span>
      <button data-act="test" data-idx="${idx}">Test</button>
      <button data-act="del" data-idx="${idx}" class="danger">Delete</button>
    </div>
    <div class="grid g2">
      ${field('Name', b.name, 'name', idx)}
      ${field('Base URL (…/v1)', b.url, 'url', idx)}
    </div>
    <div class="grid g2" style="margin-top:10px">
      ${field('Model id', b.model, 'model', idx)}
      ${field('API key (optional)', b.key, 'key', idx)}
    </div>
    <div class="grid g6" style="margin-top:10px">
      ${field('Temp', b.temperature, 'temperature', idx, { type: 'number', step: 0.05 })}
      ${field('Top P', b.topP, 'topP', idx, { type: 'number', step: 0.05 })}
      ${field('Top K', b.topK, 'topK', idx, { type: 'number', step: 1 })}
      ${field('Rep pen', b.repPenalty, 'repPenalty', idx, { type: 'number', step: 0.01 })}
      ${field('Max tok', b.maxTokens, 'maxTokens', idx, { type: 'number', step: 64 })}
      ${field('Timeout s', b.timeoutSec, 'timeoutSec', idx, { type: 'number', step: 10 })}
    </div>
    <div class="grid g2" style="margin-top:10px">
      <div>
        <label>Prompt template</label>
        <select data-idx="${idx}" data-key="kind">
          <option value="generic" ${b.kind !== 'mt3' ? 'selected' : ''}>generic — “translation engine” system prompt</option>
          <option value="mt3" ${b.kind === 'mt3' ? 'selected' : ''}>mt3 — Hy-MT3 model-card prompt</option>
        </select>
      </div>
      <div class="check" style="align-self:end; padding-bottom:6px">
        <input type="checkbox" id="nt-${idx}" data-idx="${idx}" data-key="noThink" ${b.noThink ? 'checked' : ''}>
        <label for="nt-${idx}">Disable thinking (vLLM chat_template_kwargs)</label>
      </div>
    </div>
    <div class="status" id="st-${idx}"></div>`;
  return el;
}

// collect edits into cfg
document.addEventListener('input', (e) => {
  const t = e.target;
  if (t.dataset && t.dataset.idx !== undefined && t.dataset.key) {
    const b = cfg.backends[Number(t.dataset.idx)];
    const key = t.dataset.key;
    if (!b) return;
    if (t.type === 'checkbox') b[key] = t.checked;
    else if (t.type === 'number') b[key] = t.value === '' ? undefined : Number(t.value);
    else b[key] = t.value;
  }
});

document.addEventListener('click', async (e) => {
  const t = e.target;
  if (t.dataset && t.dataset.act === 'del') {
    cfg.backends.splice(Number(t.dataset.idx), 1);
    render();
  } else if (t.dataset && t.dataset.act === 'test') {
    const idx = Number(t.dataset.idx);
    const st = $(`st-${idx}`);
    st.className = 'status';
    st.textContent = 'Testing…';
    await chrome.runtime.sendMessage({ type: 'save-settings', config: collect() });
    const r = await chrome.runtime.sendMessage({ type: 'ping', backendId: cfg.backends[idx].id });
    if (r.ok && r.models && r.models.length) {
      st.className = 'status';
      st.textContent = 'OK — models: ' + r.models.join(', ');
    } else {
      st.className = 'status bad';
      st.textContent = '⚠ ' + (r.error || ('HTTP ' + r.status));
    }
  }
});

function collect() {
  return {
    settings: {
      backendId: $('defBackend').value,
      providerId: cfg.settings.providerId,
      target: $('defTarget').value,
      concurrency: Number($('conc').value) || 3,
      bubble: $('bubble').checked,
      autoPush: $('autopush').checked,
      highlight: $('highlight').checked,
      skipCode: $('skipCode').checked,
      setupDone: cfg.settings.setupDone === true
    },
    backends: cfg.backends
  };
}

$('add').onclick = () => {
  cfg.backends.push({
    id: 'b' + Date.now().toString(36),
    name: 'New backend', url: 'http://127.0.0.1:8080/v1', model: '', key: '',
    kind: 'generic', temperature: 0.3, topP: 0.95, topK: 0, repPenalty: 0, maxTokens: 1024,
    timeoutSec: 90
  });
  render();
};

$('save').onclick = async () => {
  const r = await chrome.runtime.sendMessage({ type: 'save-settings', config: collect() });
  const st = $('saveStatus');
  st.textContent = r.ok ? 'Saved.' : '⚠ ' + r.error;
  st.className = r.ok ? 'status' : 'status bad';
  setTimeout(() => { st.textContent = ''; }, 2000);
};

$('reset').onclick = async () => {
  if (!confirm('Reset all settings and backends to defaults?')) return;
  await chrome.storage.local.remove('vtcConfig');
  await load();
  $('saveStatus').textContent = 'Defaults restored (press Save to persist).';
};

load();
