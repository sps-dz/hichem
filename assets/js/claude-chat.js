// =====================================================================
//  CLAUDE CHAT — widget de discussion (bulle en bas de l'écran)
//  Fichier autonome, sans dépendance. Copie identique : assets/js/claude-chat.js (CRM).
//
//  Utilisation :
//    ClaudeChat.mount({
//      url: 'https://hichem-claude-chat.<compte>.workers.dev/chat',
//      mode: 'visitor' | 'team',
//      title, subtitle, welcome, placeholder, suggestions: [..],
//      getContext: () => 'texte',            // (équipe) résumé des données, lu à l'ouverture
//      getHeaders: async () => ({...}),       // (équipe) en-têtes d'accès
//      onAuthError: async () => bool,         // (équipe) appelé sur 401 ; true = réessayer
//    });
// =====================================================================
(function () {
  'use strict';
  if (window.ClaudeChat) return;

  var CSS = '' +
    '.cc-btn{position:fixed;right:18px;bottom:18px;z-index:9998;display:flex;align-items:center;gap:8px;border:0;border-radius:999px;padding:12px 16px;background:var(--cc-accent,#1877F2);color:#fff;font:600 14px/1.2 system-ui,-apple-system,"Segoe UI",Roboto,Tajawal,sans-serif;box-shadow:0 8px 24px rgba(0,0,0,.22);cursor:pointer}' +
    '.cc-btn:focus-visible{outline:3px solid #93c5fd;outline-offset:2px}.cc-btn svg{width:20px;height:20px}' +
    '.cc-panel{position:fixed;right:18px;bottom:78px;z-index:9999;width:380px;max-width:calc(100vw - 24px);height:min(600px,calc(100vh - 110px));display:none;flex-direction:column;background:#fff;color:#111827;border:1px solid #e5e7eb;border-radius:18px;box-shadow:0 18px 50px rgba(0,0,0,.25);overflow:hidden;font:14px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,Tajawal,sans-serif}' +
    '.cc-panel.cc-open{display:flex}' +
    '.cc-head{display:flex;align-items:center;gap:10px;padding:12px 14px;background:var(--cc-accent,#1877F2);color:#fff}' +
    '.cc-head b{display:block;font-size:15px}.cc-head small{display:block;opacity:.85;font-size:12px}' +
    '.cc-head .cc-sp{flex:1;min-width:0}.cc-ib{border:0;background:rgba(255,255,255,.18);color:#fff;border-radius:10px;width:32px;height:32px;cursor:pointer;font-size:16px;line-height:32px;text-align:center}' +
    '.cc-ib:hover{background:rgba(255,255,255,.3)}' +
    '.cc-body{flex:1;overflow-y:auto;padding:14px;display:flex;flex-direction:column;gap:10px;background:#f8fafc}' +
    '.cc-msg{max-width:88%;padding:9px 12px;border-radius:14px;white-space:normal;word-wrap:break-word;overflow-wrap:anywhere}' +
    '.cc-msg p{margin:0 0 6px}.cc-msg p:last-child{margin:0}.cc-msg ul{margin:4px 0;padding-inline-start:18px;list-style:disc}.cc-msg code{background:rgba(0,0,0,.06);padding:0 4px;border-radius:4px}' +
    '.cc-u{align-self:flex-end;background:var(--cc-accent,#1877F2);color:#fff;border-end-end-radius:4px}' +
    '.cc-a{align-self:flex-start;background:#fff;border:1px solid #e5e7eb;border-end-start-radius:4px}' +
    '.cc-err{align-self:center;background:#fef2f2;color:#991b1b;border:1px solid #fecaca;font-size:13px}' +
    '.cc-typing{display:inline-flex;gap:4px}.cc-typing i{width:6px;height:6px;border-radius:50%;background:#94a3b8;animation:cc-b 1s infinite}.cc-typing i:nth-child(2){animation-delay:.15s}.cc-typing i:nth-child(3){animation-delay:.3s}' +
    '@keyframes cc-b{0%,80%,100%{opacity:.3}40%{opacity:1}}' +
    '.cc-sugg{display:flex;flex-wrap:wrap;gap:6px}.cc-sugg button{border:1px solid #cbd5e1;background:#fff;color:#1e293b;border-radius:999px;padding:5px 10px;font-size:12.5px;cursor:pointer;text-align:start}.cc-sugg button:hover{border-color:var(--cc-accent,#1877F2)}' +
    '.cc-foot{display:flex;gap:8px;padding:10px;border-top:1px solid #e5e7eb;background:#fff}' +
    '.cc-foot textarea{flex:1;min-width:0;resize:none;border:1px solid #cbd5e1;border-radius:12px;padding:9px 11px;font:inherit;max-height:120px;background:#fff;color:#111827}' +
    '.cc-foot textarea::placeholder{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.cc-foot textarea:focus{outline:2px solid var(--cc-accent,#1877F2);outline-offset:-1px}' +
    '.cc-send{border:0;border-radius:12px;padding:0 14px;background:var(--cc-accent,#1877F2);color:#fff;font-weight:700;cursor:pointer}.cc-send:disabled{opacity:.5;cursor:default}' +
    '.cc-note{font-size:11px;color:#64748b;text-align:center;padding:0 10px 8px;background:#fff}' +
    '@media (max-width:480px){.cc-panel{right:0;left:0;bottom:0;width:100%;max-width:100%;height:100%;border-radius:0}.cc-btn{right:12px;bottom:12px}.cc-btn span{display:none}}' +
    // Mode sombre : celui du système (site client) ou la classe .dark du CRM
    '@media (prefers-color-scheme:dark){.cc-auto .cc-panel{background:#0f172a;color:#e2e8f0;border-color:#334155}.cc-auto .cc-body{background:#0b1220}.cc-auto .cc-a{background:#1e293b;border-color:#334155;color:#e2e8f0}.cc-auto .cc-foot,.cc-auto .cc-note{background:#0f172a;border-color:#334155}.cc-auto .cc-foot textarea{background:#1e293b;color:#f1f5f9;border-color:#475569}.cc-auto .cc-sugg button{background:#1e293b;color:#e2e8f0;border-color:#475569}}' +
    '.dark .cc-panel{background:#0f172a;color:#e2e8f0;border-color:#334155}.dark .cc-body{background:#0b1220}.dark .cc-a{background:#1e293b;border-color:#334155;color:#e2e8f0}.dark .cc-foot,.dark .cc-note{background:#0f172a;border-color:#334155}.dark .cc-foot textarea{background:#1e293b;color:#f1f5f9;border-color:#475569}.dark .cc-sugg button{background:#1e293b;color:#e2e8f0;border-color:#475569}.dark .cc-msg code{background:rgba(255,255,255,.1)}';

  function esc(s) { return String(s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

  // Mise en forme légère et SÛRE (on échappe tout, puis on réintroduit gras / code / listes).
  function md(text) {
    var lines = esc(text).split(/\n/), out = [], list = false;
    lines.forEach(function (l) {
      var inl = l.replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/`([^`]+)`/g, '<code>$1</code>');
      var m = /^\s*(?:[-•*]|\d+[.)])\s+(.*)$/.exec(inl);
      if (m) { if (!list) { out.push('<ul>'); list = true; } out.push('<li>' + m[1] + '</li>'); return; }
      if (list) { out.push('</ul>'); list = false; }
      if (/^\s*#{1,4}\s+/.test(inl)) inl = '<b>' + inl.replace(/^\s*#{1,4}\s+/, '') + '</b>';
      if (inl.trim()) out.push('<p dir="auto">' + inl + '</p>');
    });
    if (list) out.push('</ul>');
    return out.join('');
  }

  var ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>';

  function mount(cfg) {
    if (!cfg || !cfg.url || document.getElementById('ccRoot')) return null;
    if (!document.getElementById('ccCss')) { var st = document.createElement('style'); st.id = 'ccCss'; st.textContent = CSS; document.head.appendChild(st); }
    var root = document.createElement('div');
    root.id = 'ccRoot';
    root.className = cfg.autoDark === false ? '' : 'cc-auto';
    if (cfg.accent) root.style.setProperty('--cc-accent', cfg.accent);
    root.innerHTML =
      '<button type="button" class="cc-btn" aria-expanded="false" aria-controls="ccPanel">' + ICON + '<span>' + esc(cfg.button || 'Une question ?') + '</span></button>' +
      '<section class="cc-panel" id="ccPanel" role="dialog" aria-label="' + esc(cfg.title || 'Assistant') + '">' +
        '<div class="cc-head"><div class="cc-sp"><b>' + esc(cfg.title || 'Assistant') + '</b><small>' + esc(cfg.subtitle || '') + '</small></div>' +
          '<button type="button" class="cc-ib cc-reset" title="' + esc(cfg.reset || 'Nouvelle conversation') + '" aria-label="' + esc(cfg.reset || 'Nouvelle conversation') + '">↺</button>' +
          '<button type="button" class="cc-ib cc-close" title="' + esc(cfg.close || 'Fermer') + '" aria-label="' + esc(cfg.close || 'Fermer') + '">✕</button></div>' +
        '<div class="cc-body" aria-live="polite"></div>' +
        '<form class="cc-foot"><textarea rows="1" dir="auto" maxlength="4000" aria-label="' + esc(cfg.inputLabel || 'Votre message') + '" placeholder="' + esc(cfg.placeholder || 'Écrivez votre question…') + '"></textarea><button class="cc-send" type="submit">' + esc(cfg.send || 'Envoyer') + '</button></form>' +
        '<div class="cc-note">' + esc(cfg.note || 'Réponses générées par Claude (IA) : elles peuvent contenir des erreurs.') + '</div>' +
      '</section>';
    document.body.appendChild(root);

    var btn = root.querySelector('.cc-btn'), panel = root.querySelector('.cc-panel'), body = root.querySelector('.cc-body');
    var form = root.querySelector('form'), ta = root.querySelector('textarea'), sendBtn = root.querySelector('.cc-send');
    var history = [], busy = false, context = null;

    function add(cls, html) { var d = document.createElement('div'); d.className = 'cc-msg ' + cls; d.innerHTML = html; d.setAttribute('dir', 'auto'); body.appendChild(d); body.scrollTop = body.scrollHeight; return d; }
    function welcome() {
      body.innerHTML = '';
      add('cc-a', md(cfg.welcome || 'Bonjour ! Comment puis-je vous aider ?'));
      if (cfg.suggestions && cfg.suggestions.length) {
        var s = document.createElement('div'); s.className = 'cc-sugg';
        cfg.suggestions.forEach(function (q) { var b = document.createElement('button'); b.type = 'button'; b.textContent = q; b.onclick = function () { s.remove(); ask(q); }; s.appendChild(b); });
        body.appendChild(s);
      }
    }
    function open(v) {
      panel.classList.toggle('cc-open', v); btn.setAttribute('aria-expanded', v ? 'true' : 'false');
      if (v) {
        if (!body.childElementCount) welcome();
        if (cfg.getContext && context === null) { try { context = String(cfg.getContext() || ''); } catch (e) { context = ''; } }
        setTimeout(function () { ta.focus(); }, 30);
      }
    }
    btn.onclick = function () { open(!panel.classList.contains('cc-open')); };
    root.querySelector('.cc-close').onclick = function () { open(false); btn.focus(); };
    root.querySelector('.cc-reset').onclick = function () { if (busy) return; history = []; context = null; if (cfg.getContext) { try { context = String(cfg.getContext() || ''); } catch (e) { context = ''; } } welcome(); };
    panel.addEventListener('keydown', function (e) { if (e.key === 'Escape') { open(false); btn.focus(); } });
    ta.addEventListener('input', function () { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 120) + 'px'; });
    ta.addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit ? form.requestSubmit() : form.dispatchEvent(new Event('submit')); } });
    form.addEventListener('submit', function (e) { e.preventDefault(); var q = ta.value.trim(); if (!q || busy) return; ta.value = ''; ta.style.height = 'auto'; ask(q); });

    async function ask(q, retried) {
      if (!retried) { var sg = body.querySelector('.cc-sugg'); if (sg) sg.remove(); add('cc-u', md(q)); history.push({ role: 'user', content: q }); }
      busy = true; sendBtn.disabled = true;
      var bubble = add('cc-a', '<span class="cc-typing"><i></i><i></i><i></i></span>'), text = '', failed = null;
      try {
        var headers = { 'Content-Type': 'application/json' };
        if (cfg.getHeaders) Object.assign(headers, await cfg.getHeaders());
        var payload = { mode: cfg.mode || 'visitor', messages: history.slice(-30) };
        if (context) payload.context = context;
        var res = await fetch(cfg.url, { method: 'POST', headers: headers, body: JSON.stringify(payload) });
        if (res.status === 401 && cfg.onAuthError && !retried) {
          bubble.remove(); busy = false; sendBtn.disabled = false;
          if (await cfg.onAuthError()) return ask(q, true);
          throw new Error('Accès refusé.');
        }
        if (!res.ok || !res.body) { var j = null; try { j = await res.json(); } catch (e2) {} throw new Error((j && j.error) || ('Erreur ' + res.status)); }
        var reader = res.body.getReader(), dec = new TextDecoder(), buf = '';
        for (;;) {
          var r = await reader.read(); if (r.done) break;
          buf += dec.decode(r.value, { stream: true });
          var parts = buf.split('\n\n'); buf = parts.pop();
          parts.forEach(function (p) {
            var line = p.replace(/^data:\s?/, ''); if (!line) return;
            var ev; try { ev = JSON.parse(line); } catch (e3) { return; }
            if (ev.t) { text += ev.t; bubble.innerHTML = md(text); body.scrollTop = body.scrollHeight; }
            if (ev.error) failed = ev.error;
          });
        }
        if (!text && !failed) failed = cfg.errEmpty || 'Réponse vide. Réessayez.';
      } catch (e) { failed = (e && e.message && !/fetch|network/i.test(e.message)) ? e.message : (cfg.errNet || 'Connexion impossible.'); }
      if (text) history.push({ role: 'assistant', content: text });
      else { bubble.remove(); history.pop(); }   // question non répondue : on la retire pour pouvoir la reposer
      if (failed) add('cc-err', esc(failed));
      busy = false; sendBtn.disabled = false; ta.focus();
    }

    return { open: function () { open(true); }, close: function () { open(false); }, root: root };
  }

  window.ClaudeChat = { mount: mount };
})();
