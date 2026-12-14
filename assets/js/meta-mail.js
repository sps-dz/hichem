// =====================================================================
//  EMAILS META → ÉTAT DES SPONSORS
//
//  Le script Google Apps Script (tools/gmail-meta) lit les emails de Meta et écrit
//  un document par email dans la collection `metaEvents` (approuvée, refusée,
//  reçu de paiement, échec de paiement, compte restreint).
//
//  Ce module :
//   • lit SEULEMENT les nouveaux événements (curseur createdAt gardé sur l'appareil) :
//     0 relecture des anciens, 1 lecture par nouvel email ;
//   • retrouve le client par le nom de la pub / de la campagne (ou son code client) ;
//   • pub approuvée + client sûr + UNE seule tâche « En attente » → la tâche passe « En cours »
//     (aucun effet sur l'argent : pas de vente, pas de dette, pas de caisse) ;
//   • tout le reste (refus, plusieurs tâches, client incertain) est PROPOSÉ, jamais appliqué seul ;
//   • reçus : dépense Meta réelle en $ par campagne et par client (information) ;
//   • compte restreint / paiement échoué : alerte rouge.
//
//  « Traité » est écrit sur l'événement EN TRANSACTION : un seul appareil applique l'action.
// =====================================================================
(function () {
  'use strict';
  if (!window.Ext) return;
  var X = Ext, E = X.esc, J = X.js;

  var COL = 'metaEvents';
  var CACHE_KEY = 'metaMail.v1';
  var KEEP = 300;                                   // événements gardés sur l'appareil
  var MM = window.MetaMail = { events: [], ready: false };
  var ui = { filter: 'todo' };

  // ------------------------------------------------------------------ utilitaires purs (testés)
  function norm(s) {
    return String(s == null ? '' : s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9؀-ۿ]+/g, ' ').trim();
  }
  function compact(s) { return norm(s).replace(/ /g, ''); }

  // Score de correspondance entre un texte (nom de pub / campagne) et un client.
  //  100 : le code client (readableId) apparaît ; 80-95 : le nom complet en mots entiers ;
  //  60-75 : le nom collé (« kahinaparis », « presentation_exp1624 ») ; 0 : rien.
  //  Bonus de longueur : « Lina Shop » l'emporte sur « Lina » quand les deux apparaissent.
  function scoreClient(text, c) {
    if (!c || !text) return 0;
    var t = ' ' + norm(text) + ' ', tc = compact(text);
    var rid = compact(c.readableId);
    if (rid.length >= 3 && tc.indexOf(rid) > -1 && /[0-9]/.test(rid)) return 100;
    var n = norm(c.name), nc = compact(c.name), bonus = Math.min(15, Math.floor(nc.length / 2));
    if (n.length >= 3 && t.indexOf(' ' + n + ' ') > -1) return 80 + bonus;
    if (nc.length >= 5 && tc.indexOf(nc) > -1) return 60 + bonus;
    return 0;
  }

  // Meilleur client pour un texte. sure = un seul client au meilleur score, et score >= 80
  // (ou 60 si aucun autre client n'approche).
  function matchClient(text, clients) {
    var best = [], top = 0;
    (clients || []).forEach(function (c) {
      var s = scoreClient(text, c);
      if (s > top) { top = s; best = [c]; } else if (s && s === top) best.push(c);
    });
    if (!top) return { client: null, score: 0, sure: false, candidates: [] };
    var others = (clients || []).filter(function (c) { return best.indexOf(c) < 0 && scoreClient(text, c) >= 60; });
    // sûr : un seul gagnant, trouvé en mots entiers (>= 80) ou seul candidat collé.
    var sure = best.length === 1 && (top >= 80 || others.length === 0);
    return { client: best.length === 1 ? best[0] : null, score: top, sure: sure, candidates: best.slice(0, 5) };
  }

  // Textes à examiner pour un événement : nom de chaque pub (approuvée/refusée) ou de chaque campagne (reçu).
  function labelsOf(ev) {
    if (!ev) return [];
    if (Array.isArray(ev.ads) && ev.ads.length) return ev.ads.map(function (a) { return a && (a.name + ' ' + (a.text || '')); });
    if (Array.isArray(ev.campaigns)) return ev.campaigns.map(function (c) { return c && c.name; });
    return [];
  }

  // Pour chaque ligne de l'événement : client trouvé + tâches « En attente / En cours » de ce client.
  function analyse(ev, state) {
    var clients = (state && state.clients) || [];
    var todos = (state && state.todoTransactions) || [];
    return labelsOf(ev).map(function (label, i) {
      var m = matchClient(label, clients);
      var tasks = m.client ? todos.filter(function (t) { return t && t.clientId === m.client.id && (t.status === 'pending' || t.status === 'in_progress'); }) : [];
      var row = { i: i, label: label || '', match: m, tasks: tasks };
      if (ev.type === 'receipt' && ev.campaigns && ev.campaigns[i]) row.usd = Number(ev.campaigns[i].usd) || 0;
      return row;
    });
  }

  // Action automatique autorisée ? Uniquement : pub approuvée, client sûr, exactement UNE tâche « En attente ».
  function autoPlan(ev, state) {
    if (!ev || ev.type !== 'approved' || ev.handled) return [];
    var plan = [], seen = {};
    analyse(ev, state).forEach(function (r) {
      if (!r.match.sure) return;
      var pending = r.tasks.filter(function (t) { return t.status === 'pending'; });
      if (pending.length === 1 && !seen[pending[0].id]) { seen[pending[0].id] = true; plan.push({ todoId: pending[0].id, clientId: r.match.client.id }); }
    });
    return plan;
  }

  // Dépense Meta réelle ($) par client sur un mois (AAAA-MM), d'après les reçus.
  function spendByClient(events, state, ym) {
    var out = {}, unmatched = 0;
    (events || []).forEach(function (ev) {
      if (!ev || ev.type !== 'receipt' || (ym && String(ev.date).slice(0, 7) !== ym)) return;
      analyse(ev, state).forEach(function (r) {
        if (r.match.client) out[r.match.client.id] = Math.round(((out[r.match.client.id] || 0) + r.usd) * 100) / 100;
        else unmatched = Math.round((unmatched + (r.usd || 0)) * 100) / 100;
      });
    });
    return { byClient: out, unmatched: unmatched };
  }

  MM._test = { norm: norm, scoreClient: scoreClient, matchClient: matchClient, analyse: analyse, autoPlan: autoPlan, spendByClient: spendByClient, labelsOf: labelsOf };

  // ------------------------------------------------------------------ cache local (aucune relecture Firestore)
  function loadCache() {
    try { var c = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null'); if (c && Array.isArray(c.events)) { MM.events = c.events; MM.cursor = c.cursor || 0; } } catch (e) {}
  }
  function saveCache() {
    try {
      MM.events.sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0); });
      if (MM.events.length > KEEP) MM.events.length = KEEP;
      localStorage.setItem(CACHE_KEY, JSON.stringify({ events: MM.events, cursor: MM.cursor || 0 }));
    } catch (e) {}
  }
  function upsert(ev) {
    var i = MM.events.findIndex(function (x) { return x.id === ev.id; });
    if (i > -1) MM.events[i] = ev; else MM.events.push(ev);
    if ((ev.createdAt || 0) > (MM.cursor || 0)) MM.cursor = ev.createdAt;
  }

  // ------------------------------------------------------------------ Firestore
  function fdb() { try { return (typeof getDb === 'function' ? getDb() : null) || (window.firebase && firebase.firestore ? firebase.firestore() : null); } catch (e) { return null; } }
  function isAdminAuth() { try { return !!(window.auth && auth.currentUser) && (!appState.session || appState.session.type !== 'employee'); } catch (e) { return false; } }
  function ro() { return typeof window.isReadOnlySession === 'function' && window.isReadOnlySession(); }

  var unsub = null;
  function listen() {
    if (unsub || !isAdminAuth()) return;
    var db = fdb(); if (!db) return;
    loadCache();
    // Premier lancement : 14 derniers jours seulement. Ensuite : uniquement ce qui est plus récent que le curseur.
    var since = MM.cursor || (Date.now() - 14 * 86400000);
    try {
      unsub = db.collection(COL).where('createdAt', '>', since).orderBy('createdAt', 'asc').limit(200).onSnapshot(function (snap) {
        var fresh = [];
        snap.docChanges().forEach(function (ch) {
          if (ch.type === 'removed') return;
          var ev = Object.assign({ id: ch.doc.id }, ch.doc.data());
          var known = MM.events.some(function (x) { return x.id === ev.id; });
          upsert(ev);
          if (!known && ch.type === 'added') fresh.push(ev);
        });
        saveCache();
        MM.ready = true;
        fresh.forEach(onNewEvent);
        badge();
        if (window.appState && appState.currentTab === 'metamail') X.rerender();
      }, function (err) { console.warn('[MetaMail]', err && err.message); MM.error = String(err && err.message || err); badge(); });
    } catch (e) { console.warn('[MetaMail]', e); }
  }

  async function markHandled(ev, note) {
    var db = fdb(); if (!db || ro()) throw new Error('Lecture seule');
    var ref = db.collection(COL).doc(ev.id), who = X.actor();
    var ok = await db.runTransaction(async function (t) {
      var s = await t.get(ref);
      if (!s.exists || s.data().handled) return false;                // déjà traité ailleurs
      t.update(ref, { handled: true, handledBy: who, handledAt: Date.now(), handledNote: String(note || '').slice(0, 200) });
      return true;
    });
    ev.handled = true; ev.handledBy = who; ev.handledAt = Date.now(); ev.handledNote = note || '';
    upsert(ev); saveCache();
    return ok;
  }

  function setTodo(todoId, patch) {
    var t = (appState.todoTransactions || []).find(function (x) { return x && x.id === todoId; });
    if (!t) return false;
    Object.assign(t, patch, { updatedAt: Date.now() });
    return true;
  }

  // ------------------------------------------------------------------ automatisme (sans argent)
  async function onNewEvent(ev) {
    if (ev.type === 'restricted' || ev.type === 'payment_failed') {
      X.toast((ev.type === 'restricted' ? 'Meta : compte publicitaire restreint' : 'Meta : paiement échoué') + ' — voir l’onglet Emails Meta', 'error');
      return;
    }
    if (ev.handled || ro()) return;
    var plan = autoPlan(ev, appState);
    if (!plan.length) return;
    try {
      if (!(await markHandled(ev, 'auto : ' + plan.length + ' tâche(s) en cours'))) return;   // un autre appareil l'a fait
      var n = 0;
      plan.forEach(function (p) { if (setTodo(p.todoId, { status: 'in_progress', metaStatus: 'approved', metaEventId: ev.id, metaAt: ev.createdAt })) n++; });
      if (n) { X.log('Emails Meta', 'Pub approuvée → ' + n + ' tâche(s) passée(s) En cours'); X.save(); X.toast('Meta : ' + n + ' pub(s) approuvée(s) → tâche passée En cours', 'success'); }
    } catch (e) { console.warn('[MetaMail] auto', e); }
  }

  // ------------------------------------------------------------------ actions manuelles
  window.mmApply = async function (evId, i, todoId, status) {
    var ev = MM.events.find(function (x) { return x.id === evId; }); if (!ev) return;
    try {
      var patch = { metaStatus: ev.type, metaEventId: ev.id, metaAt: ev.createdAt };
      if (status === 'in_progress') patch.status = 'in_progress';
      if (!setTodo(todoId, patch)) { X.toast('Tâche introuvable', 'error'); return; }
      if (status === 'problem' && typeof window.changeTodoStatus === 'function') window.changeTodoStatus(todoId, 'problem', 'todo');
      else X.save();
      await markHandled(ev, 'manuel');
      X.log('Emails Meta', 'Action ' + (status || 'lien') + ' sur tâche ' + todoId);
      X.toast('Mis à jour', 'success');
    } catch (e) { X.toast(String(e && e.message || e), 'error'); }
    X.rerender();
  };
  window.mmDone = async function (evId) {
    var ev = MM.events.find(function (x) { return x.id === evId; }); if (!ev) return;
    try { await markHandled(ev, 'vu'); } catch (e) { X.toast(String(e && e.message || e), 'error'); }
    X.rerender();
  };
  window.mmFilter = function (f) { ui.filter = f; X.rerender(); };

  // ------------------------------------------------------------------ affichage
  var TYPES = {
    approved: ['Approuvée', 'bg-green-100 text-green-700', 'fa-check-circle'],
    rejected: ['Refusée', 'bg-red-100 text-red-700', 'fa-times-circle'],
    receipt: ['Reçu', 'bg-blue-100 text-blue-700', 'fa-receipt'],
    payment_failed: ['Paiement échoué', 'bg-red-600 text-white', 'fa-credit-card'],
    restricted: ['Compte restreint', 'bg-red-600 text-white', 'fa-ban']
  };
  function pill(type) { var t = TYPES[type] || [type, 'bg-gray-100 text-gray-700', 'fa-envelope']; return '<span class="px-2 py-1 rounded-lg text-[11px] font-black ' + t[1] + '"><i class="fas ' + t[2] + ' mr-1"></i>' + E(t[0]) + '</span>'; }
  function clientLink(c) { return c ? '<b>' + E(c.name) + '</b>' : '<span class="text-amber-600 font-bold">Client non trouvé</span>'; }

  function rowsHtml(ev) {
    return analyse(ev, appState).map(function (r) {
      var actions = '';
      if (!ev.handled && r.match.client && (ev.type === 'approved' || ev.type === 'rejected')) {
        actions = r.tasks.length ? r.tasks.map(function (t) {
          var lbl = (t.offerName || 'Tâche') + ' · ' + X.fmtDate(t.date);       // X.btn échappe lui-même
          return ev.type === 'approved'
            ? X.btn('En cours : ' + lbl, "mmApply('" + J(ev.id) + "'," + r.i + ",'" + J(t.id) + "','in_progress')", 'bg-green-600 text-white', 'fa-play')
            : X.btn('Problème : ' + lbl, "mmApply('" + J(ev.id) + "'," + r.i + ",'" + J(t.id) + "','problem')", 'bg-red-600 text-white', 'fa-exclamation-triangle');
        }).join(' ') : '<span class="text-xs text-gray-400">Aucune tâche en attente pour ce client</span>';
      }
      var sure = r.match.client ? (r.match.sure ? '' : ' <span class="text-[10px] text-amber-600">(à vérifier)</span>') : '';
      var many = !r.match.client && r.match.candidates.length > 1 ? '<span class="text-[11px] text-gray-500"> · possibles : ' + r.match.candidates.map(function (c) { return E(c.name); }).join(', ') + '</span>' : '';
      return '<div class="border-t dark:border-gray-700 py-2 flex flex-wrap items-center gap-2 text-sm"><span class="text-gray-500 max-w-xs truncate" title="' + E(r.label) + '">' + E(String(r.label).slice(0, 70)) + '</span>' +
        '<i class="fas fa-arrow-right text-gray-300"></i>' + clientLink(r.match.client) + sure + many +
        (r.usd != null ? '<span class="ml-auto font-black">' + X.usd(r.usd) + '</span>' : '') + (actions ? '<div class="w-full flex flex-wrap gap-2">' + actions + '</div>' : '') + '</div>';
    }).join('');
  }

  function render(c) {
    if (!isAdminAuth()) { c.innerHTML = X.card('Emails Meta', 'fa-envelope-open-text', '<p class="text-gray-500">Réservé au compte administrateur.</p>'); return; }
    listen();
    var evs = MM.events.slice().sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0); });
    var alerts = evs.filter(function (e) { return (e.type === 'restricted' || e.type === 'payment_failed') && !e.handled; });
    var list = evs.filter(function (e) { return ui.filter === 'all' ? true : ui.filter === 'receipt' ? e.type === 'receipt' : !e.handled; });
    var ym = X.month(), sp = spendByClient(evs, appState, ym);
    var spendRows = Object.keys(sp.byClient).map(function (id) { var cl = (appState.clients || []).find(function (x) { return x.id === id; }); return [cl ? cl.name : id, sp.byClient[id]]; })
      .sort(function (a, b) { return b[1] - a[1]; }).map(function (r) { return '<tr><td class="p-2">' + E(r[0]) + '</td><td class="p-2 text-right font-bold">' + X.usd(r[1]) + '</td></tr>'; }).join('');
    var total = Object.keys(sp.byClient).reduce(function (a, k) { return a + sp.byClient[k]; }, 0) + sp.unmatched;

    var html = '<div class="mb-4"><h2 class="text-2xl font-bold text-gray-800 dark:text-white"><i class="fas fa-envelope-open-text text-indigo-600 mr-2"></i>Emails Meta</h2>' +
      '<p class="text-xs text-gray-500 mt-1">Lus automatiquement dans Gmail toutes les 15 min. Une pub approuvée fait passer la tâche « En cours » quand le client est sûr et n’a qu’une tâche en attente. Rien ne touche à l’argent.</p></div>';
    if (MM.error) html += '<div class="p-3 mb-4 rounded-xl bg-amber-50 text-amber-800 text-sm"><i class="fas fa-exclamation-triangle mr-1"></i>Lecture impossible : ' + E(MM.error) + ' (règles Firestore publiées ?)</div>';
    alerts.forEach(function (a) {
      html += '<div class="p-4 mb-3 rounded-2xl bg-red-600 text-white flex flex-wrap items-center gap-3"><i class="fas fa-ban text-2xl"></i><div class="flex-1"><b>' + E((TYPES[a.type] || [a.type])[0]) + '</b> · ' + X.fmtTs(a.createdAt) +
        '<div class="text-sm opacity-90">' + E(a.summary || a.subject || '') + '</div></div>' + X.btn('Vu', "mmDone('" + J(a.id) + "')", 'bg-white text-red-700', 'fa-check') + '</div>';
    });
    html += X.card('Dépense Meta réelle — ' + X.monthLabel(ym), 'fa-dollar-sign',
      '<div class="grid grid-cols-2 md:grid-cols-3 gap-3 mb-3">' + X.kpi('Total des reçus', X.usd(total), 'text-indigo-600') + X.kpi('Non rattaché', X.usd(sp.unmatched), sp.unmatched ? 'text-amber-600' : '') + '</div>' +
      (spendRows ? '<table class="w-full text-sm">' + spendRows + '</table>' : '<p class="text-gray-400 text-sm">Aucun reçu ce mois-ci.</p>') +
      '<p class="text-[11px] text-gray-400 mt-2">Astuce : mettez le nom ou le code du client dans le nom de la campagne Meta pour que tout soit rattaché.</p>');
    html += X.pills([['todo', 'À traiter', 'fa-inbox'], ['receipt', 'Reçus', 'fa-receipt'], ['all', 'Tout', 'fa-list']], ui.filter, 'mmFilter');
    html += list.length ? list.slice(0, 80).map(function (ev) {
      return '<div class="bg-white dark:bg-gray-800 rounded-2xl p-4 border dark:border-gray-700 mb-3"><div class="flex flex-wrap items-center gap-2">' + pill(ev.type) +
        '<span class="text-xs text-gray-500">' + X.fmtTs(ev.createdAt) + '</span>' + (ev.totalUsd ? '<span class="font-black">' + X.usd(ev.totalUsd) + '</span>' : '') +
        (ev.handled ? '<span class="text-[11px] text-green-600"><i class="fas fa-check mr-1"></i>Traité' + (ev.handledBy ? ' par ' + E(ev.handledBy) : '') + '</span>' : '<span class="ml-auto">' + X.btn('Marquer vu', "mmDone('" + J(ev.id) + "')", 'bg-gray-100 text-gray-700', 'fa-eye') + '</span>') +
        '</div><div class="text-sm text-gray-600 dark:text-gray-300 mt-1">' + E(ev.subject || '') + '</div>' + rowsHtml(ev) + '</div>';
    }).join('') : '<p class="text-center text-gray-400 py-8">Rien à traiter.</p>';
    c.innerHTML = html;
  }

  function badge() {
    var b = document.getElementById('tabBtn-metamail'); if (!b) return;
    var n = MM.events.filter(function (e) { return !e.handled && e.type !== 'receipt'; }).length;
    var s = b.querySelector('.mm-badge');
    if (!n) { if (s) s.remove(); return; }
    if (!s) { s = document.createElement('span'); s.className = 'mm-badge ml-auto px-2 rounded-full bg-red-600 text-white text-[10px] font-black'; b.appendChild(s); }
    s.textContent = n;
  }

  X.registerTab('metamail', { nav: { group: 'ventes', groupLabel: 'Ventes', groupIcon: 'fa-bullhorn', label: 'Emails Meta', icon: 'fa-envelope-open-text' }, render: render });

  function boot() { if (X.installTabs) X.installTabs(); listen(); badge(); }
  document.addEventListener('ext:rendered', function () { listen(); badge(); });
  if (window.auth && typeof auth.onAuthStateChanged === 'function') { try { auth.onAuthStateChanged(function () { setTimeout(boot, 0); }); } catch (e) {} }
  window.addEventListener('load', function () { setTimeout(boot, 700); });
})();
