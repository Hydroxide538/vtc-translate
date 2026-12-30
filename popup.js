const LANGS = ['auto', 'English', 'Ukrainian', 'Spanish', 'French', 'German', 'Italian', 'Portuguese',
  'Polish', 'Dutch', 'Turkish', 'Japanese', 'Korean', 'Chinese (Simplified)', 'Arabic', 'Hebrew', 'Hindi', 'Russian'];

const $ = (id) => document.getElementById(id);
const Q = new URLSearchParams(location.search);
const FLOATED = Q.get('floated') === '1';
const PINNED_TAB = Q.get('tab') ? Number(Q.get('tab')) : null;
const DEBOUNCE_MS = 700;

if (FLOATED) document.body.classList.add('floated');

let cfg = null;
let autoPush = true;
let lastTranslation = '';
let lastSource = '';
let timer = null;
let seq = 0;              // guards against out-of-order replies

async function load() {
  const r = await chrome.runtime.sendMessage({ type: 'get-settings' });
  cfg = r.config;
  autoPush = cfg.settings.autoPush !== false;
  $('autopush').checked = autoPush;
  $('target').innerHTML = LANGS.map(l =>
    `<option value="${l}" ${l === cfg.settings.target ? 'selected' : ''}>${l === 'auto' ? 'Auto (EN↔UK)' : l}</option>`).join('');
  $('backend').innerHTML = cfg.backends.map(b =>
    `<option value="${b.id}" ${b.id === cfg.settings.backendId ? 'selected' : ''}>${b.name}</option>`).join('');
  $('backend').onchange = async () => {
    cfg.settings.backendId = $('backend').value;
    await chrome.runtime.sendMessage({ type: 'save-settings', config: cfg });
    if ($('src').value.trim()) schedule(0);
  };
  $('target').onchange = async () => {
    cfg.settings.target = $('target').value;
    await chrome.runtime.sendMessage({ type: 'save-settings', config: cfg });
    if ($('src').value.trim()) schedule(0);
  };
  $('autopush').onchange = async () => {
    autoPush = $('autopush').checked;
    cfg.settings.autoPush = autoPush;
    await chrome.runtime.sendMessage({ type: 'save-settings', config: cfg });
    if (autoPush && lastTranslation) pushToPage(lastTranslation);
  };
  refreshLink();
}

// ---------- tab plumbing ----------

async function targetTabId() {
  if (PINNED_TAB != null) {
    try { await chrome.tabs.get(PINNED_TAB); return PINNED_TAB; } catch { /* closed */ }
  }
  try {
    const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (tab) return tab.id;
  } catch { /* comet quirk */ }
  const all = await chrome.tabs.query({}).catch(() => []);
  const t = all.find(x => x.active) || all[0];
  if (t) return t.id;
  // Comet fallback: ask the background for the last tab that announced itself.
  const b = await chrome.runtime.sendMessage({ type: 'panel-target' }).catch(() => null);
  return b && b.ok ? b.tabId : null;
}

const RELAY_ACTIONS = {
  'chat-status': 'status',
  'chat-set': 'set',
  'chat-send': 'send',
  'translate-page-cmd': 'translate-page',
  'restore-page-cmd': 'restore-page'
};

async function toTab(msg) {
  const id = await targetTabId().catch(() => null);
  if (id != null) {
    try {
      const r = await chrome.tabs.sendMessage(id, msg);
      if (r) return r;
    } catch { /* fall through to the port relay */ }
  }
  // Comet exposes no tab ids, so pages are reached through the worker's port relay.
  const action = RELAY_ACTIONS[msg.type];
  if (!action) return null;
  return chrome.runtime.sendMessage({ type: 'relay', action, text: msg.text }).catch(() => null);
}

async function refreshLink() {
  const r = await toTab({ type: 'chat-status' });
  const link = $('link');
  if (r && r.ok && r.found) {
    link.classList.add('on');
    $('linkText').textContent = 'Linked: ' + r.label;
  } else {
    link.classList.remove('on');
    $('linkText').textContent = r ? 'No chat box on this page' : 'Page not reachable';
  }
  return r;
}

async function pushToPage(text) {
  if (!autoPush || !text) return;
  const r = await toTab({ type: 'chat-set', text });
  if (r && r.ok) {
    $('link').classList.add('on');
    $('linkText').textContent = 'Linked: ' + r.label;
  } else {
    $('link').classList.remove('on');
    $('linkText').textContent = (r && r.error) || 'No chat box on this page';
  }
}

// ---------- on-the-fly translation ----------

function schedule(ms = DEBOUNCE_MS) {
  clearTimeout(timer);
  timer = setTimeout(runTranslate, ms);
}

