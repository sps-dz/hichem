// =====================================================================
//  STUDIO-CRM-LINK.JS — les clients du SITE STUDIO entrent dans le CRM
//
//  Décision du 12/12/2026 :
//   1. Dès que l'acompte est confirmé dans Studio équipe, la personne qui a réservé entre dans la
//      liste clients du CRM avec le badge « Studio » (fiche existante retrouvée par son téléphone,
//      sinon nouvelle fiche).
//   2. Le reste à payer (total − acompte) devient une DETTE du client. Il s'encaisse dans le CRM
//      (bouton « Encaisser le reste ») : paiement ordinaire, l'argent entre dans la caisse choisie
//      et la dette baisse.
//   3. Tant que le reste n'est pas payé, le client est dans « Dettes & risque » et dans les relances,
//      avec un message qui parle de sa réservation au studio.
//
//  L'acompte, lui, reste compté dans Studio équipe (projet « sponsorhichem ») : il n'entre pas
//  dans les caisses du CRM, comme avant.
//
//  DETTE (même méthode que open-sponsor.js, zéro double écriture) :
//   • Un document par demande dans la collection CRM « studioSiteLinks » (id sso_<id de la demande>),
//     créé DANS UNE TRANSACTION avec la fiche client : si deux appareils voient la confirmation en même
//     temps, un seul crée le lien, la dette n'est jamais ajoutée deux fois et la fiche jamais en double.
//   • Mode classique : la dette du client est écrite dans la même transaction (champ debtApplied).
//   • Mode « Nouveau départ » : la dette est recalculée par finance-core (clientDeltas → addDebtDeltas).
//   • Prix corrigé ou demande annulée dans Studio équipe : seule la DIFFÉRENCE est appliquée.
// =====================================================================
(function () {
  'use strict';
  if (!window.Ext) return;
  var X = Ext, E = X.esc, J = X.js;

  var COL = 'studioSiteLinks';
  var L = window.StudioCrm = { ready: false, _test: {} };
  var ACCOUNTS = { liquide: ['Espèces', 'Cash'], baridimob: ['BaridiMob / CCP', 'BaridiMob'], usdt: ['USDT', 'USDT'] };

  // ------------------------------------------------------------------ utilitaires
  function num(v) { var n = Number(v); return isFinite(n) ? n : 0; }
  function r0(n) { return Math.round(num(n)); }
  function ro() { return typeof window.isReadOnlySession === 'function' && window.isReadOnlySession(); }
  function uidOwner() { try { return (window.auth && auth.currentUser && auth.currentUser.uid) || (appState && appState.adminUid) || null; } catch (e) { return null; } }
  function fdb() { try { return (typeof getDb === 'function' ? getDb() : null) || (window.firebase && firebase.firestore ? firebase.firestore() : null); } catch (e) { return null; } }
  function ledger() { return !!(window.FinanceCore && FinanceCore.active && FinanceCore.active()); }
  function today() { return L._test.today || X.today(); }
  function clean(o) { return JSON.parse(JSON.stringify(o)); }
  function links() { return Array.isArray(appState.studioSiteLinks) ? appState.studioSiteLinks : (appState.studioSiteLinks = []); }
  function upsert(list, doc) { var i = list.findIndex(function (x) { return x && x.id === doc.id; }); if (i > -1) list[i] = doc; else list.push(doc); }
  function client(id) { return X.find(appState.clients, id); }
  function docId(orderId) { return /^[A-Za-z0-9_-]{1,120}$/.test(String(orderId || '')) ? 'sso_' + orderId : ''; }
  function linkOf(orderId) { var id = docId(orderId); return id ? X.find(links(), id) : null; }
  function code(id) { return String(id || '').slice(0, 6).toUpperCase(); }
  function ms(ts) { return ts && typeof ts.toMillis === 'function' ? ts.toMillis() : (ts && ts.seconds ? ts.seconds * 1000 : num(ts)); }

  // Téléphone → 9 derniers chiffres d'un mobile algérien (0555…, +213555…, 213555…) ; '' si inexploitable.
  function phoneKey(p) {
    var d = String(p || '').replace(/\D+/g, '');
    if (d.indexOf('00') === 0) d = d.slice(2);
    if (d.indexOf('213') === 0 && d.length === 12) d = d.slice(3);
    if (d.charAt(0) === '0' && d.length === 10) d = d.slice(1);
    return d.length === 9 ? d : '';
  }
  function findClientByPhone(phone) {
    var k = phoneKey(phone); if (!k) return null;
    return (appState.clients || []).find(function (c) { return c && (phoneKey(c.phone) === k || phoneKey(c.contact) === k || phoneKey(c.whatsapp) === k); }) || null;
  }

  // Ce que la demande doit peser dans la dette : total − acompte (0 si annulée). null = pas (encore) concernée.
  function chargeOf(o) {
    if (!o || !o.deposit || !(num(o.deposit.amount) > 0)) return null;           // pas d'acompte confirmé : rien dans le CRM
    if (o.status === 'cancelled') return 0;
    if (o.status !== 'confirmed' && o.status !== 'done') return null;
    var t = o.pricing && o.pricing.total;
    if (t === null || t === undefined || !isFinite(Number(t))) return null;      // prix sur devis pas encore fixé
    return Math.max(0, r0(num(t) - num(o.deposit.amount)));
  }
  var SERVICE = { studio: 'Location studio', product: 'Shooting produit', video: 'Vidéo', editing: 'Montage', ad: 'Production publicitaire' };
  function services(o) {
    var lines = (o.pricing && Array.isArray(o.pricing.lines)) ? o.pricing.lines : [];
    return lines.map(function (l) { return l.booking ? 'Studio ' + l.booking.date + ' ' + l.booking.start : (SERVICE[l.service] || l.label || 'Service'); }).slice(0, 4).join(', ') || 'Réservation studio';
  }

  // Même règle que adjustClientUnpaid / open-sponsor.js (date de début de la dette).
  function debtPatch(cur, delta) {
    var before = num(cur && cur.unpaid), after = Math.round((before + num(delta)) * 100) / 100, p = { unpaid: after, updatedAt: Date.now() };
    if (before <= 0 && after > 0) p.debtStartDate = today();
    else if (after <= 0) p.debtStartDate = null;
    return p;
  }
  // Après la transaction : copie locale ET copie « dernier état cloud » identiques → pas de réécriture inutile.
  function applyLocalClient(cid, full, patch) {
    if (!appState.clients) appState.clients = [];
    var c = client(cid);
    if (full) { if (c) Object.assign(c, full); else appState.clients.push(c = Object.assign({}, full)); }
    else if (c && patch) Object.assign(c, patch);
    var lc = window.lastCloudState;
    if (lc && Array.isArray(lc.clients)) {
      var o = lc.clients.find(function (x) { return x && x.id === cid; });
      if (o) Object.assign(o, full || patch || {}); else if (full) lc.clients.push(clean(full));
    }
  }

  // ------------------------------------------------------------------ paiements du reste (dans le CRM)
  function paidOf(orderId) {
    return (appState.payments || []).reduce(function (s, p) { return s + (p && p.studioOrderId === orderId ? num(p.amount) : 0); }, 0);
  }
  function restOf(lk) { return lk ? Math.max(0, r0(num(lk.charge) - paidOf(lk.orderId))) : 0; }
  // Demandes du site encore à solder pour un client.
  function openRests(cid) {
    return links().filter(function (l) { return l && l.clientId === cid && l.status !== 'cancelled' && restOf(l) > 0; })
      .map(function (l) { return { link: l, rest: restOf(l) }; });
  }
  L.phoneKey = phoneKey; L.chargeOf = chargeOf; L.linkOf = linkOf; L.restOf = restOf; L.openRests = openRests; L.paidOf = paidOf;

  // ------------------------------------------------------------------ dette : branchement sur finance-core (mode « Nouveau départ »)
  L.addDebtDeltas = function (d, inLedger) {
    links().forEach(function (l) {
      if (!l || !l.clientId || !(num(l.charge) > 0)) return;
      if (typeof inLedger === 'function' && !inLedger(l)) return;
      d[l.clientId] = (d[l.clientId] || 0) + num(l.charge);
    });
  };

  // ------------------------------------------------------------------ création du lien (transaction)
  function newClientDoc(o, cid, uid, base) {
    var now = Date.now(), name = String((o.customer && o.customer.name) || '').trim() || 'Client du studio', phone = String((o.customer && o.customer.phone) || '');
    return Object.assign({
      id: cid, uid: uid, name: name, phone: phone, contact: phone, instagram: '', notes: 'Client venu du site du studio',
      totalSpent: 0, unpaid: 0, transactionsCount: 0, social: { instagram: [], facebook: [] }, createdAt: now
    }, clean(base || {}), { id: cid, uid: uid, studio: true, studioSince: (base && base.studioSince) || today(), updatedAt: now });
  }
  async function createLink(o, charge) {
    var db = fdb(), uid = uidOwner(), id = docId(o.id);
    if (!db || !uid || !id) return null;
    var lg = ledger(), found = findClientByPhone(o.customer && o.customer.phone), k = phoneKey(o.customer && o.customer.phone);
    var cid = found ? found.id : 'client_stu_' + (k || o.id);
    var depAt = ms(o.deposit && o.deposit.at), date = depAt ? X.ymdOf(new Date(depAt)) : today(), now = Date.now();
    var link = {
      id: id, uid: uid, orderId: o.id, ref: o.ref || '', code: code(o.id), clientId: cid,
      clientName: (o.customer && o.customer.name) || '', phone: (o.customer && o.customer.phone) || '',
      services: services(o), total: r0(o.pricing && o.pricing.total), deposit: r0(o.deposit.amount),
      charge: charge, debtApplied: lg ? 0 : charge, status: o.status === 'cancelled' ? 'cancelled' : 'open',
      date: date, createdAt: now, updatedAt: now, by: X.actor()
    };
    var lref = db.collection(COL).doc(id), cref = db.collection('clients').doc(cid);
    var res = await db.runTransaction(async function (tx) {
      var ls = await tx.get(lref); if (ls.exists) return { link: ls.data(), existed: true };
      var cs = await tx.get(cref), out = { link: link };
      if (cs.exists) {
        var cur = cs.data(), patch = { studio: true, updatedAt: now };
        if (!cur.studioSince) patch.studioSince = today();
        if (!lg && charge) Object.assign(patch, debtPatch(cur, charge));
        tx.update(cref, patch); out.patch = patch;
      } else {
        var full = newClientDoc(o, cid, uid, found);
        if (!lg && charge) Object.assign(full, debtPatch(full, charge));
        tx.set(cref, clean(full)); out.full = full;
      }
      tx.set(lref, clean(link));
      return out;
    });
    upsert(links(), res.link);
    if (!res.existed) {
      applyLocalClient(cid, res.full, res.patch);
      X.log('Client du site studio ajouté au CRM', link.clientName + ' — ' + (link.ref || link.code) + (charge ? ' — reste ' + X.fmt(charge) : ''));
    }
    return res;
  }

  // ------------------------------------------------------------------ prix corrigé / annulation : seule la différence
  async function updateLink(lk, o, charge) {
    var db = fdb(); if (!db) return null;
    var lg = ledger(), lref = db.collection(COL).doc(lk.id), status = o.status === 'cancelled' ? 'cancelled' : 'open';
    var res = await db.runTransaction(async function (tx) {
      var ls = await tx.get(lref); if (!ls.exists) return null;
      var cur = ls.data(), diff = charge - num(cur.charge);
      if (!diff && cur.status === status) return { link: cur };
      var upd = { charge: charge, status: status, total: r0(o.pricing && o.pricing.total), deposit: r0(o.deposit && o.deposit.amount), updatedAt: Date.now() };
      var out = {};
      if (!lg && diff) {
        var cref = db.collection('clients').doc(cur.clientId), cs = await tx.get(cref);
        if (cs.exists) { out.patch = debtPatch(cs.data(), diff); tx.update(cref, out.patch); upd.debtApplied = num(cur.debtApplied) + diff; }
      }
      tx.update(lref, upd);
      out.link = Object.assign({}, cur, upd); out.diff = diff;
      return out;
    });
    if (!res) return null;
    upsert(links(), res.link);
    if (res.patch) applyLocalClient(res.link.clientId, null, res.patch);
    if (res.diff) X.log(status === 'cancelled' ? 'Réservation du site annulée : dette retirée' : 'Réservation du site : prix corrigé', (res.link.clientName || '') + ' — ' + (res.link.ref || res.link.code) + ' (' + (res.diff > 0 ? '+' : '') + X.fmt(res.diff) + ')');
    return res;
  }

  // ------------------------------------------------------------------ rapprochement demandes du site ↔ CRM
  var running = null, again = false, retry = null;
  function canRun() {
    return L.ready && !ro() && !!uidOwner() && !!fdb() && !!(window.lastCloudState && Array.isArray(lastCloudState.clients));
  }
  L.reconcile = function (orders) {
    if (orders) L._orders = orders;
    if (running) { again = true; return running; }
    if (!canRun()) { clearTimeout(retry); retry = setTimeout(function () { if (L._orders) L.reconcile(); }, 4000); return Promise.resolve(0); }
    running = (async function () {
      var n = 0;
      for (var i = 0; i < (L._orders || []).length; i++) {
        var o = L._orders[i], charge = chargeOf(o); if (charge === null || !docId(o.id)) continue;
        var lk = linkOf(o.id);
        try {
          if (!lk) { if (o.status !== 'cancelled' && await createLink(o, charge)) n++; }
          else if (num(lk.charge) !== charge || (lk.status === 'cancelled') !== (o.status === 'cancelled')) { if (await updateLink(lk, o, charge)) n++; }
        } catch (e) { console.warn('[Studio → CRM]', o.id, e); L.error = (e && e.message) || String(e); }
      }
      if (n) { if (typeof recalculateFinanceBalances === 'function') try { recalculateFinanceBalances(); } catch (e) {} X.save(); refresh(); }
      return n;
    })().finally(function () { running = null; if (again) { again = false; L.reconcile(); } });
    return running;
  };

  // ------------------------------------------------------------------ lecture des liens (collection dédiée)
  var listening = false;
  function listen() {
    var db = fdb(), uid = uidOwner();
    if (!db || !uid || listening) return;
    listening = true;
    var unsub = db.collection(COL).where('uid', '==', uid).onSnapshot(function (snap) {
      var data = snap.docs.map(function (x) { return x.data(); });
      if (typeof filterSafeDocs === 'function') data = filterSafeDocs(data, COL);
      appState.studioSiteLinks = data; L.ready = true;
      if (L._orders) L.reconcile();
      refresh();
    }, function (err) { console.warn('[Studio → CRM] lecture refusée', err && err.code); L.error = 'Lecture des liens studio refusée (' + ((err && err.code) || 'erreur') + ') : publiez les règles Firestore du CRM.'; refresh(); });
    if (Array.isArray(window.cloudListeners)) window.cloudListeners.push(function () { unsub(); listening = false; L.ready = false; });
  }
  L.listen = listen;
  setInterval(function () { if (!listening && uidOwner()) listen(); }, 3000);

  var _rt = null;
  function refresh() { clearTimeout(_rt); _rt = setTimeout(function () { var a = document.activeElement; if (!(a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName))) X.rerender(); }, 300); }

  // ------------------------------------------------------------------ encaisser le reste (paiement CRM ordinaire)
  L.pay = function (orderId, amount, account) {
    if (ro()) throw new Error('Session en lecture seule');
    var lk = linkOf(orderId); if (!lk) throw new Error('Réservation non reliée au CRM');
    var c = client(lk.clientId); if (!c) throw new Error('Fiche client introuvable');
    var a = r0(amount); if (!(a > 0)) throw new Error('Montant invalide');
    var acc = ACCOUNTS[account] ? account : 'liquide';
    var p = { id: X.uid('pay'), date: today(), clientId: c.id, clientName: c.name, amount: a, method: ACCOUNTS[acc][1], account: acc,
      note: 'Studio — reste ' + (lk.ref || 'n° ' + lk.code), studioOrderId: lk.orderId, createdAt: Date.now() };
    if (!appState.payments) appState.payments = [];
    appState.payments.push(p);
    if (typeof adjustClientUnpaid === 'function') adjustClientUnpaid(c, -a); else c.unpaid = num(c.unpaid) - a;
    c.updatedAt = Date.now();
    X.log('Paiement reçu (reste studio)', c.name + ' — ' + X.fmt(a) + ' (' + ACCOUNTS[acc][0] + ') — ' + (lk.ref || lk.code));
    if (typeof recalculateFinanceBalances === 'function') try { recalculateFinanceBalances(); } catch (e) {}
    X.save();
    return p;
  };

  window.stcPayForm = function (orderId) {
    var lk = linkOf(orderId); if (!lk) return X.toast('Cette réservation n\'est pas encore reliée au CRM', 'warning');
    if (ro()) return X.toast('Session en lecture seule', 'error');
    var rest = restOf(lk), old = document.getElementById('stcPayModal'); if (old) old.remove();
    var el = document.createElement('div'); el.id = 'stcPayModal'; el.className = 'fixed inset-0 bg-black bg-opacity-60 flex items-center justify-center p-3'; el.style.zIndex = '60';
    var i = X.input + ' w-full', l = 'block text-xs font-bold text-gray-500 mb-1';
    el.innerHTML = '<div class="bg-white dark:bg-gray-800 rounded-3xl shadow-2xl w-full max-w-md p-6 border dark:border-gray-700">' +
      '<h3 class="text-lg font-bold text-gray-800 dark:text-white mb-1"><i class="fas fa-coins mr-2 text-green-600"></i>Encaisser le reste</h3>' +
      '<p class="text-xs text-gray-500 mb-4"><b>' + E(lk.clientName) + '</b> · ' + E(lk.ref || 'n° ' + lk.code) + ' · ' + E(lk.services || '') + '<br>Total ' + X.fmt(lk.total) + ' · acompte ' + X.fmt(lk.deposit) + ' · déjà encaissé ici ' + X.fmt(paidOf(lk.orderId)) + ' · <b class="text-red-600">reste ' + X.fmt(rest) + '</b></p>' +
      '<div class="grid grid-cols-2 gap-3"><div><label class="' + l + '">Montant reçu (DA)</label><input id="stc-amt" type="number" min="1" step="100" value="' + E(rest || '') + '" class="' + i + '"></div>' +
      '<div><label class="' + l + '">Caisse</label><select id="stc-acc" class="' + i + '">' + Object.keys(ACCOUNTS).map(function (k) { return '<option value="' + k + '">' + ACCOUNTS[k][0] + '</option>'; }).join('') + '</select></div></div>' +
      '<p class="text-[11px] text-gray-400 mt-3">Enregistré comme un paiement du client : l\'argent entre dans la caisse choisie et sa dette baisse.</p>' +
      '<div class="flex gap-3 mt-5"><button type="button" onclick="document.getElementById(\'stcPayModal\').remove()" class="flex-1 px-4 py-3 rounded-xl font-bold text-gray-700 dark:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-700">Annuler</button>' +
      '<button type="button" onclick="stcPaySave(\'' + J(orderId) + '\')" class="flex-1 px-4 py-3 rounded-xl font-bold bg-green-600 text-white">Encaisser</button></div></div>';
    el.addEventListener('click', function (e) { if (e.target === el) el.remove(); }); document.body.appendChild(el);
  };
  window.stcPaySave = function (orderId) {
    var lk = linkOf(orderId), amt = Number((document.getElementById('stc-amt') || {}).value), acc = (document.getElementById('stc-acc') || {}).value;
    if (lk && amt > restOf(lk) && !confirm('Le montant (' + X.fmt(amt) + ') dépasse le reste (' + X.fmt(restOf(lk)) + '). Le surplus sera une avance du client. Continuer ?')) return;
    try { L.pay(orderId, amt, acc); } catch (e) { return X.toast(e.message || String(e), 'error'); }
    var el = document.getElementById('stcPayModal'); if (el) el.remove();
    X.toast('Paiement enregistré', 'success'); X.rerender();
  };
  // Depuis « Dettes » : le client a une seule réservation à solder → formulaire direct ; plusieurs → la plus ancienne.
  window.stcPayClient = function (cid) {
    var r = openRests(cid).sort(function (a, b) { return String(a.link.date).localeCompare(String(b.link.date)); });
    if (!r.length) return X.toast('Aucune réservation studio à solder pour ce client', 'info');
    window.stcPayForm(r[0].link.orderId);
  };

  // ------------------------------------------------------------------ morceaux d'interface réutilisés par les autres modules
  L.badge = function (c) { return c && c.studio ? '<span class="ml-1 px-2 py-0.5 rounded-full text-[10px] font-black bg-sky-100 text-sky-700 align-middle" title="Client venu du site du studio"><i class="fas fa-camera mr-1"></i>Studio</span>' : ''; };
  // Sur la carte d'une demande du site (Rendez-vous studio) : reste + bouton.
  L.orderBox = function (orderId) {
    var lk = linkOf(orderId); if (!lk || lk.status === 'cancelled') return '';
    var rest = restOf(lk);
    if (!(rest > 0)) return '<span class="px-2 py-1 rounded-lg bg-green-100 text-green-700 text-[11px] font-bold"><i class="fas fa-circle-check mr-1"></i>Soldé</span>';
    return '<span class="text-xs font-bold text-red-600">Reste à payer ' + X.fmt(rest) + '</span>' + (ro() ? '' :
      '<button type="button" onclick="stcPayForm(\'' + J(orderId) + '\')" class="px-2 py-1 rounded-lg bg-green-600 text-white text-[11px] font-bold"><i class="fas fa-coins mr-1"></i>Encaisser le reste</button>');
  };
  // Message de relance : pour un client du studio, on parle de sa réservation (pas de « campagnes »).
  L.relanceText = function (c, text) {
    var r = c ? openRests(c.id) : [];
    if (!r.length) return text;
    var refs = r.map(function (x) { return x.link.ref || ('n° ' + x.link.code); }).join(', ');
    var onlyStudio = !(appState.transactions || []).some(function (t) { return t && t.clientId === c.id && !t.paid && t.status !== 'problem'; });
    if (!onlyStudio) return text;
    return String(text || '')
      .replace(/pour vos dernières campagnes/g, 'pour votre réservation au studio (' + refs + ')')
      .replace(/vos prochaines campagnes/g, 'vos prochaines réservations au studio')
      .replace(/concernant vos dernières transactions/g, 'concernant votre réservation au studio (' + refs + ')');
  };

  // ------------------------------------------------------------------ fusion de doublons (appelé par crm.js) : les liens suivent la fiche gardée
  // La dette a déjà été cumulée sur la fiche gardée par la fusion : seul le rattachement des liens change.
  L.moveClient = function (fromId, toId) {
    if (!fromId || !toId || fromId === toId) return 0;
    var db = fdb(), n = 0;
    links().forEach(function (l) {
      if (!l || l.clientId !== fromId) return;
      l.clientId = toId; l.updatedAt = Date.now(); n++;
      if (db) db.collection(COL).doc(l.id).update({ clientId: toId, updatedAt: l.updatedAt }).catch(function (e) { console.warn('[Studio → CRM] fusion', e); });
    });
    return n;
  };

  // tests
  L._test.createLink = createLink; L._test.updateLink = updateLink; L._test.debtPatch = debtPatch;
})();
