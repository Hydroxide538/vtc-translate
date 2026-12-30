// VTC Translate — content script.
// Selection bubble, result card, and in-place page translation.
(() => {
  if (window.__vtcTranslateLoaded) return;
  window.__vtcTranslateLoaded = true;

  const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA', 'INPUT', 'SELECT', 'OPTION',
    'KBD', 'SAMP', 'SVG', 'CANVAS', 'IFRAME', 'TIME', 'BUTTON', 'LABEL']);
  const CODE_TAGS = new Set(['CODE', 'PRE']);

  let host, shadow, bubbleEl, cardEl, pillEl;
  let translatedNodes = [];   // [{node, original}]
  let pageJob = null;         // {cancel:false, done:0, total:0}
  let lastSelectionText = '';

  // ---------- plumbing ----------

  const send = (msg) => chrome.runtime.sendMessage(msg);

  async function cfg() {
    const r = await send({ type: 'get-settings' });
    if (!r || !r.ok) throw new Error(r?.error || 'settings unavailable');
    return r.config;
  }

  function detectTarget(text, target) {
    if (target && target !== 'auto') return target;
    const cyr = (text.match(/[\u0400-\u04FF]/g) || []).length;
    const lat = (text.match(/[A-Za-z]/g) || []).length;
    return cyr > lat * 0.25 ? 'English' : 'Ukrainian';
  }

  async function translateOne(text, target, backendId) {
    const r = await send({ type: 'translate', texts: [text], target, backendId });
    if (!r || !r.ok) throw new Error(r?.error || 'translation failed');
    return { text: r.translations[0], backend: r.backend };
  }

  // ---------- UI ----------

  function ensureUI() {
    if (host && host.isConnected) return;
    host = document.createElement('div');
    host.id = 'vtc-translate-root';
    document.documentElement.appendChild(host);
    shadow = host.attachShadow({ mode: 'open' });
    const style = document.createElement('style');
    style.textContent = `
      :host { all: initial; }
      * { box-sizing: border-box; font-family: "Segoe UI", system-ui, -apple-system, sans-serif; }
      .bubble {
        position: fixed; z-index: 2147483647; display: flex; align-items: center; gap: 6px;
        height: 30px; padding: 0 10px; border-radius: 15px; cursor: pointer;
        background: #0f172a; color: #e2e8f0; font-size: 13px; font-weight: 600;
        border: 1px solid #334155; box-shadow: 0 4px 14px rgba(0,0,0,.35);
        user-select: none; letter-spacing: .2px;
      }
      .bubble:hover { background: #1e293b; }
      .bubble .glyph { color: #7dd3fc; }
      .card {
        position: fixed; z-index: 2147483647; width: min(420px, calc(100vw - 24px));
        /* never taller than the visible viewport: header + buttons stay on screen */
        max-height: min(560px, calc(100vh - 24px)); display: flex; flex-direction: column;
        background: #0f172a; color: #e2e8f0; border: 1px solid #334155;
        border-radius: 12px; box-shadow: 0 12px 40px rgba(0,0,0,.45); overflow: hidden;
      }
      .card header {
        display: flex; align-items: center; gap: 8px; padding: 8px 10px; flex: 0 0 auto;
        border-bottom: 1px solid #1e293b; background: #111c33;
      }
      .card header .name { font-size: 12px; font-weight: 600; color: #7dd3fc; flex: 1;
        white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .card header select {
        background: #0b1222; color: #cbd5e1; border: 1px solid #334155; border-radius: 6px;
        font-size: 11px; padding: 2px 4px; max-width: 120px;
      }
      .card .body { padding: 12px; overflow: auto; font-size: 15px; line-height: 1.5;
        flex: 1 1 auto; min-height: 0;
        white-space: pre-wrap; word-break: break-word; }
      .card .body.muted { color: #94a3b8; font-style: italic; font-size: 13px; }
      .card footer { display: flex; gap: 6px; padding: 8px 10px; flex: 0 0 auto;
        border-top: 1px solid #1e293b; }
      .card button {
        background: #1e293b; color: #e2e8f0; border: 1px solid #334155; border-radius: 7px;
        font-size: 12px; padding: 5px 10px; cursor: pointer;
      }
      .card button:hover { background: #273449; }
      .card button.primary { background: #1d4ed8; border-color: #2563eb; }
      .card button.primary:hover { background: #2563eb; }
      .card button.ghost { margin-left: auto; background: transparent; border-color: transparent; color: #94a3b8; }
      .pill {
        position: fixed; right: 16px; bottom: 16px; z-index: 2147483647;
        display: flex; align-items: center; gap: 10px; padding: 8px 12px;
        background: #0f172a; color: #e2e8f0; border: 1px solid #334155; border-radius: 10px;
        box-shadow: 0 8px 24px rgba(0,0,0,.4); font-size: 12px;
      }
      .pill .spinner {
        width: 12px; height: 12px; border-radius: 50%; border: 2px solid #334155;
        border-top-color: #7dd3fc; animation: vtc-spin .8s linear infinite;
      }
      .pill button {
        background: transparent; border: 1px solid #334155; color: #cbd5e1;
        border-radius: 6px; font-size: 11px; padding: 3px 8px; cursor: pointer;
      }
      @keyframes vtc-spin { to { transform: rotate(360deg); } }
      @media (prefers-color-scheme: light) {
        .bubble { background: #0f172a; }
        .card { background: #ffffff; color: #0f172a; border-color: #cbd5e1; }
        .card header { background: #f1f5f9; border-color: #e2e8f0; }
        .card header .name { color: #1d4ed8; }
        .card header select { background: #fff; color: #0f172a; border-color: #cbd5e1; }
        .card .body.muted { color: #64748b; }
        .card footer { border-color: #e2e8f0; }
        .card button { background: #f1f5f9; color: #0f172a; border-color: #cbd5e1; }
        .card button.primary { background: #1d4ed8; color: #fff; border-color: #2563eb; }
        .pill { background: #ffffff; color: #0f172a; border-color: #cbd5e1; }
      }
    `;
    shadow.appendChild(style);
    bubbleEl = document.createElement('div');
    bubbleEl.className = 'bubble';
    bubbleEl.innerHTML = '<span class="glyph">文A</span><span>Translate</span>';
    bubbleEl.style.display = 'none';
    bubbleEl.addEventListener('mousedown', (e) => { e.preventDefault(); e.stopPropagation(); });
    bubbleEl.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); onBubbleClick(); });
    shadow.appendChild(bubbleEl);

    // keep page from stealing clicks inside our UI
    for (const type of ['mousedown', 'mouseup', 'click']) {
      shadow.addEventListener(type, (e) => e.stopPropagation());
    }
  }

  function hideBubble() { if (bubbleEl) bubbleEl.style.display = 'none'; }

  function selectionAnchorRect(sel) {
    try {
      const r = sel.getRangeAt(0).getBoundingClientRect();
      if (r && (r.width || r.height)) return r;
    } catch { /* ignore */ }
    return null;
  }

  // ---------- on-screen placement ----------
  //
  // A `position: fixed` element is laid out against the *page* viewport, which can be
  // taller than the physical screen (window pushed off-screen, page zoom, browser UI
  // overlap, DevTools docked). So: measure the rendered box and hard-clamp it into the
  // visible viewport every time it moves or grows — the header and the buttons are then
  // always reachable, and nothing ever renders outside the screen.

  function viewBox() {
    const vv = window.visualViewport;
    const w = Math.round((vv && vv.width) || window.innerWidth);
    const h = Math.round((vv && vv.height) || window.innerHeight);
    const ox = Math.round((vv && vv.offsetLeft) || 0);
    const oy = Math.round((vv && vv.offsetTop) || 0);
    return { w, h, ox, oy };
  }

  function clampInto(el, pad) {
    pad = pad || 8;
    const r = el.getBoundingClientRect();
    if (!r.width && !r.height) return;
    const v = viewBox();
    const minLeft = v.ox + pad, minTop = v.oy + pad;
    const maxLeft = Math.max(minLeft, v.ox + v.w - r.width - pad);
    const maxTop = Math.max(minTop, v.oy + v.h - r.height - pad);
    const left = Math.min(Math.max(minLeft, r.left), maxLeft);
    const top = Math.min(Math.max(minTop, r.top), maxTop);
    if (Math.abs(left - r.left) > 0.5) { el.style.left = Math.round(left) + 'px'; el.style.right = 'auto'; }
    if (Math.abs(top - r.top) > 0.5) { el.style.top = Math.round(top) + 'px'; el.style.bottom = 'auto'; }
  }

  // rect = the selection box the UI should sit next to (null keeps the current position)
  function place(el, rect) {
    el.style.display = '';
    const r = el.getBoundingClientRect();
    const v = viewBox();
    const pad = 8, gap = 8;
    let left, top;
    if (rect) {
      left = rect.right + gap;                                            // right of the text
      if (left + r.width > v.ox + v.w - pad) left = rect.left - r.width - gap; // flip to the left
      if (rect.bottom + gap + r.height <= v.oy + v.h - pad) top = rect.bottom + gap;   // below
      else if (rect.top - gap - r.height >= v.oy + pad) top = rect.top - gap - r.height; // above
      else top = rect.top - gap;                                          // taller than the gap
    } else {
      left = r.left; top = r.top;
    }
    el.style.left = Math.round(Math.max(v.ox + pad, left)) + 'px';
    el.style.top = Math.round(Math.max(v.oy + pad, top)) + 'px';
    clampInto(el, pad);       // final say: the whole box, buttons included, stays on screen
  }

  // Re-clamp everything we show when the viewport changes (window resize, zoom, keyboard).
  let clampTimer = 0;
  function reclampAll() {
    clearTimeout(clampTimer);
    clampTimer = setTimeout(() => {
      if (!shadow) return;
      shadow.querySelectorAll('.card, .bubble, .pill').forEach(el => clampInto(el));
    }, 60);
  }
  window.addEventListener('resize', reclampAll);
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', reclampAll);
    window.visualViewport.addEventListener('scroll', reclampAll);
  }

  // ---------- selection bubble ----------

  function maybeShowBubble() {
    const sel = window.getSelection();
    const text = sel ? sel.toString().replace(/\s+/g, ' ').trim() : '';
    if (!text || text.length < 2 || text.length > 5000) { hideBubble(); return; }
    lastSelectionText = sel.toString();
    const rect = selectionAnchorRect(sel);
    if (!rect) { hideBubble(); return; }
    ensureUI();
    bubbleEl.style.left = '0px';
    bubbleEl.style.top = '0px';
    bubbleEl.style.display = '';
    const bw = bubbleEl.getBoundingClientRect().width || 120;
    let left = Math.min(rect.right + 8, window.innerWidth - bw - 10);
    let top = rect.top - 38;
    if (top < 8) top = rect.bottom + 8;
    bubbleEl.style.left = Math.max(8, left) + 'px';
    bubbleEl.style.top = Math.max(8, top) + 'px';
    clampInto(bubbleEl);      // never show it half off the screen (or over the taskbar)
  }

  function onBubbleClick() {
    hideBubble();
    const text = (window.getSelection().toString() || lastSelectionText).trim();
    if (!text) return;
    openCard(text);
  }

  // ---------- result card ----------

  async function openCard(text) {
    ensureUI();
    shadow.querySelectorAll('.card').forEach(c => c.remove()); // one card at a time
    const settings = (await cfg()).settings;
    const target = detectTarget(text, settings.target);

    const card = document.createElement('div');
    card.className = 'card';
    const sel = window.getSelection();
    const rect = (sel && sel.rangeCount && selectionAnchorRect(sel)) || { left: 40, right: 60, top: 80, bottom: 100 };

    const langs = ['English', 'Ukrainian', 'Spanish', 'French', 'German', 'Italian', 'Portuguese', 'Polish',
      'Dutch', 'Turkish', 'Japanese', 'Korean', 'Chinese (Simplified)', 'Arabic', 'Hebrew', 'Hindi', 'Russian'];
    const pip = 'documentPictureInPicture' in window;
    card.innerHTML = `
      <header>
        <span class="name">VTC Translate</span>
        <select class="lang" title="Target language">
          ${langs.map(l => `<option ${l === target ? 'selected' : ''}>${l}</option>`).join('')}
        </select>
      </header>
      <div class="body muted">Translating…</div>
      <footer>
        <button class="copy">Copy</button>
        <button class="replace">Replace</button>
        <button class="retry">Retry</button>
        ${pip ? '<button class="pip" title="Open in an always-on-top window">⧉</button>' : ''}
        <button class="ghost close">✕</button>
      </footer>`;
    shadow.appendChild(card);
    place(card, rect);
    // as the translation streams in and the box grows, keep it inside the screen
    const ro = new ResizeObserver(() => clampInto(card));
    ro.observe(card);

    const body = card.querySelector('.body');
    const nameEl = card.querySelector('.name');
    const langSel = card.querySelector('.lang');
    let result = '';
    let currentBackend = '';

    const close = () => { try { ro.disconnect(); } catch { /* ignore */ } card.remove(); };
    card.querySelector('.close').onclick = close;
    card.querySelector('.copy').onclick = async () => {
      try { await navigator.clipboard.writeText(result); card.querySelector('.copy').textContent = 'Copied'; }
      catch { card.querySelector('.copy').textContent = 'Copy failed'; }
      setTimeout(() => { card.querySelector('.copy').textContent = 'Copy'; }, 1200);
    };
    card.querySelector('.replace').onclick = () => {
      const s = window.getSelection();
      if (s && s.rangeCount && !s.isCollapsed) {
        const r = s.getRangeAt(0);
        r.deleteContents();
        r.insertNode(document.createTextNode(result));
        close();
      }
    };

    async function run() {
      body.className = 'body muted';
      body.textContent = 'Translating…';
      nameEl.textContent = 'VTC Translate';
      try {
        const t = await translateOne(text, langSel.value, settings.backendId);
        result = t.text;
        currentBackend = t.backend;
        body.className = 'body';
        body.textContent = result;
        nameEl.textContent = t.backend;
      } catch (e) {
        body.className = 'body muted';
        body.textContent = '⚠ ' + e.message;
        nameEl.textContent = 'VTC Translate';
      }
      place(card, rect);
    }
    card.querySelector('.retry').onclick = run;
    langSel.onchange = run;
    const pipBtn = card.querySelector('.pip');
    if (pipBtn) pipBtn.onclick = () => {
      openPopout(result || body.textContent, langSel.value, nameEl.textContent)
        .catch((e) => { pipBtn.textContent = '⚠'; pipBtn.title = 'Pop-out failed: ' + ((e && e.message) || e); });
    };
    run();
  }

  // ---------- always-on-top pop-out ----------
  //
  // A Document Picture-in-Picture window is a real OS window that Chromium keeps above the
  // browser and other apps. It is the only way a page-context panel can be "always on top".

  function popoutCss() {
    return `
      * { box-sizing: border-box; font-family: "Segoe UI", system-ui, sans-serif; }
      body { margin: 0; height: 100vh; display: flex; flex-direction: column;
             background: #0b1222; color: #e2e8f0; font-size: 14px; }
      header { display: flex; align-items: center; gap: 8px; padding: 8px 10px; flex: none;
               background: #111c33; border-bottom: 1px solid #1e293b; }
      header .name { flex: 1; font-size: 12px; font-weight: 600; color: #7dd3fc;
                     white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      header .lang { font-size: 11px; color: #94a3b8; }
      main { flex: 1; min-height: 0; overflow: auto; padding: 12px;
             font-size: 15px; line-height: 1.5; white-space: pre-wrap; word-break: break-word; }
      footer { display: flex; gap: 6px; padding: 8px 10px; flex: none; border-top: 1px solid #1e293b; }
      button { background: #1e293b; color: #e2e8f0; border: 1px solid #334155; border-radius: 7px;
               font-size: 12px; padding: 5px 10px; cursor: pointer; }
      button:hover { background: #273449; }
      button.ghost { margin-left: auto; background: transparent; border-color: transparent; color: #94a3b8; }
    `;
  }

  async function openPopout(text, target, backend) {
    const api = window.documentPictureInPicture;
    if (!api || !text) return;
    const win = await api.requestWindow({ width: 460, height: 340 });
    const doc = win.document;
    doc.head.innerHTML = `<meta charset="utf-8"><style>${popoutCss()}</style>`;
    doc.title = 'VTC Translate';
    doc.body.innerHTML = `
        <header><span class="name"></span><span class="lang"></span></header>
        <main></main>
        <footer>
          <button class="copy">Copy</button>
          <button class="ghost close">✕</button>
        </footer>`;
    doc.querySelector('.name').textContent = backend || 'VTC Translate';
    doc.querySelector('.lang').textContent = target || '';
    doc.querySelector('main').textContent = text;
    doc.querySelector('.copy').onclick = async () => {
      const btn = doc.querySelector('.copy');
      try { await win.navigator.clipboard.writeText(text); btn.textContent = 'Copied'; }
      catch { btn.textContent = 'Copy failed'; }
      setTimeout(() => { btn.textContent = 'Copy'; }, 1200);
    };
    doc.querySelector('.close').onclick = () => win.close();
  }

  // ---------- in-place page translation ----------

  function isVisible(el) {
    if (!el || !el.getBoundingClientRect) return true;
    const r = el.getBoundingClientRect();
    if (!r.width && !r.height) {
      const cs = getComputedStyle(el);
      return cs.display !== 'none' && cs.visibility !== 'hidden';
    }
    return true;
  }

  function blockOf(node) {
    let el = node.parentElement;
    while (el && el !== document.body) {
      const tag = el.tagName;
      if (/^(P|LI|H[1-6]|TD|TH|DT|DD|BLOCKQUOTE|FIGCAPTION|SUMMARY|CAPTION|ARTICLE|SECTION|DIV|MAIN|ASIDE|HEADER|FOOTER|NAV|BODY)$/.test(tag)) return el;
      el = el.parentElement;
    }
    return node.parentElement || document.body;
  }

  function collectBlocks(skipCode) {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const t = node.nodeValue;
        if (!t || !t.trim() || !/[\p{L}]/u.test(t)) return NodeFilter.FILTER_REJECT;
        const p = node.parentElement;
        if (!p) return NodeFilter.FILTER_REJECT;
        if (host && host.contains(p)) return NodeFilter.FILTER_REJECT;
        for (let el = p; el && el !== document.body; el = el.parentElement) {
          if (SKIP_TAGS.has(el.tagName)) return NodeFilter.FILTER_REJECT;
          if (skipCode && CODE_TAGS.has(el.tagName)) return NodeFilter.FILTER_REJECT;
          if (el.isContentEditable) return NodeFilter.FILTER_REJECT;
        }
        if (t.trim().length < 2) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      }
    });

    const groups = new Map();
    let n;
    while ((n = walker.nextNode())) {
      const key = blockOf(n);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(n);
    }

    const blocks = [];
    for (const [el, nodes] of groups) {
      const text = nodes.map(x => x.nodeValue).join(' ').replace(/\s+/g, ' ').trim();
      if (text.length < 2) continue;
      if (!isVisible(el)) continue;
      blocks.push({ el, nodes, text });
    }
    return blocks;
  }

  function splitLong(text, limit) {
    if (text.length <= limit) return [text];
    const parts = [];
    let rest = text;
    while (rest.length > limit) {
      let cut = rest.lastIndexOf('. ', limit);
      if (cut < limit * 0.4) cut = rest.lastIndexOf(' ', limit);
      if (cut < limit * 0.4) cut = limit;
      parts.push(rest.slice(0, cut + 1));
      rest = rest.slice(cut + 1);
    }
    if (rest.trim()) parts.push(rest);
    return parts;
  }

  function showPill(text, onCancel) {
    ensureUI();
    if (pillEl) pillEl.remove();
    pillEl = document.createElement('div');
    pillEl.className = 'pill';
    pillEl.innerHTML = '<span class="spinner"></span><span class="label"></span><button class="cancel">Cancel</button>';
    pillEl.querySelector('.label').textContent = text;
    pillEl.querySelector('.cancel').onclick = () => { onCancel && onCancel(); };
    shadow.appendChild(pillEl);
  }
  function updatePill(text) { if (pillEl) pillEl.querySelector('.label').textContent = text; }
  function hidePill() { if (pillEl) { pillEl.remove(); pillEl = null; } }

  async function translatePage() {
    if (pageJob) return; // already running
    const config = await cfg();
    const s = config.settings;
    const backend = config.backends.find(b => b.id === s.backendId) || config.backends[0];
    const blocks = collectBlocks(s.skipCode !== false);
    if (!blocks.length) { showPill('Nothing to translate'); setTimeout(hidePill, 1500); return; }

    pageJob = { cancel: false, done: 0, total: blocks.length };
    showPill('Translating 0/' + blocks.length + ' · ' + backend.name, () => {
      if (pageJob) { pageJob.cancel = true; updatePill('Cancelling…'); }
    });

    const queue = blocks.slice();
    const workers = Array.from({ length: Math.max(1, Math.min(6, s.concurrency || 3)) }, async () => {
      while (queue.length && pageJob && !pageJob.cancel) {
        const block = queue.shift();
        const target = detectTarget(block.text, s.target);
        try {
          const pieces = [];
          for (const part of splitLong(block.text, 1600)) {
            const r = await translateOne(part, target, s.backendId);
            pieces.push(r.text);
          }
          const joined = pieces.join(' ');
          // replace text node values, keeping outer whitespace
          const nodes = block.nodes;
          if (nodes.length === 1) {
            const node = nodes[0];
            const orig = node.nodeValue;
            translatedNodes.push({ node, original: orig });
            const lead = orig.match(/^\s*/)[0];
            const trail = orig.match(/\s*$/)[0];
            node.nodeValue = lead + joined + trail;
          } else {
            nodes.forEach((node, i) => {
              translatedNodes.push({ node, original: node.nodeValue });
              node.nodeValue = i === 0 ? joined : '';
            });
          }
          if (s.highlight) block.el.dataset.vtcTr = '1';
        } catch (e) {
          // leave the block untranslated; surface the first error once
          if (!pageJob.firstError) pageJob.firstError = e.message;
        }
        pageJob.done++;
        updatePill('Translating ' + pageJob.done + '/' + pageJob.total + ' · ' + backend.name);
      }
    });
    await Promise.all(workers);

    const done = pageJob.done, total = pageJob.total, err = pageJob.firstError;
    pageJob = null;
    updatePill('Translated ' + done + '/' + total + (err ? ' — ' + err : ''));
    setTimeout(hidePill, err ? 6000 : 2200);
  }

  function restorePage() {
    if (!translatedNodes.length) { showPill('Nothing to restore'); setTimeout(hidePill, 1400); return; }
    for (const { node, original } of translatedNodes) {
      try { node.nodeValue = original; } catch { /* node gone */ }
    }
    document.querySelectorAll('[data-vtc-tr]').forEach(el => { delete el.dataset.vtcTr; });
    translatedNodes = [];
    showPill('Original text restored');
    setTimeout(hidePill, 1600);
  }

  // ---------- events ----------

  document.addEventListener('mouseup', (e) => {
    if (host && e.composedPath && e.composedPath().includes(host)) return;
    setTimeout(() => {
      chrome.storage.local.get('vtcConfig').then(({ vtcConfig }) => {
        const bubble = vtcConfig?.settings?.bubble !== false;
        if (!bubble) return;
        maybeShowBubble();
      }).catch(() => {});
    }, 10);
  }, true);

  document.addEventListener('mousedown', (e) => {
    if (host && e.composedPath && e.composedPath().includes(host)) return;
    hideBubble();
  }, true);

  window.addEventListener('scroll', () => { hideBubble(); }, { passive: true });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { hideBubble(); if (cardEl && cardEl.isConnected) cardEl.remove(); }
  }, true);

  // ---------- chat-box bridge ----------
  // Finds the page's message box (textarea / input / contenteditable), writes into
  // it the way React/Vue controlled inputs expect, and can press send.

  let lastEditable = null;
  document.addEventListener('focusin', (e) => {
    if (isEditable(e.target)) lastEditable = e.target;
  }, true);

  function isEditable(el) {
    if (!el || !el.isConnected) return false;
    const tag = el.tagName;
    if (tag === 'TEXTAREA') return !el.disabled && !el.readOnly;
    if (tag === 'INPUT') return (el.type === 'text' || el.type === 'search') && !el.disabled && !el.readOnly;
    return el.isContentEditable === true;
  }

  function visibleArea(el) {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return 0;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none') return 0;
    return r.width * r.height;
  }

  function findChatBox() {
    if (isEditable(lastEditable) && visibleArea(lastEditable)) return lastEditable;
    const ae = document.activeElement;
    if (isEditable(ae) && visibleArea(ae)) return ae;
    const sel = 'textarea, input[type="text"], [contenteditable=""], [contenteditable="true"], [role="textbox"]';
    const list = Array.from(document.querySelectorAll(sel))
      .filter(el => isEditable(el) && visibleArea(el) && !(host && host.contains(el)));
    list.sort((a, b) => visibleArea(b) - visibleArea(a));
    return list[0] || null;
  }

  function boxLabel(el) {
    return el.getAttribute('aria-label') || el.getAttribute('placeholder') ||
      el.getAttribute('data-placeholder') || (el.tagName === 'TEXTAREA' ? 'text box' :
      el.isContentEditable ? 'editable area' : el.tagName.toLowerCase());
  }

  function setBoxText(el, text) {
    el.focus();
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, text);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    } else {
      const s = getSelection();
      const r = document.createRange();
      r.selectNodeContents(el);
      s.removeAllRanges(); s.addRange(r);
      let ok = false;
      try { ok = document.execCommand('insertText', false, text); } catch { ok = false; }
      if (!ok) el.textContent = text;
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: text }));
    }
  }

  function sendBox(el) {
    el.focus();
    const scope = el.closest('form') || el.parentElement || document;
    const btn = Array.from(scope.querySelectorAll('button, [role="button"]')).find(b => {
      const s = (b.textContent || '') + ' ' + (b.getAttribute('aria-label') || '') + ' ' + (b.title || '') + ' ' + (b.type || '');
      return /send|submit|➤|➢|→/i.test(s) && !b.disabled;
    });
    if (btn) { btn.click(); return 'button'; }
    const opts = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true };
    el.dispatchEvent(new KeyboardEvent('keydown', opts));
    el.dispatchEvent(new KeyboardEvent('keypress', opts));
    el.dispatchEvent(new KeyboardEvent('keyup', opts));
    return 'enter';
  }

  // Page-world bridge: lets any page script trigger the same actions the commands do.
  //   window.dispatchEvent(new Event('vtc:translate-page'))
  //   window.dispatchEvent(new Event('vtc:restore-page'))
  window.addEventListener('vtc:translate-page', () => { translatePage(); });
  window.addEventListener('vtc:restore-page', () => { restorePage(); });

  // Announce this tab so the floating panel can find it even on Chromium forks
  // whose chrome.tabs.query reports no windows.
  let helloAt = 0;
  function hello() {
    if (Date.now() - helloAt < 1500) return;
    helloAt = Date.now();
    try {
      const p = chrome.runtime.sendMessage({ type: 'vtc-hello', url: location.href, title: document.title });
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch { /* extension reloading */ }
  }
  hello();
  window.addEventListener('focus', hello);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) hello(); });

  // Persistent port: Comet reports no windows or tabs to extensions, so the panel
  // talks to pages through the worker instead of chrome.tabs.sendMessage.
  let pagePort = null;
  function connectPort() {
    try {
      pagePort = chrome.runtime.connect({ name: 'vtc-page' });
      pagePort.onMessage.addListener((m) => {
        if (!m || m.type !== 'cmd') return;
        let result;
        if (m.action === 'status') {
          const el = findChatBox();
          result = { ok: !!el, found: !!el, label: el ? boxLabel(el) : null };
        } else if (m.action === 'set') {
          const el = findChatBox();
          if (!el) result = { ok: false, error: 'no chat box on this page' };
          else { setBoxText(el, m.text || ''); result = { ok: true, label: boxLabel(el) }; }
        } else if (m.action === 'send') {
          const el = findChatBox();
          if (!el) result = { ok: false, error: 'no chat box on this page' };
          else result = { ok: true, how: sendBox(el) };
        } else if (m.action === 'translate-page') {
          translatePage(); result = { ok: true };
        } else if (m.action === 'restore-page') {
          restorePage(); result = { ok: true };
        } else {
          result = { ok: false, error: 'unknown action: ' + m.action };
        }
        try { pagePort.postMessage({ type: 'cmd-reply', reqId: m.reqId, result }); } catch { /* gone */ }
      });
      pagePort.onDisconnect.addListener(() => {
        pagePort = null;
        setTimeout(connectPort, 1000);
      });
      pagePort.postMessage({ type: 'hello', url: location.href, title: document.title });
    } catch { /* extension reloading */ }
  }
  connectPort();

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.type === 'translate-selection-cmd') {
      const text = window.getSelection().toString().trim() || lastSelectionText.trim();
      if (text) { hideBubble(); openCard(text); }
      else { showPill('Select some text first'); setTimeout(hidePill, 1500); }
      sendResponse({ ok: true });
    } else if (msg.type === 'translate-page-cmd') {
      translatePage();
      sendResponse({ ok: true });
    } else if (msg.type === 'restore-page-cmd') {
      restorePage();
      sendResponse({ ok: true });
    } else if (msg.type === 'chat-status') {
      const el = findChatBox();
      sendResponse({ ok: true, found: !!el, label: el ? boxLabel(el) : null });
    } else if (msg.type === 'chat-set') {
      const el = findChatBox();
      if (!el) { sendResponse({ ok: false, error: 'no chat box on this page' }); return false; }
      setBoxText(el, msg.text || '');
      sendResponse({ ok: true, label: boxLabel(el) });
    } else if (msg.type === 'chat-send') {
      const el = findChatBox();
      if (!el) { sendResponse({ ok: false, error: 'no chat box on this page' }); return false; }
      sendResponse({ ok: true, how: sendBox(el) });
    }
    return false;
  });
})();
