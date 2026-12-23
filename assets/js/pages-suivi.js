/* Suivi par page : un client peut avoir plusieurs pages (Facebook/Instagram/TikTok).
 * - client.pages = [{ id, name, link }]
 * - sponsor (date fixe : transaction/todo, ou ouvert) et paiement : champ facultatif pageId
 * - fiche client : édition des pages + dépensé / payé / reste dû par page, par mois
 * Aucune donnée existante n'est modifiée : l'historique reste « Sans page » et se rattache un par un. */
(function () {
  'use strict';
  var X = window.Ext; if (!X) return;
  var E = X.esc, J = X.js;
  var MAX_PAGES = 20;
  var ui = { month: '', filter: '' };

  function num(v) { v = Number(v); return isFinite(v) ? v : 0; }
  function today() { return typeof X.today === 'function' ? X.today() : new Date().toISOString().slice(0, 10); }
  function client(id) { return X.find(appState.clients, id); }
  function pagesOf(c) { return Array.isArray(c && c.pages) ? c.pages : []; }
  function pageLabel(c, id) { if (!id) return 'Sans page'; var p = pagesOf(c).filter(function (x) { return x.id === id; })[0]; return p ? p.name : 'Page supprimée'; }
  function inMonth(d, m) { return String(d || '').slice(0, 7) === m; }
  function save(c) { if (c) c.updatedAt = Date.now(); X.save(); }
  function dzd(n) { return X.fmt(n); }
  function usd(n) { return X.usd(n); }

  // ------------------------------------------------------------------ calcul
  function compute(c, m) {
    var by = {};
    function slot(id) { id = id || ''; return by[id] || (by[id] = { id: id, n: 0, dzd: 0, usd: 0, paid: 0, due: 0 }); }
    (appState.transactions || []).forEach(function (t) {
      if (!t || t.clientId !== c.id) return;
      var s = slot(t.pageId), p = num(t.priceDzd), inM = inMonth(t.date, m);
      if (!t.paid) s.due += p;
      if (inM) { s.n++; s.dzd += p; s.usd += num(t.amount); if (t.paid) s.paid += p; }
    });
    var seen = {};
    (appState.openSponsorDays || []).forEach(function (d) {
      var sp = d && X.find(appState.openSponsors, d.sponsorId);
      if (!sp || sp.clientId !== c.id) return;
      var s = slot(sp.pageId); s.due += num(d.dzd);
      if (inMonth(d.date, m)) { s.dzd += num(d.dzd); s.usd += num(d.usd); if (!seen[sp.id]) { seen[sp.id] = 1; s.n++; } }
    });
    (appState.payments || []).forEach(function (p) {
      if (!p || p.clientId !== c.id) return;
      var s = slot(p.pageId), a = num(p.amount); s.due -= a;
      if (inMonth(p.date, m)) s.paid += a;
    });
    return by;
  }

  // ------------------------------------------------------------------ fiche client
  function orphans(c) {
    var out = [];
    (appState.transactions || []).forEach(function (t) { if (t && t.clientId === c.id && !t.pageId) out.push({ k: 'tx', id: t.id, d: t.date, l: (t.offerName || 'Sponsor') + ' · ' + dzd(num(t.priceDzd)) }); });
    (appState.openSponsors || []).forEach(function (s) { if (s && s.clientId === c.id && !s.pageId) out.push({ k: 'os', id: s.id, d: s.startDate, l: 'Sponsor ouvert · ' + (s.campaignName || (s.platform || '')) }); });
    out.sort(function (a, b) { return String(b.d).localeCompare(String(a.d)); });
    return out;
  }

  function boxHtml(c) {
    var m = ui.month || today().slice(0, 7), pages = pagesOf(c), by = compute(c, m), cid = J(c.id);
    var inp = X.input + ' w-full', h = '<div id="pgSuiviBox" class="rounded-2xl border dark:border-gray-700 p-4 bg-gray-50 dark:bg-gray-900/30 space-y-3">' +
      '<div class="flex flex-wrap items-center justify-between gap-2"><h4 class="font-black text-gray-800 dark:text-white"><i class="fas fa-layer-group mr-1"></i>Pages et suivi par page</h4>' +
      '<div class="flex items-center gap-2 text-xs"><label for="pgMonth" class="font-bold text-gray-500">Mois</label><input id="pgMonth" type="month" value="' + E(m) + '" onchange="pgMonth(\'' + cid + '\', this.value)" class="' + X.input + '"></div></div>';
    // liste des pages
    h += '<div class="space-y-1">' + (pages.length ? pages.map(function (p) {
      return '<div class="flex items-center justify-between gap-2 text-sm bg-white dark:bg-gray-800 rounded-xl border dark:border-gray-700 px-3 py-2"><div class="min-w-0"><b>' + E(p.name) + '</b>' +
        (p.link ? ' <a href="' + E(p.link) + '" target="_blank" rel="noopener noreferrer" class="text-indigo-600 text-xs ml-1">lien</a>' : '') + '</div>' +
        '<button type="button" onclick="pgDelete(\'' + cid + '\',\'' + J(p.id) + '\')" class="text-gray-400 hover:text-red-500 text-xs font-bold" title="Retirer cette page"><i class="fas fa-trash-alt"></i></button></div>';
    }).join('') : '<p class="text-xs text-gray-500">Aucune page enregistrée. Ajoutez-en une pour suivre les dépenses page par page.</p>') + '</div>';
    if (pages.length < MAX_PAGES) h += '<div class="grid grid-cols-1 md:grid-cols-5 gap-2"><input id="pgName" maxlength="80" placeholder="Nom de la page" class="' + inp + ' md:col-span-2"><input id="pgLink" maxlength="300" placeholder="Lien (facultatif)" class="' + inp + ' md:col-span-2"><button type="button" onclick="pgAdd(\'' + cid + '\')" class="px-3 py-2 rounded-xl bg-indigo-600 text-white text-sm font-bold">Ajouter</button></div>';
    // cartes par page
    var ids = pages.map(function (p) { return p.id; }); if (by['']) ids.push(''); Object.keys(by).forEach(function (k) { if (k && ids.indexOf(k) === -1) ids.push(k); });
    var tot = { n: 0, dzd: 0, usd: 0, paid: 0, due: 0 };
    ids.forEach(function (id) { var s = by[id]; if (s) { tot.n += s.n; tot.dzd += s.dzd; tot.usd += s.usd; tot.paid += s.paid; tot.due += s.due; } });
    if (ids.length) {
      h += '<div class="flex flex-wrap gap-1 text-xs"><button type="button" onclick="pgFilter(\'' + cid + '\',\'\')" class="px-3 py-1 rounded-full border font-bold ' + (!ui.filter ? 'bg-indigo-600 text-white' : 'bg-white') + '">Toutes</button>' +
        ids.map(function (id) { return '<button type="button" onclick="pgFilter(\'' + cid + '\',\'' + J(id || '_none') + '\')" class="px-3 py-1 rounded-full border font-bold ' + ((ui.filter === (id || '_none')) ? 'bg-indigo-600 text-white' : 'bg-white') + '">' + E(pageLabel(c, id)) + '</button>'; }).join('') + '</div>';
      h += '<div class="grid grid-cols-1 md:grid-cols-2 gap-2">' + ids.filter(function (id) { return !ui.filter || ui.filter === (id || '_none'); }).map(function (id) {
        var s = by[id] || { n: 0, dzd: 0, usd: 0, paid: 0, due: 0 };
        return '<div class="bg-white dark:bg-gray-800 rounded-xl border dark:border-gray-700 p-3"><div class="font-black text-sm mb-1">' + E(pageLabel(c, id)) + ' <span class="text-[11px] font-normal text-gray-400">' + s.n + ' sponsor' + (s.n > 1 ? 's' : '') + '</span></div>' +
          '<div class="text-sm">Dépensé : <b>' + dzd(s.dzd) + '</b> <span class="text-gray-500">≈ ' + usd(s.usd) + '</span></div>' +
          '<div class="text-sm">Payé ce mois : <b class="text-green-600">' + dzd(s.paid) + '</b></div>' +
          '<div class="text-sm">Reste dû (cumul) : <b class="' + (s.due > 0.5 ? 'text-red-600' : 'text-gray-700') + '">' + dzd(s.due) + '</b></div></div>';
      }).join('') + '</div>';
      h += '<div class="text-xs text-gray-600 dark:text-gray-300">Total toutes pages : dépensé <b>' + dzd(tot.dzd) + '</b> ≈ ' + usd(tot.usd) + ' · payé <b>' + dzd(tot.paid) + '</b> · reste dû <b>' + dzd(tot.due) + '</b></div>';
    }
    // rattachement de l'historique
    var orp = orphans(c);
    if (pages.length && orp.length) {
      h += '<details class="text-xs"><summary class="cursor-pointer font-bold text-gray-600">' + orp.length + ' sponsor' + (orp.length > 1 ? 's' : '') + ' sans page — rattacher</summary><div class="mt-2 space-y-1">' +
        orp.slice(0, 15).map(function (o) {
          return '<div class="flex items-center justify-between gap-2 bg-white dark:bg-gray-800 border rounded-lg px-2 py-1"><span>' + E(X.fmtDate(o.d)) + ' · ' + E(o.l) + '</span>' +
            '<select onchange="pgAssign(\'' + cid + '\',\'' + o.k + '\',\'' + J(o.id) + '\',this.value)" class="' + X.input + '"><option value="">Choisir la page…</option>' +
            pages.map(function (p) { return '<option value="' + E(p.id) + '">' + E(p.name) + '</option>'; }).join('') + '</select></div>';
        }).join('') + (orp.length > 15 ? '<p class="text-gray-400">… et ' + (orp.length - 15) + ' autres (rattachez-les au fur et à mesure).</p>' : '') + '</div></details>';
    }
    return h + '<p class="text-[11px] text-gray-400">Le « reste dû » est calculé par page à partir des sponsors non payés moins les paiements affectés à la page. Les paiements sans page sont comptés dans « Sans page ».</p></div>';
  }

  function refresh(cid) {
    var box = document.getElementById('pgSuiviBox'), c = client(cid); if (!box || !c) return;
    var tmp = document.createElement('div'); tmp.innerHTML = boxHtml(c); box.replaceWith(tmp.firstChild);
  }
  window.pgMonth = function (cid, v) { if (/^\d{4}-\d{2}$/.test(v)) { ui.month = v; refresh(cid); } };
  window.pgFilter = function (cid, id) { ui.filter = id; refresh(cid); };
  window.pgAdd = function (cid) {
    var c = client(cid); if (!c) return;
    var name = String((document.getElementById('pgName') || {}).value || '').trim().slice(0, 80), link = String((document.getElementById('pgLink') || {}).value || '').trim().slice(0, 300);
    if (!name) return X.toast('Nom de la page requis', 'error');
    if (link && !/^https:\/\//i.test(link)) return X.toast('Le lien doit commencer par https://', 'error');
    if (!Array.isArray(c.pages)) c.pages = [];
    if (c.pages.length >= MAX_PAGES) return X.toast('20 pages maximum', 'error');
    if (c.pages.some(function (p) { return String(p.name).toLowerCase() === name.toLowerCase(); })) return X.toast('Cette page existe déjà', 'warning');
    c.pages.push({ id: X.uid('pg'), name: name, link: link });
    X.log('Page ajoutée au client', c.name + ' — ' + name); save(c); refresh(cid); X.toast('Page ajoutée', 'success');
  };
  window.pgDelete = function (cid, pid) {
    var c = client(cid); if (!c) return;
    var used = (appState.transactions || []).concat(appState.openSponsors || [], appState.payments || []).filter(function (x) { return x && x.clientId === cid && x.pageId === pid; }).length;
    if (!confirm('Retirer cette page de la fiche ?' + (used ? '\n' + used + ' sponsor(s)/paiement(s) y sont rattachés : ils apparaîtront comme « Page supprimée ».' : ''))) return;
    c.pages = pagesOf(c).filter(function (p) { return p.id !== pid; });
    X.log('Page retirée du client', c.name); save(c); refresh(cid);
  };
  window.pgAssign = async function (cid, kind, id, pageId) {
    if (!pageId) return;
    try {
      if (kind === 'tx') { var t = X.find(appState.transactions, id); if (!t) return; t.pageId = pageId; t.updatedAt = Date.now(); X.save(); }
      else { await window.osSetPage(id, pageId); }
      X.log('Sponsor rattaché à une page', X.find(appState.clients, cid).name); X.toast('Rattaché', 'success'); refresh(cid);
    } catch (e) { X.toast(String(e && e.message || e), 'error'); }
  };

  // injection dans la fiche client (après les KPI)
  X.wrap('openClientProfile', null, function (id) {
    var c = client(id), modal = document.getElementById('clientProfileModal'); if (!c || !modal || document.getElementById('pgSuiviBox')) return;
    var body = modal.querySelector('.overflow-y-auto'); if (!body) return;
    var tmp = document.createElement('div'); tmp.innerHTML = boxHtml(c);
    body.insertBefore(tmp.firstChild, body.children[1] || null);
  });

  // ------------------------------------------------------------------ sélecteurs « Page » dans les formulaires
  function selectHtml(id, label) {
    return '<div id="' + id + 'Wrap" class="hidden"><label class="block text-sm font-bold text-gray-700 mb-2" for="' + id + '">' + label + '</label><select id="' + id + '" class="w-full p-4 border rounded-2xl bg-gray-50"></select></div>';
  }
  function fill(selId, clientId) {
    var sel = document.getElementById(selId), wrap = document.getElementById(selId + 'Wrap'); if (!sel || !wrap) return;
    var c = clientId ? client(clientId) : null, pages = pagesOf(c), key = (c ? c.id : '') + '|' + pages.map(function (p) { return p.id; }).join(',');
    if (sel.dataset.key === key) return;
    sel.dataset.key = key;
    if (!pages.length) { wrap.classList.add('hidden'); sel.innerHTML = ''; sel.dataset.required = '0'; return; }
    var need = pages.length >= 2 && selId === 'todoPageId';
    sel.innerHTML = (pages.length === 1 ? '' : '<option value="">' + (need ? 'Choisir la page (obligatoire)' : 'Non affecté') + '</option>') +
      pages.map(function (p) { return '<option value="' + E(p.id) + '">' + E(p.name) + '</option>'; }).join('');
    sel.dataset.required = need ? '1' : '0';
    wrap.classList.remove('hidden');
  }
  function inject() {
    var ad = document.getElementById('todoAdAccountId');
    if (ad && !document.getElementById('todoPageIdWrap')) { var a = ad.closest('#newTodoForm > *') || ad.parentNode; a.insertAdjacentHTML('afterend', selectHtml('todoPageId', 'Page du client')); }
    var pc = document.getElementById('paymentClientId');
    if (pc && !document.getElementById('paymentPageIdWrap')) { var p = pc.parentNode; p.insertAdjacentHTML('afterend', selectHtml('paymentPageId', 'Page concernée (facultatif)')); }
    fill('todoPageId', (document.getElementById('todoClientId') || {}).value);
    fill('paymentPageId', (document.getElementById('paymentClientId') || {}).value);
  }
  var timer = null;
  function schedule() { if (timer) return; timer = setTimeout(function () { timer = null; try { inject(); } catch (e) {} }, 150); }
  new MutationObserver(schedule).observe(document.documentElement, { childList: true, subtree: true });
  setInterval(function () { try { inject(); } catch (e) {} }, 800); // le choix du client change la valeur d'un champ caché sans événement
  schedule();
})();