async function runTranslate() {
  const text = $('src').value.trim();
  if (!text) { lastTranslation = ''; lastSource = ''; setOut('Translation appears here.', true); return; }
  if (text === lastSource) return;
  const mine = ++seq;
  setOut('Translating…', true);
  const r = await chrome.runtime.sendMessage({
    type: 'translate', texts: [text], target: $('target').value, backendId: $('backend').value
  });
  if (mine !== seq) return;                       // a newer keystroke won
  if (r.ok) {
    lastSource = text;
    lastTranslation = r.translations[0];
    setOut(lastTranslation, false);
    $('meta').textContent = r.backend;
    pushToPage(lastTranslation);
  } else {
    setOut('⚠ ' + r.error, true);
  }
}

function setOut(text, muted) {
  $('out').className = muted ? 'muted' : '';
  $('out').textContent = text;
}

$('src').addEventListener('input', () => schedule());
$('src').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    clearTimeout(timer);
    (lastSource === $('src').value.trim() && lastTranslation ? Promise.resolve() : runTranslate())
      .then(sendNow);
  }
});

async function sendNow() {
  if (!lastTranslation) return;
  await pushToPage(lastTranslation);
  const r = await toTab({ type: 'chat-send' });
  $('meta').textContent = r && r.ok ? 'Sent' : ((r && r.error) || 'Could not send');
  setTimeout(() => { if ($('meta').textContent === 'Sent') $('meta').textContent = ''; }, 1500);
}

$('send').onclick = () => { clearTimeout(timer); runTranslate().then(sendNow); };
$('copy').onclick = async () => {
  await navigator.clipboard.writeText(lastTranslation || '');
  $('copy').textContent = 'Copied';
  setTimeout(() => { $('copy').textContent = 'Copy'; }, 1200);
};
$('page').onclick = async () => { await toTab({ type: 'translate-page-cmd' }); if (!FLOATED) window.close(); };
$('restore').onclick = async () => { await toTab({ type: 'restore-page-cmd' }); if (!FLOATED) window.close(); };
$('opts').onclick = () => chrome.runtime.openOptionsPage();

async function selftest() {
  const dot = $('dot');
  dot.className = 'dot';
  $('meta').textContent = 'Testing…';
  const r = await chrome.runtime.sendMessage({ type: 'ping', backendId: $('backend').value });
  if (r.ok && r.models && r.models.length) {
    dot.className = 'dot ok';
    $('meta').textContent = 'OK — ' + r.models.join(', ');
  } else {
    dot.className = 'dot bad';
    $('meta').textContent = '⚠ ' + (r.error || ('HTTP ' + r.status));
  }
}
$('selftest').onclick = selftest;
$('dot').onclick = selftest;

// ---------- floating panel ----------
// A Chromium popup window (no tabs/address bar) that the user can drag anywhere.
// "Watch-PanelTopmost.ps1" pins it above all other windows at the OS level,
// because Chromium itself has no z-order API for extension windows.

async function openFloat() {
  const tabId = await targetTabId().catch(() => null);
  const url = chrome.runtime.getURL('popup.html') + '?floated=1' + (tabId != null ? '&tab=' + tabId : '');
  const size = { width: 400, height: 640 };
  let pos = {};
  try {
    const w = await chrome.windows.getLastFocused();
    if (w && typeof w.left === 'number' && w.width) {
      pos = {
        left: Math.max(0, w.left + w.width - size.width - 48),
        top: Math.max(0, w.top + 64)
      };
    }
  } catch { /* let the OS place it */ }

  try {
    await chrome.windows.create({ url, type: 'popup', ...size, ...pos });
    if (!FLOATED) window.close();
    return;
  } catch (e) {
    console.warn('windowed panel failed, opening a tab:', e && e.message);
  }
  await chrome.tabs.create({ url });
  if (!FLOATED) window.close();
}

$('float').onclick = openFloat;
if (FLOATED) $('float').style.display = 'none';

// Drag the floating panel by its header (window.moveTo works in a real window).
(() => {
  const hdr = $('hdr');
  let drag = null;
  hdr.addEventListener('pointerdown', (e) => {
    if (!FLOATED || e.target.closest('select,button,.dot')) return;
    drag = { x: e.screenX, y: e.screenY, wx: window.screenX, wy: window.screenY };
    hdr.setPointerCapture(e.pointerId);
  });
  hdr.addEventListener('pointermove', (e) => {
    if (!drag) return;
    try { window.moveTo(drag.wx + (e.screenX - drag.x), drag.wy + (e.screenY - drag.y)); } catch { /* not movable */ }
  });
  hdr.addEventListener('pointerup', () => { drag = null; });
})();

load();
