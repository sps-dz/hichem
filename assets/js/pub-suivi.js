// =====================================================================
//  SUIVI PUB — onglet réservé à l'admin
//   • Seuils de paiement par compte publicitaire, avec rappel à 80 %.
//   • Pixels : recherche par nom et copie de l'ID.
//  Fichier autonome : il s'ajoute au menu avec Ext, sans modifier les autres modules.
//  Meta : lecture seule (GET) avec le token déjà enregistré dans « Comptes Pub ».
//  TikTok : pas lisible depuis le navigateur, ses comptes et pixels se saisissent ici.
// =====================================================================
(function () {
  'use strict';
  if (!window.Ext || window.PubSuivi) return;
  var X = Ext, E = X.esc;

  var TAB = 'pubsuivi';
  var KEY = 'pubSuivi';                                   // dans ExtStore (globalConfig.ext)
  var NEAR = 0.8;
  var LS_TOKEN = 'sponsor_meta_access_token_v1';          // celui de meta-live.js
  var FULL_APP = 'https://claude.ai/artifact/FBdnuGC2xpQE13cdv2gAEJ';
  var ui = { q: '', plat: '', busy: false, msg: '' };

  // ------------------------------------------------------------------ données
  function data() {
    var d = X.store.get(KEY, null) || {};
    return { accounts: d.accounts || {}, pixels: d.pixels || {} };
  }
  function store(d) { X.store.set(KEY, { accounts: d.accounts, pixels: d.pixels }); }

  function num(v) { var n = parseFloat(String(v == null ? '' : v).replace(/\s/g, '').replace(',', '.')); return isFinite(n) ? n : null; }
  function money(v, cur) { return cur && cur !== 'USD' ? (Number(v) || 0).toLocaleString('fr-FR', { maximumFractionDigits: 2 }) + ' ' + cur : X.usd(v); }
  function ratio(a) { return a.threshold > 0 && a.due !== null && a.due !== undefined ? a.due / a.threshold : null; }
  function alerts(d) {
    return Object.keys(d.accounts).map(function (id) { return Object.assign({ id: id }, d.accounts[id]); })
      .filter(function (a) { var r = ratio(a); return r !== null && r >= NEAR; })
      .sort(function (a, b) { return ratio(b) - ratio(a); });
  }
  function plain(s) { return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, ''); }
  function searchPixels(d, q, plat) {
    var n = plain(q).trim();
    return Object.keys(d.pixels).map(function (k) { return Object.assign({ key: k }, d.pixels[k]); })
      .filter(function (p) { return (!plat || p.plat === plat) && (!n || plain(p.name).indexOf(n) >= 0 || String(p.id).toLowerCase().indexOf(n) >= 0); })
      .sort(function (a, b) { return String(a.name).localeCompare(String(b.name), 'fr'); });
  }
  // « nom ; ID ; Meta|TikTok » une ligne par pixel
  function parsePixels(text) {
    var out = [];
    String(text || '').split(/\r?\n/).forEach(function (line) {
      var c = line.split(';').map(function (s) { return s.trim(); });
      if (c.length < 2 || !c[0] || !/^[A-Za-z0-9]{8,32}$/.test(c[1])) return;
      var plat = /tik/i.test(c[2] || '') || /[A-Za-z]/.test(c[1]) ? 'TikTok' : 'Meta';
      out.push({ name: c[0], id: c[1], plat: plat });
    });
    return out;
  }

  // ------------------------------------------------------------------ Meta (lecture seule)
  function token() { try { return String(localStorage.getItem(LS_TOKEN) || '').trim(); } catch (e) { return ''; } }
  function apiVer() { return window.getMetaApiVersion ? window.getMetaApiVersion() : 'v25.0'; }
  function graph(path, params) {
    var u = new URL('https://graph.facebook.com/' + apiVer() + '/' + path);
    Object.keys(params || {}).forEach(function (k) { if (params[k]) u.searchParams.set(k, params[k]); });
    u.searchParams.set('access_token', token());
    return fetch(u.toString(), { method: 'GET' }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (j) {
        if (!res.ok || j.error) throw new Error((j.error && j.error.message) || ('HTTP ' + res.status));
        return j;
      });
    });
  }
  function graphAll(path, params) {
    var out = [];
    function page(after, i) {
      return graph(path, Object.assign({ limit: '100', after: after }, params)).then(function (j) {
        out = out.concat(j.data || []);
        var next = j.paging && j.paging.next && j.paging.cursors && j.paging.cursors.after;
        return next && i < 5 ? page(next, i + 1) : out;
      });
    }
    return page('', 0);
  }
  // Solde dû donné par Meta : en centimes de la monnaie du compte (sauf monnaies sans centimes).
  var NO_CENTS = { CLP: 1, COP: 1, CRC: 1, HUF: 1, ISK: 1, IDR: 1, JPY: 1, KRW: 1, PYG: 1, TWD: 1, VND: 1 };
  function syncAccounts() {
    return graphAll('me/adaccounts', { fields: 'id,name,currency,balance,account_status' }).then(function (rows) {
      var d = data();
      rows.forEach(function (r) {
        var old = d.accounts[r.id] || {}, b = num(r.balance);
        d.accounts[r.id] = Object.assign({}, old, {
          name: r.name || r.id, cur: r.currency || 'USD', plat: 'Meta',
          due: b === null ? null : b / (NO_CENTS[r.currency] ? 1 : 100),
          off: r.account_status !== undefined && Number(r.account_status) !== 1, at: Date.now()
        });
      });
      store(d);
      return rows;
    });
  }
  function syncPixels() {
    return syncAccounts().then(function (rows) {
      var found = [], failed = 0;
      return rows.reduce(function (chain, r) {
        return chain.then(function () {
          return graphAll(r.id + '/adspixels', { fields: 'id,name' }).then(function (px) { found = found.concat(px); }, function () { failed++; });
        });
      }, Promise.resolve()).then(function () {
        var d = data();
        found.forEach(function (p) { d.pixels['Meta_' + p.id] = { name: p.name || p.id, id: String(p.id), plat: 'Meta' }; });
        store(d);
        return { count: found.length, failed: failed };
      });
    });
  }

  // ------------------------------------------------------------------ actions
  function run(promise, done) {
    ui.busy = true; ui.msg = ''; X.rerender();
    promise.then(function (r) { ui.msg = done(r); }, function (e) { ui.msg = 'Lecture Meta impossible : ' + String(e && e.message || e).slice(0, 160); })
      .then(function () { ui.busy = false; X.rerender(); });
  }
  function needToken() {
    if (token()) return false;
    X.toast('Enregistrez d’abord votre token dans « Comptes Pub »', 'warning');
    return true;
  }
  function copy(text) {
    var fallback = function () {
      var t = document.createElement('textarea'); t.value = text; t.style.cssText = 'position:fixed;opacity:0;top:0;left:0';
      document.body.appendChild(t); t.select(); var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) {}
      t.remove();
      X.toast(ok ? 'ID copié' : 'Copie impossible : sélectionnez l’ID', ok ? 'success' : 'warning');
    };
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(function () { X.toast('ID copié', 'success'); }, fallback);
    else fallback();
  }

  // ------------------------------------------------------------------ affichage
  var BTN = 'px-3 py-2 rounded-xl font-bold text-sm ';
  var PRI = BTN + 'bg-indigo-600 text-white', SEC = BTN + 'bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200';

  function accountRow(id, a) {
    var r = ratio(a), color = r === null ? '' : r >= 1 ? '#dc2626' : r >= NEAR ? '#d97706' : '#16a34a';
    var state = r === null ? 'Seuil non saisi' : r >= 1 ? 'Seuil atteint : à payer' : r >= NEAR ? 'Proche du seuil' : 'Sous le seuil';
    if (r !== null) state += ' · ' + Math.floor(Math.max(0, r) * 100) + ' %';
    var due = a.due === null || a.due === undefined ? 'solde inconnu' : money(a.due, a.cur);
    return '<div class="border dark:border-gray-700 rounded-2xl p-4 mb-3">' +
      '<div class="flex justify-between gap-3"><b class="text-gray-800 dark:text-white">' + E(a.name) + '</b><b class="text-gray-800 dark:text-white">' + E(due) + '</b></div>' +
      '<p class="text-xs text-gray-500">' + E(a.plat) + (a.plat === 'Meta' ? ' · solde dû selon Meta, lu le ' + E(X.fmtTs(a.at)) : ' · solde saisi à la main') + (a.off ? ' · compte désactivé' : '') + '</p>' +
      (r === null ? '' : '<div style="height:8px;border-radius:4px;background:#e5e7eb;margin:8px 0;overflow:hidden"><div style="height:8px;width:' + Math.min(100, Math.max(0, r * 100)) + '%;background:' + color + '"></div></div>') +
      '<p class="text-sm font-bold mb-2" style="color:' + (color || '#6b7280') + '">' + E(state) + '</p>' +
      '<form class="flex flex-wrap gap-2 items-end" data-ps-form="' + E(id) + '">' +
      '<label class="text-xs text-gray-500">Seuil (' + E(a.cur) + ')<input name="threshold" inputmode="decimal" class="' + X.input + ' block w-28" value="' + E(a.threshold || '') + '"></label>' +
      (a.plat === 'Meta' ? '' : '<label class="text-xs text-gray-500">Solde dû<input name="due" inputmode="decimal" class="' + X.input + ' block w-28" value="' + E(a.due === null || a.due === undefined ? '' : a.due) + '"></label>') +
      '<button type="submit" class="' + PRI + '">Enregistrer</button>' +
      (a.plat === 'Meta' ? '' : '<button type="button" class="' + SEC + '" data-ps-del-account="' + E(id) + '">Retirer</button>') +
      '</form></div>';
  }
  function pixelRows(d) {
    var list = searchPixels(d, ui.q, ui.plat);
    if (!list.length) return '<p class="text-center py-6 text-gray-400">' + (Object.keys(d.pixels).length ? 'Aucun pixel à ce nom.' : 'Aucun pixel enregistré.') + '</p>';
    return '<p class="text-xs text-gray-500 mb-2">' + list.length + ' pixel(s)</p>' + list.map(function (p) {
      return '<div class="flex items-center gap-3 border dark:border-gray-700 rounded-2xl p-3 mb-2"><div style="flex:1;min-width:0">' +
        '<b class="block text-gray-800 dark:text-white">' + E(p.name) + '</b><span class="text-xs text-gray-500">' + E(p.plat) + '</span>' +
        '<code class="block text-sm text-gray-700 dark:text-gray-200" style="word-break:break-all;user-select:all">' + E(p.id) + '</code></div>' +
        '<button type="button" class="' + PRI + '" data-ps-copy="' + E(p.id) + '">Copier</button></div>';
    }).join('');
  }

  function render(c) {
    if (!X.isAdmin()) { c.innerHTML = '<p class="text-center py-8 text-gray-500">Accès réservé à l’admin</p>'; return; }
    var d = data(), al = alerts(d);
    var ids = Object.keys(d.accounts).sort(function (a, b) { return (ratio(d.accounts[b]) || -1) - (ratio(d.accounts[a]) || -1) || String(d.accounts[a].name).localeCompare(String(d.accounts[b].name)); });
    var banner = al.length ? '<div class="rounded-2xl p-4 mb-4 font-bold text-sm" style="background:#fef3c7;color:#92400e">⚠️ ' + al.map(function (a) { return E(a.name) + ' : ' + E(money(a.due, a.cur)) + ' sur ' + E(money(a.threshold, a.cur)); }).join('<br>⚠️ ') + '</div>' : '';
    var msg = ui.busy ? '<p class="text-sm text-gray-500 mb-3">Lecture en cours…</p>' : ui.msg ? '<p class="text-sm font-bold text-gray-700 dark:text-gray-200 mb-3">' + E(ui.msg) + '</p>' : '';
    var full = '<a class="' + SEC + '" href="' + FULL_APP + '" target="_blank" rel="noopener noreferrer">Alertes sponsors et TikTok (application Claude)</a>';
    var add = '<details class="mt-2"><summary class="cursor-pointer text-sm font-bold text-indigo-600">Ajouter un compte TikTok (saisie à la main)</summary>' +
      '<form class="flex flex-wrap gap-2 mt-2" data-ps-new-account><input name="name" required maxlength="60" placeholder="Nom du compte" class="' + X.input + '"><button type="submit" class="' + PRI + '">Ajouter</button></form></details>';
    c.innerHTML = msg + banner +
      X.card('Seuils de paiement', 'fa-gauge-high', (ids.length ? ids.map(function (id) { return accountRow(id, d.accounts[id]); }).join('') : '<p class="text-sm text-gray-500 mb-2">Appuyez sur « Lire Meta » pour afficher vos comptes.</p>') + add,
        '<button type="button" class="' + PRI + '" data-ps-sync' + (ui.busy ? ' disabled' : '') + '>Lire Meta</button>') +
      X.card('Mes pixels', 'fa-code',
        '<div class="flex gap-2 mb-3"><input type="search" data-ps-q placeholder="Chercher par nom ou ID" class="' + X.input + '" style="flex:1;min-width:0" value="' + E(ui.q) + '">' +
        '<select data-ps-plat class="' + X.input + '">' + [['', 'Tous'], ['Meta', 'Meta'], ['TikTok', 'TikTok']].map(function (o) { return '<option value="' + o[0] + '"' + (ui.plat === o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select></div>' +
        '<div data-ps-list>' + pixelRows(d) + '</div>' +
        '<details class="mt-3"><summary class="cursor-pointer text-sm font-bold text-indigo-600">Coller une liste de pixels</summary>' +
        '<form class="mt-2" data-ps-import><textarea name="list" rows="5" class="' + X.input + ' w-full" placeholder="nom ; ID ; Meta ou TikTok (un par ligne)"></textarea><button type="submit" class="' + PRI + ' mt-2">Importer</button></form></details>',
        '<button type="button" class="' + SEC + '" data-ps-sync-pixels' + (ui.busy ? ' disabled' : '') + '>Lire Meta</button>') +
      '<div class="mb-6">' + full + '</div>';
  }

  // ------------------------------------------------------------------ événements (délégués, limités à cet onglet)
  function here(t) { return window.appState && appState.currentTab === TAB && X.isAdmin() && t && t.closest && t.closest('#tabContentContainer'); }
  function list() { var n = document.querySelector('#tabContentContainer [data-ps-list]'); if (n) n.innerHTML = pixelRows(data()); }
  document.addEventListener('input', function (e) { if (here(e.target) && e.target.hasAttribute('data-ps-q')) { ui.q = e.target.value; list(); } });
  document.addEventListener('change', function (e) { if (here(e.target) && e.target.hasAttribute('data-ps-plat')) { ui.plat = e.target.value; list(); } });
  document.addEventListener('click', function (e) {
    if (!here(e.target)) return;
    var b = e.target.closest('button'); if (!b) return;
    if (b.hasAttribute('data-ps-copy')) return copy(b.getAttribute('data-ps-copy'));
    if (b.hasAttribute('data-ps-sync')) { if (!needToken()) run(syncAccounts(), function (r) { return r.length + ' compte(s) Meta lu(s).'; }); return; }
    if (b.hasAttribute('data-ps-sync-pixels')) { if (!needToken()) run(syncPixels(), function (r) { return r.count + ' pixel(s) lu(s)' + (r.failed ? ', ' + r.failed + ' compte(s) non lu(s).' : '.'); }); return; }
    if (b.hasAttribute('data-ps-del-account')) { var d = data(); delete d.accounts[b.getAttribute('data-ps-del-account')]; store(d); X.rerender(); }
  });
  document.addEventListener('submit', function (e) {
    var f = e.target; if (!here(f)) return;
    var d = data();
    if (f.hasAttribute('data-ps-form')) {
      var a = d.accounts[f.getAttribute('data-ps-form')]; e.preventDefault(); if (!a) return;
      var th = num(f.elements.threshold.value);
      a.threshold = th > 0 ? th : 0;
      if (f.elements.due) a.due = num(f.elements.due.value);
      store(d); X.toast('Seuil enregistré', 'success'); X.rerender();
    } else if (f.hasAttribute('data-ps-new-account')) {
      e.preventDefault();
      var name = String(f.elements.name.value || '').trim(); if (!name) return;
      d.accounts[X.uid('tt')] = { name: name, cur: 'USD', plat: 'TikTok', due: null, threshold: 0 };
      store(d); X.rerender();
    } else if (f.hasAttribute('data-ps-import')) {
      e.preventDefault();
      var px = parsePixels(f.elements.list.value);
      if (!px.length) return X.toast('Aucune ligne reconnue (nom ; ID ; plateforme)', 'warning');
      px.forEach(function (p) { d.pixels[p.plat + '_' + p.id] = p; });
      store(d); X.toast(px.length + ' pixel(s) importé(s)', 'success'); X.rerender();
    }
  });

  // ------------------------------------------------------------------ rappel à l'ouverture (une fois par session)
  var reminded = false;
  document.addEventListener('ext:rendered', function () {
    if (reminded || !X.isAdmin()) return;
    var al = alerts(data());
    if (!al.length) return;
    reminded = true;
    X.toast('Paiement pub à prévoir : ' + al.map(function (a) { return a.name; }).join(', '), 'warning');
  });

  X.registerTab(TAB, { render: render, nav: { group: 'gestion', groupLabel: 'Gestion', groupIcon: 'fa-briefcase', label: 'Suivi pub', icon: 'fa-gauge-high' } });
  window.PubSuivi = { ratio: ratio, alerts: alerts, searchPixels: searchPixels, parsePixels: parsePixels };
})();
