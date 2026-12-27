// =====================================================================
//  SPONSOR OUVERT — suivi des sponsors sans date de fin (budget quotidien en USD)
//
//  AJOUT NON DESTRUCTIF :
//   • Les sponsors à date fixe, les transactions, les caisses, les primes et les points ne sont pas modifiés.
//     Pendant qu'un sponsor ouvert tourne, ses lignes quotidiennes vivent dans DEUX NOUVELLES collections
//     Firestore (openSponsors, openSponsorDays) : elles n'apparaissent ni dans les ventes, ni dans les caisses,
//     ni dans les primes. Seule la DETTE du client est concernée.
//   • À la clôture (7 jours après l'arrêt), les lignes sont remplacées par UNE vente récapitulative ordinaire
//     (non payée) : à partir de là, le sponsor compte comme n'importe quel autre sponsor (CA, USD, primes),
//     et la dette du client reste identique au dinar près (vérifié avant de supprimer quoi que ce soit).
//
//  DETTE CLIENT (zéro double écriture) :
//   • Mode « Nouveau départ » actif : la dette est RECALCULÉE par finance-core (clientDeltas). Ce module y ajoute
//     les lignes quotidiennes (addDebtDeltas) : aucune écriture directe sur client.unpaid.
//   • Mode classique : chaque ligne créée ajoute son montant DZD à client.unpaid ; une confirmation ajoute la DIFFÉRENCE.
//     La ligne ET la dette du client sont écrites dans UNE MÊME transaction Firestore : une seule session « gagne »,
//     donc la dette n'est jamais ajoutée deux fois ni perdue, même avec plusieurs membres connectés.
//
//  TAUX : modifiable tant que le sponsor n'est pas clôturé (globalité, ou jours à venir seulement) ; historique dans
//  openSponsors.rates. Le montant de la vente de clôture reste la somme des lignes.
//
//  IDEMPOTENCE : identifiant de ligne déterministe osd_<sponsorId>_<AAAAMMJJ> + création en transaction.
//  Fuseau : Africa/Algiers (getAlgeriaNow). Montants DZD arrondis au dinar (comme les prix de vente).
// =====================================================================
(function () {
  'use strict';
  if (!window.Ext || !window.ExtStore) return;
  var X = Ext, E = X.esc, J = X.js;

  var COL_S = 'openSponsors', COL_D = 'openSponsorDays';
  var GRACE_DAYS = 7, MAX_DAYS = 730;
  var PLATFORMS = { meta: 'Meta', tiktok: 'TikTok' };
  var OS = window.OpenSponsor = { ready: false, _test: {} };
  (function () { if (document.getElementById('osDarkCss')) return; var st = document.createElement('style'); st.id = 'osDarkCss'; st.textContent = '.dark tr.os-row-pending{background:rgba(245,158,11,.14)!important}.dark tr.os-row-ok{background:rgba(34,197,94,.12)!important}.dark tr.os-row-pending td,.dark tr.os-row-ok td{color:#e2e8f0}.dark .os-scope .bg-gray-50,.dark #osModeBox .bg-gray-50,.dark #osOpenFields .bg-gray-50{background:#0f172a!important;color:#f1f5f9}.dark .os-scope .bg-red-50{background:rgba(127,29,29,.25)!important}.dark .os-scope .bg-red-50 label{color:#fca5a5}.dark .os-scope input,.dark .os-scope select{background:#0f172a;color:#f1f5f9;color-scheme:dark}.dark #osOpenFields .bg-indigo-50{background:rgba(67,56,202,.2)!important;color:#c7d2fe}.dark .os-scope .text-gray-600{color:#cbd5e1!important}'; document.head.appendChild(st); })();

  // ------------------------------------------------------------------ utilitaires
  function num(v) { var n = Number(v); return isFinite(n) ? n : 0; }
  function r2(n) { return Math.round(num(n) * 100) / 100; }
  function dzdOf(usd, rate) { return Math.round(Math.round(num(usd) * 100) * Math.round(num(rate) * 100) / 10000); }                 // arrondi au dinar
  function today() { return OS._test.today || X.today(); }                               // date simulable pour les tests
  function yesterday() { return X.addDays(today(), -1); }
  function compact(ymd) { return String(ymd).replace(/-/g, ''); }
  function dayId(sid, ymd) { return 'osd_' + sid + '_' + compact(ymd); }
  function ro() { return typeof window.isReadOnlySession === 'function' && window.isReadOnlySession(); }
  function uidOwner() { try { return (window.auth && auth.currentUser && auth.currentUser.uid) || (appState && appState.adminUid) || null; } catch (e) { return null; } }
  function isAdminAuth() { try { return !!(window.auth && auth.currentUser) && (!appState.session || appState.session.type !== 'employee'); } catch (e) { return false; } }
  function fdb() { try { return (typeof getDb === 'function' ? getDb() : null) || (window.firebase && firebase.firestore ? firebase.firestore() : null); } catch (e) { return null; } }
  function ledger() { return !!(window.FinanceCore && FinanceCore.active && FinanceCore.active()); }
  function client(id) { return X.find(appState.clients, id); }
  function sponsors() { return Array.isArray(appState.openSponsors) ? appState.openSponsors : (appState.openSponsors = []); }
  function allDays() { return Array.isArray(appState.openSponsorDays) ? appState.openSponsorDays : (appState.openSponsorDays = []); }
  function sponsor(id) { return X.find(sponsors(), id); }
  function daysOf(sid) { return allDays().filter(function (d) { return d && d.sponsorId === sid; }).sort(function (a, b) { return String(a.date).localeCompare(String(b.date)); }); }
  function clean(o) { return JSON.parse(JSON.stringify(o)); }
  function upsertLocal(list, doc) { var i = list.findIndex(function (x) { return x && x.id === doc.id; }); if (i > -1) list[i] = doc; else list.push(doc); }
  function removeLocal(list, id) { var i = list.findIndex(function (x) { return x && x.id === id; }); if (i > -1) list.splice(i, 1); }
  function monthLocked(ymd) { try { var c = ExtStore.map('closures')[String(ymd).slice(0, 7)]; return !!(c && c.locked); } catch (e) { return false; } }

  // Budget en vigueur à une date : dernière entrée dont la date d'effet est <= date.
  function budgetAt(s, ymd) {
    var b = (s.budgets || []).slice().sort(function (a, c) { return String(a.from).localeCompare(String(c.from)) || num(a.at) - num(c.at); });
    var cur = b.length ? num(b[0].usd) : 0;
    b.forEach(function (x) { if (String(x.from) <= ymd) cur = num(x.usd); });
    return cur;
  }
  function currentBudget(s) { return budgetAt(s, X.addDays(today(), 1)) || budgetAt(s, today()); }
  // Taux en vigueur à une date. Entrées lues dans l'ordre de saisie : la dernière qui couvre la date l'emporte
  // (« globalité » = entrée datée du début du sponsor). Sans historique : le taux du sponsor.
  function rateAt(s, ymd) {
    var r = (s.rates || []).slice().sort(function (a, c) { return num(a.at) - num(c.at); });
    var cur = r.length ? num(r[0].rate) : num(s.rate);
    r.forEach(function (x) { if (String(x.from) <= ymd) cur = num(x.rate); });
    return cur;
  }
  // Dernier jour à facturer : la veille (jamais aujourd'hui), et pas au-delà de la date de fin d'un sponsor arrêté.
  function lastBillable(s) { var y = yesterday(); return s.endDate && s.endDate < y ? s.endDate : y; }
  function pending(s) { return daysOf(s.id).filter(function (d) { return d.status !== 'confirme'; }); }
  function totals(s) {
    var t = { usd: 0, dzd: 0, n: 0, open: 0 };
    if (s.summary) return { usd: num(s.summary.totalUsd), dzd: num(s.summary.totalDzd), n: num(s.summary.days), open: 0 };
    daysOf(s.id).forEach(function (d) { t.usd += num(d.usd); t.dzd += num(d.dzd); t.n++; if (d.status !== 'confirme') t.open++; });
    t.usd = r2(t.usd); return t;
  }
  // Plafond de dette (décision du 10/12/2026) : alerte quand la dette du client atteint 7 jours de budget.
  var CAP_DAYS = 7;
  function capInfo(s) {
    if (!s || s.status !== 'active') return null;
    var limit = dzdOf(r2(currentBudget(s) * CAP_DAYS), s.rate), debt = debtOf(s.clientId);
    return { limit: limit, debt: debt, over: limit > 0 && debt >= limit };
  }
  OS.capInfo = capInfo; OS.CAP_DAYS = CAP_DAYS;
  OS.overCap = function () { return sponsors().filter(function (s) { var c = capInfo(s); return c && c.over; }); };
  function needsUpdate() { return sponsors().filter(function (s) { return s.status === 'active' && pending(s).length > 0; }); }
  function hasLiveSponsors() { return sponsors().some(function (s) { return s.status !== 'closed'; }); }

  // ------------------------------------------------------------------ dette : branchement sur finance-core (mode « Nouveau départ »)
  // Appelé par FinanceCore.clientDeltas : chaque ligne quotidienne compte comme une vente non payée de son montant DZD.
  OS.addDebtDeltas = function (d, inLedger) {
    allDays().forEach(function (x) {
      if (!x || !x.clientId) return;
      if (typeof inLedger === 'function' && !inLedger(x)) return;
      if (X.find(appState.transactions, 'tx-os-' + x.sponsorId)) return;
      d[x.clientId] = (d[x.clientId] || 0) + num(x.dzd);
    });
  };
  // Dette « de référence » d'un client : recalculée (Nouveau départ) ou enregistrée (mode classique).
  function debtOf(cid) {
    if (ledger() && FinanceCore.expectedUnpaid) return r2(FinanceCore.expectedUnpaid(cid));
    var c = client(cid); return r2(c ? c.unpaid : 0);
  }
  // Mode classique : la dette est modifiée DANS la même transaction Firestore que la ligne (lecture de la fiche client
  // dans le cloud + écriture), donc jamais perdue ni doublée même si deux membres travaillent en même temps.
  // Même règle que adjustClientUnpaid (date de début de dette).
  function debtPatch(cur, delta) {
    var before = num(cur && cur.unpaid), after = r2(before + num(delta)), p = { unpaid: after, updatedAt: Date.now() };
    if (before <= 0 && after > 0) p.debtStartDate = (typeof getLocalDateString === 'function') ? getLocalDateString() : today();
    else if (after <= 0) p.debtStartDate = null;
    return p;
  }
  async function txReadClient(tx, cid) { if (ledger()) return null; var ref = fdb().collection('clients').doc(cid), snap = await tx.get(ref); return { ref: ref, data: snap.exists ? snap.data() : null }; }
  function txWriteDebt(tx, rc, delta) { if (!rc || !rc.data || !delta) return null; var p = debtPatch(rc.data, delta); tx.update(rc.ref, p); return p; }
  // Après validation : la copie locale (et la copie « dernier état cloud ») reprennent les valeurs écrites, sans réécriture.
  function applyLocalDebt(cid, p) {
    if (!p) return;
    var c = client(cid); if (c) Object.assign(c, p);
    var lc = window.lastCloudState && lastCloudState.clients, o = lc && lc.find(function (x) { return x && x.id === cid; });
    if (o) Object.assign(o, p);
  }

  // ------------------------------------------------------------------ synchronisation cloud (collections dédiées)
  var listening = false, loaded = { s: false, d: false };
  function listen() {
    var db = fdb(), uid = uidOwner();
    if (!db || !uid || listening) return;
    listening = true;
    [[COL_S, 'openSponsors', 's'], [COL_D, 'openSponsorDays', 'd']].forEach(function (c) {
      var unsub = db.collection(c[0]).where('uid', '==', uid).onSnapshot(function (snap) {
        var data = snap.docs.map(function (x) { return x.data(); });
        if (typeof filterSafeDocs === 'function') data = filterSafeDocs(data, c[0]);
        appState[c[1]] = data; loaded[c[2]] = true;
        if (loaded.s && loaded.d) { OS.ready = true; scheduleRun(); }
        refreshUi();
        refreshHistory();
      }, function (err) { console.warn('[Sponsor ouvert] lecture refusée', c[0], err && err.code); OS.error = err && err.code; refreshUi(); });
      if (Array.isArray(window.cloudListeners)) window.cloudListeners.push(function () { unsub(); listening = false; loaded = { s: false, d: false }; OS.ready = false; });
    });
  }
  function refDay(id) { return fdb().collection(COL_D).doc(id); }
  function refSponsor(id) { return fdb().collection(COL_S).doc(id); }

  // ------------------------------------------------------------------ 1. création
  OS.create = async function (p) {
    if (ro()) throw new Error('Session en lecture seule');
    var c = client(p.clientId); if (!c) throw new Error('Client invalide');
    var own = !!(window.NosComptes && window.NosComptes.isOwn(c.id));
    var budget = num(p.budgetUsd), rate = own ? 0 : num(p.rate);   // nos comptes : rien à facturer
    if (!(budget > 0)) throw new Error('Budget quotidien invalide');
    if (!own && !(rate > 0)) throw new Error('Taux USD→DZD invalide');
    if (!X.isYmd(p.startDate) || X.addDays(p.startDate, 0) !== p.startDate) throw new Error('Date de début invalide');
    if (X.daysBetween(p.startDate, today()) > MAX_DAYS) throw new Error('Date de début trop ancienne');
    if (!PLATFORMS[p.platform]) throw new Error('Plateforme invalide');
    var uid = uidOwner(); if (!uid || !fdb()) throw new Error('Connexion au cloud indisponible');
    var now = Date.now(), who = X.actor();
    var s = {
      id: X.uid('os'), uid: uid, mode: 'open', clientId: c.id, clientName: c.name || '', platform: p.platform,
      rate: rate, buyRate: own ? window.NosComptes.buyRate() || null : (typeof getBuyRate === 'function') ? num(getBuyRate()) || null : null,
      startDate: p.startDate, endDate: null, status: 'active',
      budgets: [{ from: p.startDate, usd: budget, prev: null, by: who, at: now }],
      launchedById: p.launchedById || null, launchedByName: p.launchedByName || who,
      adAccountId: p.adAccountId || null, campaignName: String(p.campaignName || '').trim().slice(0, 120), pageId: p.pageId || null, createdBy: who, createdAt: now, updatedAt: now, summary: null
    };
    if (own) s.ownAccount = true;
    await refSponsor(s.id).set(clean(s));
    upsertLocal(sponsors(), s);
    X.log('Sponsor ouvert créé', (c.name || '') + ' — ' + PLATFORMS[s.platform] + ' ' + budget + ' $/jour (taux ' + rate + ')');
    await OS.run();
    return s;
  };

  // ------------------------------------------------------------------ 2. génération quotidienne (idempotente)
  // Crée une ligne par jour de startDate jusqu'à la veille (ou la date de fin). Chaque création est une transaction :
  // si la ligne existe déjà (autre membre, rechargement), rien n'est écrit et la dette n'est pas touchée.
  async function generate(s) {
    if (!s || s.status === 'closed' || s.status === 'closing' || !X.isYmd(s.startDate)) return 0;
    var last = lastBillable(s); if (!X.isYmd(last) || last < s.startDate) return 0;
    var have = {}; daysOf(s.id).forEach(function (d) { have[d.date] = true; });
    var created = 0, db = fdb(), legacyDelta = 0;
    for (var d = s.startDate, guard = 0; d <= last && guard <= MAX_DAYS; d = X.addDays(d, 1)) {
      if (have[d]) continue;
      guard++;
      var usd = budgetAt(s, d), dzd = dzdOf(usd, s.rate), lg = ledger(), now = Date.now();
      var row = { id: dayId(s.id, d), uid: s.uid, sponsorId: s.id, clientId: s.clientId, date: d, estUsd: usd, usd: usd, dzd: dzd, rate: num(s.rate),
        status: 'non_confirme', confirmePar: null, confirmeLe: null, debtApplied: lg ? 0 : dzd, createdAt: now, updatedAt: now };
      var ref = refDay(row.id);
      var made = await db.runTransaction(async function (tx) {
        var snap = await tx.get(ref);
        if (snap.exists) return null;
        var ss = await tx.get(refSponsor(s.id)), sc = ss.exists ? ss.data() : null;
        if (!sc || sc.status === 'closing' || sc.status === 'closed' || (sc.endDate && row.date > sc.endDate)) return null;
        row.rate = rateAt(sc, row.date); row.dzd = dzdOf(row.usd, row.rate); row.debtApplied = lg ? 0 : row.dzd;
        var rc = await txReadClient(tx, s.clientId);
        if (!lg && !(rc && rc.data)) throw new Error('Fiche client introuvable dans le cloud');
        tx.set(ref, clean(row));
        return { row: row, patch: txWriteDebt(tx, rc, row.debtApplied) };
      });
      if (made) { upsertLocal(allDays(), made.row); created++; legacyDelta += made.row.debtApplied; applyLocalDebt(s.clientId, made.patch); }
    }
    if (created) X.log('Sponsor ouvert : lignes générées', (s.clientName || '') + ' — ' + created + ' jour(s)');
    return { created: created, legacyDelta: legacyDelta };
  }

  // ------------------------------------------------------------------ 3. confirmation de la dépense réelle
  OS.confirmDay = async function (id, usdReal) {
    if (ro()) throw new Error('Session en lecture seule');
    var raw = String(usdReal == null ? '' : usdReal).trim().replace(',', '.'), usd = Number(raw);
    if (raw === '' || !isFinite(usd) || usd < 0) throw new Error('Montant USD invalide');
    var db = fdb(), ref = refDay(id), who = X.actor(), lg = ledger(), res = null;
    await db.runTransaction(async function (tx) {
      var snap = await tx.get(ref); if (!snap.exists) throw new Error('Ligne introuvable');
      var d = snap.data(), ss = await tx.get(refSponsor(d.sponsorId)), s = ss.exists ? ss.data() : null;
      if (!s || s.status === 'closed' || s.status === 'closing') throw new Error('Sponsor clôturé');
      var rc = await txReadClient(tx, d.clientId);
      var dzd = dzdOf(usd, d.rate), diff = dzd - num(d.dzd);
      var upd = { usd: usd, dzd: dzd, status: 'confirme', confirmePar: who, confirmeLe: Date.now(), updatedAt: Date.now(), debtApplied: lg ? num(d.debtApplied) : num(d.debtApplied) + diff };
      if (!lg && diff && !(rc && rc.data)) throw new Error('Fiche client introuvable dans le cloud');
      tx.update(ref, upd);
      res = { day: Object.assign({}, d, upd), patch: lg ? null : txWriteDebt(tx, rc, diff), realDiff: diff };
    });
    upsertLocal(allDays(), res.day);
    applyLocalDebt(res.day.clientId, res.patch);
    X.log('Sponsor ouvert : dépense confirmée', X.fmtDate(res.day.date) + ' — ' + usd + ' $ (écart ' + res.realDiff + ' DA)');
    X.save();
    return { day: res.day, diff: res.realDiff };
  };

  // ------------------------------------------------------------------ 4. modification du budget (effective le lendemain)
  OS.changeBudget = async function (sid, usdNew) {
    if (ro()) throw new Error('Session en lecture seule');
    var usd = num(usdNew); if (!(usd > 0)) throw new Error('Budget invalide');
    var ref = refSponsor(sid), who = X.actor(), from = X.addDays(today(), 1), out = null;
    await fdb().runTransaction(async function (tx) {
      var snap = await tx.get(ref); if (!snap.exists) throw new Error('Sponsor introuvable');
      var s = snap.data(); if (s.status !== 'active') throw new Error('Sponsor arrêté');
      if (X.isYmd(s.startDate) && s.startDate > from) from = s.startDate;
      var list = (s.budgets || []).filter(function (b) { return !(b.from === from && b.prev !== null); }), prev = budgetAt({ budgets: list }, from);
      list.push({ from: from, usd: usd, prev: prev, by: who, at: Date.now() });
      tx.update(ref, { budgets: list, updatedAt: Date.now() });
      out = Object.assign({}, s, { budgets: list });
    });
    upsertLocal(sponsors(), out);
    X.log('Sponsor ouvert : budget modifié', (out.clientName || '') + ' — ' + usd + ' $/jour à partir du ' + X.fmtDate(from));
    return out;
  };

  // ------------------------------------------------------------------ 5 bis. modification du taux USD→DZD
  // scope 'all'    : tous les jours (déjà consommés compris) sont recalculés au nouveau taux ;
  // scope 'future' : les jours déjà consommés ET le jour en cours gardent l'ancien taux (effet dès demain, comme le budget).
  // Les paiements reçus ne sont jamais touchés : seuls les montants facturés (donc la dette) changent.
  var RATE_MIN = 100, RATE_MAX = 1000, MAX_RATE_ROWS = 400;                            // une transaction Firestore : 500 écritures
  function checkRate(s, rate, scope) {
    if (ro()) throw new Error('Session en lecture seule');
    if (!s) throw new Error('Sponsor introuvable');
    if (s.status === 'closed' || s.status === 'closing') throw new Error('Sponsor clôturé : le taux ne change plus');
    if (scope !== 'all' && scope !== 'future') throw new Error('Choisissez « la globalité » ou « les jours à venir »');
    if (scope === 'future' && s.status !== 'active') throw new Error('Sponsor arrêté : il n\'a plus de jours à venir');
    if (!(rate >= RATE_MIN && rate <= RATE_MAX)) throw new Error('Taux USD→DZD invalide (entre ' + RATE_MIN + ' et ' + RATE_MAX + ')');
  }
  function parseRate(v) { return r2(Number(String(v == null ? '' : v).trim().replace(',', '.'))); }
  function rateFrom(s, scope) { var t = X.addDays(today(), 1); return scope === 'all' || s.startDate > t ? s.startDate : t; }
  // Calcul commun à l'aperçu et à la validation (les lignes passées en 'future' ne changent pas).
  function ratePlan(s, rows, rate, scope) {
    var p = { sid: s.id, scope: scope, rate: rate, oldRate: num(s.rate), from: rateFrom(s, scope), days: rows.length, dzdBefore: 0, dzdAfter: 0, debtDiff: 0, changes: [] };
    var lg = ledger();
    rows.forEach(function (d) {
      var dzd = scope === 'all' ? dzdOf(d.usd, rate) : num(d.dzd), diff = dzd - num(d.dzd);
      p.dzdBefore += num(d.dzd); p.dzdAfter += dzd;
      if (scope === 'all' && (diff || num(d.rate) !== rate)) p.changes.push({ row: d, dzd: dzd, diff: diff });
      if (!lg || !FinanceCore.inLedger || FinanceCore.inLedger(d)) p.debtDiff += diff;
    });
    var budget = s.status === 'active' ? currentBudget(s) : 0, next = X.addDays(today(), 1);
    p.dailyBefore = dzdOf(budget, rateAt(s, next)); p.dailyAfter = dzdOf(budget, rate);
    return p;
  }
  // Aperçu : crée d'abord les lignes manquantes (comme à l'ouverture du CRM), puis calcule sans rien écrire d'autre.
  OS.previewRate = async function (sid, rateNew, scope) {
    var rate = parseRate(rateNew);
    checkRate(sponsor(sid), rate, scope);
    await OS.run();
    var s = sponsor(sid); checkRate(s, rate, scope);
    if (rate === num(s.rate) && (scope === 'future' || daysOf(sid).every(function (d) { return num(d.rate) === rate; }))) throw new Error('Taux identique à l\'actuel');
    var p = ratePlan(s, daysOf(sid), rate, scope);
    p.debtBefore = debtOf(s.clientId); p.debtAfter = r2(p.debtBefore + p.debtDiff);
    p.paid = r2((appState.payments || []).reduce(function (a, x) { return a + (x && x.clientId === s.clientId ? num(x.amount) : 0); }, 0));
    return p;
  };
  // Validation : une seule transaction (lignes, sponsor, dette du client). `expected` = l'aperçu affiché : si les montants
  // ont bougé entre-temps (confirmation, nouveau jour, autre appareil), rien n'est écrit.
  OS.changeRate = async function (sid, rateNew, scope, expected) {
    var rate = parseRate(rateNew);
    checkRate(sponsor(sid), rate, scope);
    await OS.run();                                                   // les jours consommés doivent exister à l'ancien taux
    var db = fdb(), ref = refSponsor(sid), who = X.actor(), lg = ledger(), res = null;
    await db.runTransaction(async function (tx) {
      var snap = await tx.get(ref); if (!snap.exists) throw new Error('Sponsor introuvable');
      var s = snap.data(); checkRate(s, rate, scope);
      // Tous les identifiants possibles sont lus, même absents : une ligne créée en même temps fait rejouer la transaction.
      var rows = [], last = lastBillable(s), count = 0;
      for (var d = s.startDate; d <= last; d = X.addDays(d, 1)) {
        if (++count > MAX_RATE_ROWS) throw new Error('Sponsor trop long pour changer le taux : arrêtez-le et créez-en un nouveau');
        var ds = await tx.get(refDay(dayId(sid, d)));
        if (ds.exists) rows.push(ds.data());
      }
      var p = ratePlan(s, rows, rate, scope);
      if (rate === p.oldRate && !p.changes.length) throw new Error('Taux identique à l\'actuel');
      if (expected && (expected.oldRate !== p.oldRate || expected.dzdBefore !== p.dzdBefore || expected.dzdAfter !== p.dzdAfter || expected.days !== p.days || expected.from !== p.from)) throw new Error('Les montants ont changé depuis l\'aperçu : refaites l\'aperçu');
      var delta = lg ? 0 : p.changes.reduce(function (a, c) { return a + c.diff; }, 0);
      var rc = delta ? await txReadClient(tx, s.clientId) : null;
      if (delta && !(rc && rc.data)) throw new Error('Fiche client introuvable dans le cloud');
      var now = Date.now(), updated = p.changes.map(function (c) {
        var upd = { rate: rate, dzd: c.dzd, debtApplied: lg ? num(c.row.debtApplied) : num(c.row.debtApplied) + c.diff, updatedAt: now };
        tx.update(refDay(c.row.id), upd);
        return Object.assign({}, c.row, upd);
      });
      var rates = (s.rates && s.rates.length) ? s.rates.slice() : [{ from: s.startDate, rate: num(s.rate), prev: null, scope: 'start', by: s.createdBy || '', at: num(s.createdAt) }];
      rates.push({ from: p.from, rate: rate, prev: p.oldRate, scope: scope, by: who, at: now });
      tx.update(ref, { rate: rate, rates: rates, updatedAt: now });
      res = { sponsor: Object.assign({}, s, { rate: rate, rates: rates, updatedAt: now }), days: updated, plan: p, patch: txWriteDebt(tx, rc, delta) };
    });
    upsertLocal(sponsors(), res.sponsor);
    res.days.forEach(function (d) { upsertLocal(allDays(), d); });
    applyLocalDebt(res.sponsor.clientId, res.patch);
    X.log('Sponsor ouvert : taux modifié', (res.sponsor.clientName || '') + ' — ' + res.plan.oldRate + ' → ' + rate + ' DA/$, ' +
      (scope === 'all' ? 'globalité (' + X.fmt(res.plan.dzdBefore) + ' → ' + X.fmt(res.plan.dzdAfter) + ')' : 'à partir du ' + X.fmtDate(res.plan.from)));
    if (typeof recalculateFinanceBalances === 'function') try { recalculateFinanceBalances(); } catch (e) {}
    X.save();
    return res.plan;
  };

  // ------------------------------------------------------------------ 6. arrêt
  // Nom de la campagne (modifiable à tout moment, même après la clôture ; n'affecte ni les lignes ni la dette).
  OS.setCampaign = async function (sid, name) {
    var s = (sponsors().filter(function (x) { return x.id === sid; }))[0];
    if (!s) throw new Error('Sponsor introuvable');
    var v = String(name || '').trim().slice(0, 120);
    await refSponsor(sid).update({ campaignName: v, updatedAt: Date.now() });
    s.campaignName = v;
    return v;
  };
  // Page du client (suivi par page) : choisie dans #todoPageId (module pages-suivi.js) ; obligatoire si le client a 2 pages ou plus.
  function pageChoice() {
    var sel = document.getElementById('todoPageId');
    if (sel && sel.dataset.required === '1' && !sel.value) throw new Error('Choisissez la page du client pour ce sponsor');
    return sel && sel.value ? sel.value : null;
  }
  window.osSetPage = async function (sid, pageId) {
    var s = sponsor(sid); if (!s) throw new Error('Sponsor introuvable');
    var v = pageId || null;
    await refSponsor(sid).update({ pageId: v, updatedAt: Date.now() });
    s.pageId = v;
  };
  window.osSaveCampaign = async function (sid) {
    try {
      var el = document.getElementById('osCamp-' + sid);
      await OS.setCampaign(sid, el ? el.value : '');
      X.toast('Nom de la campagne enregistré', 'success');
      if (typeof showTab === 'function') showTab('opensponsors');
    } catch (e) { X.toast(String(e && e.message || e), 'error'); }
  };
  OS.stop = async function (sid, endDate) {
    if (ro()) throw new Error('Session en lecture seule');
    var s0 = sponsor(sid); if (!s0) throw new Error('Sponsor introuvable');
    var minEnd = s0.startDate; daysOf(sid).forEach(function (d) { if (d.date > minEnd) minEnd = d.date; });
    var cancel = !daysOf(sid).length && X.isYmd(endDate) && (endDate < s0.startDate || s0.startDate > today());   // aucun jour facturé : annulation
    if (cancel) endDate = X.addDays(s0.startDate, -1);
    else if (!X.isYmd(endDate) || endDate < minEnd || endDate > today()) throw new Error('Date de fin invalide (entre le ' + X.fmtDate(minEnd) + ' et aujourd\'hui)');
    var ref = refSponsor(sid), who = X.actor(), out = null;
    await fdb().runTransaction(async function (tx) {
      var snap = await tx.get(ref); if (!snap.exists) throw new Error('Sponsor introuvable');
      var s = snap.data(); if (s.status !== 'active') throw new Error('Sponsor déjà arrêté');
      var upd = { status: 'stopped', endDate: endDate, stopDate: today(), stoppedAt: Date.now(), stoppedBy: who, updatedAt: Date.now() };
      tx.update(ref, upd); out = Object.assign({}, s, upd);
    });
    upsertLocal(sponsors(), out);
    X.log('Sponsor ouvert arrêté', (out.clientName || '') + ' — fin le ' + X.fmtDate(endDate));
    await OS.run();
    return out;
  };

  // ------------------------------------------------------------------ 6 bis. nettoyage 7 jours après l'arrêt
  // a) jours non confirmés → confirmés au montant estimé (confirmePar "auto")
  // b) vente récapitulative (non payée) : dates, total USD, taux, total DZD, impact dette
  // c) suppression des lignes jour par jour et de l'historique des budgets
  // La dette du client doit être identique avant et après, sinon RIEN n'est effacé.
  async function cleanup(s) {
    if (!s || (s.status !== 'stopped' && s.status !== 'closing') || !s.stopDate) return null;
    if (X.daysBetween(s.stopDate, today()) < GRACE_DAYS) return null;
    if (!isAdminAuth()) return null;
    var cancelled = !!(s.endDate && X.isYmd(s.startDate) && s.endDate < s.startDate);
    if (!cancelled && s.endDate && s.endDate > lastBillable(s)) return null;
    var db = fdb(), sref = refSponsor(s.id), txId = 'tx-os-' + s.id, tref = db.collection('transactions').doc(txId);
    // 1) verrou AVANT tout calcul : confirmDay relit le statut en transaction, plus aucune modification de ligne possible
    await db.runTransaction(async function (t) {
      var snap = await t.get(sref); if (!snap.exists) throw new Error('Sponsor introuvable');
      var cur = snap.data(); if (cur.status !== 'stopped' && cur.status !== 'closing') throw new Error('Statut inattendu');
      if (cur.status === 'stopped') t.update(sref, { status: 'closing', updatedAt: Date.now() });
    });
    async function serverRows() { var q = await db.collection(COL_D).where('sponsorId', '==', s.id).get(); return q.docs.map(function (x) { return x.data(); }).filter(function (d) { return d && d.uid === s.uid; }).sort(function (x, y) { return String(x.date).localeCompare(String(y.date)); }); }
    var tSnap = await tref.get(), tx = tSnap.exists ? tSnap.data() : null, before = debtOf(s.clientId), after = before;
    if (!tx) {
      var rows = await serverRows();
      if (!rows.length) {                                                   // annulé avant le 1er jour : rien à facturer, pas de vente à 0 DA
        var empty = { from: s.startDate, to: s.startDate, days: 0, totalUsd: 0, rate: num(s.rate), totalDzd: 0, txId: null, debtBefore: before, debtAfter: before, debtImpact: 0, closedAt: Date.now(), closedBy: X.actor(), cancelled: true };
        await sref.update({ status: 'closed', summary: empty, budgets: [], lastBudgetUsd: currentBudget(s), updatedAt: Date.now() });
        upsertLocal(sponsors(), Object.assign({}, s, { status: 'closed', summary: empty, budgets: [] }));
        X.save(); return { closed: true, summary: empty };
      }
      for (var i = 0; i < rows.length; i++) if (rows[i].status !== 'confirme') {
        var ref = refDay(rows[i].id);
        rows[i] = await db.runTransaction(async function (t) { var sn = await t.get(ref); var d = sn.data(); if (d.status === 'confirme') return d; var upd = { status: 'confirme', confirmePar: 'auto', confirmeLe: Date.now(), updatedAt: Date.now() }; t.update(ref, upd); return Object.assign({}, d, upd); });
        upsertLocal(allDays(), rows[i]);
      }
      var totalUsd = r2(rows.reduce(function (a, d) { return a + num(d.usd); }, 0)), totalDzd = rows.reduce(function (a, d) { return a + num(d.dzd); }, 0);
      // Taux du récapitulatif : celui des lignes ; si le taux a changé en cours de route, moyenne (total DZD / total USD).
      var mixed = rows.some(function (d) { return num(d.rate) !== num(rows[0].rate); });
      var closeRate = mixed ? (totalUsd > 0 ? r2(totalDzd / totalUsd) : num(s.rate)) : num(rows[0].rate) || num(s.rate);
      var from = rows.length ? rows[0].date : s.startDate, to = rows.length ? rows[rows.length - 1].date : (s.endDate || s.startDate);
      var draft = {
        id: txId, clientId: s.clientId, clientName: (client(s.clientId) || {}).name || s.clientName || '',
        offerId: 'open_sponsor', offerName: 'Sponsor ouvert ' + (PLATFORMS[s.platform] || '') + ' (' + X.fmtDate(from) + ' → ' + X.fmtDate(to) + ')',
        priceDzd: totalDzd, amount: totalUsd, paid: false, paidAccount: null, status: 'active',
        date: monthLocked(to) ? today() : to, createdAt: Date.now(), completedAt: Date.now(),
        customDurationDays: rows.length, adAccountId: s.adAccountId || null,
        employeeId: s.launchedById || null, employeeName: s.launchedById ? s.launchedByName : null, launchedById: s.launchedById || null, launchedByName: s.launchedByName || 'Admin',
        buyRate: num(s.buyRate) || ((typeof getBuyRate === 'function') ? num(getBuyRate()) || null : null),
        openSponsor: true, openSponsorId: s.id, ownAccount: !!s.ownAccount, openFrom: from, openTo: to, openRate: closeRate, openRateMixed: mixed, openDays: rows.length, uid: s.uid
      };
      if (ledger()) {
        var inL = FinanceCore.inLedger, daysPart = rows.reduce(function (a, d) { return a + (inL(d) ? num(d.dzd) : 0); }, 0);
        after = r2(before - daysPart + (inL(draft) ? totalDzd : 0));
      } else {
        var applied = rows.reduce(function (a, d) { return a + num(d.debtApplied); }, 0);
        if (r2(applied) !== r2(totalDzd)) after = r2(before - applied + totalDzd);
      }
      if (r2(after) !== r2(before)) {
        await sref.update({ status: 'stopped', updatedAt: Date.now() });                       // on rend la main : lignes corrigeables
        OS.lastCleanupError = { id: s.id, before: before, after: after };
        return { aborted: true, before: before, after: after };
      }
      // création « si absente » : deux onglets admin ne peuvent pas écrire deux versions différentes
      tx = await db.runTransaction(async function (t) { var sn = await t.get(tref); if (sn.exists) return sn.data(); t.set(tref, clean(Object.assign({ updatedAt: Date.now() }, draft))); return draft; });
    }
    if (!Array.isArray(appState.transactions)) appState.transactions = [];
    upsertLocal(appState.transactions, tx);
    // 2) suppression des lignes restantes (relues sur le serveur : reprise après crash comprise)
    var left = await serverRows();
    for (var k = 0; k < left.length; k++) { await refDay(left[k].id).delete(); removeLocal(allDays(), left[k].id); }
    daysOf(s.id).forEach(function (d) { removeLocal(allDays(), d.id); });
    // 3) récapitulatif construit depuis la vente (source de vérité)
    var summary = { from: tx.openFrom, to: tx.openTo, days: num(tx.openDays), totalUsd: num(tx.amount), rate: num(tx.openRate), rateMixed: !!tx.openRateMixed, totalDzd: num(tx.priceDzd), txId: tx.id,
      debtBefore: before, debtAfter: debtOf(s.clientId), debtImpact: num(tx.priceDzd), closedAt: Date.now(), closedBy: X.actor() };
    var finalBudget = currentBudget(s);
    await sref.update({ status: 'closed', summary: summary, budgets: [], lastBudgetUsd: finalBudget, updatedAt: Date.now() });
    upsertLocal(sponsors(), Object.assign({}, s, { status: 'closed', summary: summary, budgets: [], lastBudgetUsd: finalBudget }));
    if (typeof recalculateFinanceBalances === 'function') try { recalculateFinanceBalances(); } catch (e) {}
    X.log('Sponsor ouvert clôturé', (s.clientName || '') + ' — ' + summary.days + ' j, ' + summary.totalUsd + ' $, ' + summary.totalDzd + ' DA');
    X.save();
    return { closed: true, summary: summary, debtCheck: summary.debtAfter };
  }

  // ------------------------------------------------------------------ exécution au chargement
  var running = null, runTimer = null;
  function scheduleRun() { clearTimeout(runTimer); runTimer = setTimeout(function () { OS.run(); }, 400); }
  OS.run = function () {
    if (running) return running;
    if (!OS.ready || OS._test.pause || !fdb() || ro()) return Promise.resolve(null);
    running = (async function () {
      var report = { generated: 0, closed: 0, aborted: 0 }, legacy = false;   // legacy : journal d'activité à sauvegarder
      var list = sponsors().slice();
      for (var i = 0; i < list.length; i++) {
        try {
          var g = await generate(list[i]); if (g && g.created) { report.generated += g.created; if (g.legacyDelta) legacy = true; }
          var c = await cleanup(sponsor(list[i].id));
          if (c && c.closed) report.closed++; if (c && c.aborted) report.aborted++;
        } catch (e) { console.warn('[Sponsor ouvert] traitement', list[i] && list[i].id, e); report.error = String(e && e.message || e); }
      }
      if (legacy) X.save();
      if (report.generated || report.closed) { if (typeof recalculateFinanceBalances === 'function') try { recalculateFinanceBalances(); } catch (e) {} }
      refreshUi();
      return report;
    })().finally(function () { running = null; });
    return running;
  };

  // Un « Nouveau départ » (ou son annulation) pendant qu'un sponsor ouvert tourne fausserait le calcul de dette : on le bloque.
  ['fcStart', 'fcUndo'].forEach(function (n) {
    X.wrap(n, function () {
      if (!OS.ready || hasLiveSponsors()) { X.toast('Clôturez d\'abord les sponsors ouverts (arrêt + 7 jours) avant cette opération.', 'error'); return false; }
    });
  });

  // Fusion de clients (CRM > Doublons) : les sponsors ouverts suivent le client, on bloque tant qu'ils ne sont pas clôturés.
  X.wrap('crmMerge', function (gi) {
    var ids = Array.prototype.map.call(document.querySelectorAll('input[name="dup-' + gi + '"]'), function (r) { return r.value; });
    if (!OS.ready || sponsors().some(function (s) { return s.status !== 'closed' && ids.indexOf(s.clientId) > -1; })) { X.toast('Un de ces clients a un sponsor ouvert non clôturé : fusion impossible avant la clôture (arrêt + 7 jours).', 'error'); return false; }
  });

  // ------------------------------------------------------------------ accès : toute l'équipe qui gère les sponsors
  (function () {
    var orig = window.hasTabAccess;
    if (typeof orig !== 'function') return;
    window.hasTabAccess = function (tab) { if (tab === 'opensponsors') return orig('opensponsors') || orig('todo') || orig('history'); return orig.apply(this, arguments); };
  })();

  // ------------------------------------------------------------------ 1 (UI). formulaire de création : choix Date fixe / Ouvert
  function injectForm() {
    var form = document.getElementById('newTodoForm');
    if (!form || document.getElementById('osModeBox')) return;
    var box = document.createElement('div');
    box.id = 'osModeBox';
    box.innerHTML =
      '<label class="block text-sm font-bold text-gray-700 mb-2">Type de sponsor</label>' +
      '<div class="grid grid-cols-2 gap-2" role="radiogroup">' +
        '<label class="flex items-center gap-2 p-3 border rounded-2xl cursor-pointer bg-gray-50"><input type="radio" name="osMode" value="fixed" checked onchange="osToggleMode()"> <span class="font-bold">Date fixe</span></label>' +
        '<label class="flex flex-wrap items-center gap-x-2 p-3 border rounded-2xl cursor-pointer bg-gray-50"><input type="radio" name="osMode" value="open" onchange="osToggleMode()"> <span class="font-bold">Ouvert</span> <span class="text-[11px] text-gray-500">budget / jour</span></label>' +
      '</div>';
    form.insertBefore(box, form.firstChild);
    var open = document.createElement('div');
    open.id = 'osOpenFields'; open.className = 'hidden space-y-4';
    open.innerHTML =
      '<div class="p-4 rounded-2xl bg-indigo-50 border border-indigo-100 text-sm text-indigo-800">La date ci-dessus est la <b>date de début</b>. Pas de date de fin : une ligne est créée chaque jour (jusqu\'à la veille) au budget en vigueur, et ajoutée à la dette du client.</div>' +
      '<div class="grid grid-cols-1 md:grid-cols-3 gap-4">' +
        '<div><label class="block text-sm font-bold text-gray-700 mb-2" for="osPlatform">Plateforme</label><select id="osPlatform" class="w-full p-4 border rounded-2xl bg-gray-50"><option value="meta">Meta</option><option value="tiktok">TikTok</option></select></div>' +
        '<div><label class="block text-sm font-bold text-gray-700 mb-2" for="osBudget">Budget quotidien (USD)</label><input id="osBudget" type="number" min="0.01" step="0.01" inputmode="decimal" class="w-full p-4 border rounded-2xl bg-gray-50" placeholder="ex. 10"></div>' +
        '<div><label class="block text-sm font-bold text-gray-700 mb-2" for="osRate">Taux USD → DZD</label><input id="osRate" type="number" min="1" step="0.01" inputmode="decimal" class="w-full p-4 border rounded-2xl bg-gray-50" value="' + E(typeof getSellRate === 'function' ? getSellRate() : '') + '"></div>' +
      '</div>' +
      '<div><label class="block text-sm font-bold text-gray-700 mb-2" for="osCampaign">Nom de la campagne</label><input id="osCampaign" type="text" maxlength="120" class="w-full p-4 border rounded-2xl bg-gray-50" placeholder="ex. 3amo plastique"></div>' +
      '<p id="osPreview" class="text-sm text-gray-600"></p>' +
      '<button type="button" onclick="osSubmitCreate()" id="osCreateBtn" class="w-full py-4 bg-gradient-to-r from-indigo-600 to-violet-500 text-white font-black rounded-2xl shadow-lg flex items-center justify-center gap-3"><i class="fas fa-infinity"></i> Créer le sponsor ouvert</button>';
    var ad = document.getElementById('todoAdAccountId'), anchor = ad && ad.closest('#newTodoForm > *');
    if (anchor) anchor.insertAdjacentElement('afterend', open); else box.insertAdjacentElement('afterend', open);
    ['osBudget', 'osRate'].forEach(function (id) { var el = document.getElementById(id); if (el) el.addEventListener('input', preview); });
  }
  function preview() {
    var b = num((document.getElementById('osBudget') || {}).value), r = num((document.getElementById('osRate') || {}).value), el = document.getElementById('osPreview');
    var own = !!(window.NosComptes && window.NosComptes.isOwn((document.getElementById('todoClientId') || {}).value)), rateEl = document.getElementById('osRate');
    if (rateEl) rateEl.parentNode.classList.toggle('hidden', own);
    if (own) { if (el) el.textContent = 'Compte à nous : pas de facturation ni de dette, le coût est compté en charge.'; return; }
    if (el) el.textContent = b > 0 && r > 0 ? 'Soit ' + X.fmt(dzdOf(b, r)) + ' par jour ajoutés à la dette du client (estimation, ajustée à la confirmation).' : '';
  }
  window.osToggleMode = function () {
    var form = document.getElementById('newTodoForm'); if (!form) return;
    var open = (form.querySelector('input[name="osMode"]:checked') || {}).value === 'open';
    var keep = { osModeBox: 1, osOpenFields: 1, todoPageIdWrap: 1 };
    // Restent visibles : Date (= date de début) + Client, « Lancé par », « Compte publicitaire ». Le reste (offre, prix, paiement, boutons) est masqué.
    Array.prototype.forEach.call(form.children, function (ch) {
      if (keep[ch.id] || ch.querySelector('#todoDate, #todoLaunchedBy, #todoAdAccountId')) return;
      if (open) { if (!ch.classList.contains('hidden')) { ch.classList.add('hidden'); ch.setAttribute('data-os-hidden', '1'); } }
      else if (ch.getAttribute('data-os-hidden')) { ch.classList.remove('hidden'); ch.removeAttribute('data-os-hidden'); }
    });
    document.getElementById('osOpenFields').classList.toggle('hidden', !open);
    preview();
  };
  window.osSubmitCreate = async function () {
    var btn = document.getElementById('osCreateBtn');
    try {
      var sel = document.getElementById('todoLaunchedBy'), emp = sel && sel.value ? X.find(appState.employees, sel.value) : null;
      var sess = appState.session;
      if (!sel && sess && sess.type === 'employee') emp = { id: sess.employeeId, name: sess.name };
      if (btn) btn.disabled = true;
      var s = await OS.create({
        clientId: (document.getElementById('todoClientId') || {}).value,
        startDate: (document.getElementById('todoDate') || {}).value,
        platform: (document.getElementById('osPlatform') || {}).value,
        budgetUsd: (document.getElementById('osBudget') || {}).value,
        rate: (document.getElementById('osRate') || {}).value,
        adAccountId: (document.getElementById('todoAdAccountId') || {}).value || null,
        campaignName: (document.getElementById('osCampaign') || {}).value || '',
        pageId: pageChoice(),
        launchedById: emp ? emp.id : null, launchedByName: emp ? (emp.name || emp.login || 'Employé') : 'Admin'
      });
      X.toast('Sponsor ouvert créé', 'success');
      ui.open = s.id; ui.view = 'detail';
      if (typeof showTab === 'function') showTab('opensponsors');
    } catch (e) { X.toast(String(e && e.message || e), 'error'); }
    finally { if (btn) btn.disabled = false; }
  };

  // ------------------------------------------------------------------ 5. rappel (tableau de bord + menu)
  function bannerHtml(n) {
    return '<div id="osBanner" class="mb-4 p-4 rounded-2xl border border-amber-300 bg-amber-50 text-amber-800 flex items-center justify-between gap-3 flex-wrap">' +
      '<div class="font-bold"><i class="fas fa-infinity mr-2"></i>' + n + ' sponsor' + (n > 1 ? 's' : '') + ' ouvert' + (n > 1 ? 's' : '') + ' à mettre à jour</div>' +
      '<button onclick="osGoConfirm()" class="px-4 py-2 rounded-xl bg-amber-500 text-white font-bold">Confirmer les dépenses</button></div>';
  }
  function refreshUi() {
    try {
      var n = needsUpdate().length;
      var btn = document.getElementById('tabBtn-opensponsors');
      if (btn) {
        var b = btn.querySelector('.os-badge');
        if (!b) { b = document.createElement('span'); b.className = 'os-badge ml-auto text-[10px] font-black px-2 py-0.5 rounded-full bg-amber-500 text-white'; btn.appendChild(b); }
        b.textContent = String(n); b.style.display = n ? '' : 'none';
      }
      var tab = appState.currentTab, c = document.getElementById('tabContentContainer'), old = document.getElementById('osBanner');
      if (tab === 'dashboard' && c) {
        if (n && hasTabAccess('opensponsors')) { if (old) old.outerHTML = bannerHtml(n); else c.insertAdjacentHTML('afterbegin', bannerHtml(n)); }
        else if (old) old.remove();
      } else if (old) old.remove();
      if (tab === 'opensponsors' && c && !c.querySelector('input:focus')) render(c);
    } catch (e) { console.warn('[Sponsor ouvert] affichage', e); }
  }
  OS.refreshUi = refreshUi;
  (function () { var o = window.updateDashboard; if (typeof o !== 'function' || o._os) return; var f = function () { var r = o.apply(this, arguments); try { refreshUi(); } catch (e) {} return r; }; f._os = true; window.updateDashboard = f; })();
  window.osGoConfirm = function () { ui.view = 'confirm'; ui.open = null; if (typeof showTab === 'function') showTab('opensponsors'); };

  // ------------------------------------------------------------------ 7. affichage
  var ui = { view: 'list', open: null, q: '', focus: false, caret: null };
  // Recherche : sans accents ni majuscules, tous les mots doivent être trouvés (client, réf., téléphone, plateforme, statut, compte pub).
  function norm(v) { return String(v == null ? '' : v).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase(); }
  var STATUS_TXT = { active: 'actif', stopped: 'arrete', closing: 'cloture', closed: 'cloture' };
  function searchText(s) {
    var c = client(s.clientId) || {};
    return norm([c.name, s.clientName, c.readableId, c.phone, c.phone2, PLATFORMS[s.platform], s.platform, STATUS_TXT[s.status], s.adAccountId, adName(s), s.campaignName, s.createdBy].filter(Boolean).join(' '));
  }
  function matches(text, q) { var w = norm(q).split(/\s+/).filter(Boolean); return w.every(function (x) { return text.indexOf(x) !== -1; }); }
  function searchBox(count) {
    return '<div class="mb-3 relative"><i class="fas fa-search absolute left-3 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none"></i>' +
      '<input id="osSearch" type="search" autocomplete="off" value="' + E(ui.q) + '" oninput="osSearch(this)" onfocus="osSearchFocus(this, true)" onblur="osSearchFocus(this, false)" placeholder="Rechercher un client, une réf., un téléphone, une plateforme…" aria-label="Rechercher dans les sponsors ouverts" class="w-full pl-9 pr-3 py-2.5 border rounded-xl bg-white dark:bg-gray-800 dark:text-white dark:border-gray-600 text-sm">' +
      '<p id="osSearchInfo" class="text-[11px] text-gray-500 mt-1' + (ui.q ? '' : ' hidden') + '" aria-live="polite"></p></div>';
  }
  function applySearch() {
    var rows = document.querySelectorAll('.os-scope [data-osq]'), shown = 0;
    for (var i = 0; i < rows.length; i++) { var ok = !ui.q || matches(rows[i].getAttribute('data-osq'), ui.q); rows[i].classList.toggle('hidden', !ok); if (ok) shown++; }
    var none = document.getElementById('osNoMatch'); if (none) none.classList.toggle('hidden', shown > 0 || !rows.length);
    var info = document.getElementById('osSearchInfo');
    if (info) { info.classList.toggle('hidden', !ui.q); info.textContent = ui.q ? shown + ' résultat' + (shown > 1 ? 's' : '') + ' sur ' + rows.length : ''; }
  }
  window.osSearch = function (el) { ui.q = String(el.value || ''); ui.caret = [el.selectionStart, el.selectionEnd]; applySearch(); };
  // Un blur causé par le rafraîchissement (champ retiré de la page) ne compte pas : le focus est rendu après le rendu.
  window.osSearchFocus = function (el, on) { if (on) { ui.focus = true; return; } setTimeout(function () { if (el.isConnected) ui.focus = false; }, 0); };
  function statusBadge(s) {
    var m = { active: ['Actif', 'bg-green-100 text-green-700'], stopped: ['Arrêté', 'bg-gray-200 text-gray-700'], closing: ['Clôture…', 'bg-gray-200 text-gray-700'], closed: ['Clôturé', 'bg-slate-100 text-slate-600'] }[s.status] || [s.status, 'bg-gray-100'];
    return '<span class="whitespace-nowrap text-[11px] font-bold px-2 py-0.5 rounded-full ' + m[1] + '">' + E(m[0]) + '</span>';
  }
  function capBadge(s) {
    var c = capInfo(s); if (!c || !c.over) return '';
    return '<div class="mt-1"><span class="whitespace-nowrap text-[11px] font-bold px-2 py-0.5 rounded-full bg-red-100 text-red-700" title="Dette du client : ' + E(X.fmt(c.debt)) + ' (plafond ' + E(X.fmt(c.limit)) + ' = ' + CAP_DAYS + ' jours de budget)"><i class="fas fa-triangle-exclamation"></i> Dette ≥ plafond</span></div>';
  }
  var openBadge = '<span class="inline-flex items-center gap-1 whitespace-nowrap text-[11px] font-black px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-700"><i class="fas fa-infinity"></i> Ouvert</span>';
  function head(title, sub) {
    return '<div class="mb-4 flex items-center justify-between flex-wrap gap-2"><div><h2 class="text-2xl font-bold text-gray-800 dark:text-white"><i class="fas fa-infinity text-indigo-600 mr-2"></i>' + E(title) + '</h2>' + (sub ? '<p class="text-xs text-gray-500 mt-1">' + sub + '</p>' : '') + '</div>' +
      '<div class="flex gap-2"><button onclick="osView(\'list\')" class="px-3 py-2 rounded-xl border font-bold text-sm ' + (ui.view === 'list' ? 'bg-indigo-600 text-white' : 'bg-white') + '">Liste</button>' +
      '<button onclick="osView(\'confirm\')" class="px-3 py-2 rounded-xl border font-bold text-sm ' + (ui.view === 'confirm' ? 'bg-indigo-600 text-white' : 'bg-white') + '">À confirmer (' + allPendingActive().length + ')</button>' +
      '<button onclick="showTab(\'todo\')" class="px-3 py-2 rounded-xl border font-bold text-sm bg-white"><i class="fas fa-plus"></i> Nouveau</button></div></div>';
  }
  function allPendingActive() {
    var out = []; sponsors().forEach(function (s) { if (s.status === 'active' || s.status === 'stopped') pending(s).forEach(function (d) { out.push({ s: s, d: d }); }); });
    return out.sort(function (a, b) { return String(b.d.date).localeCompare(String(a.d.date)); });
  }
  function warnHtml() {
    if (OS.error) return '<div class="mb-4 p-4 rounded-2xl bg-red-50 border border-red-200 text-red-700 text-sm"><b>Accès Firestore refusé (' + E(OS.error) + ').</b> Publiez les règles mises à jour (collections openSponsors et openSponsorDays) dans la console Firebase.</div>';
    if (!OS.ready) return '<div class="mb-4 p-4 rounded-2xl bg-gray-50 border text-gray-600 text-sm">Chargement des sponsors ouverts…</div>';
    if (OS.lastCleanupError) return '<div class="mb-4 p-4 rounded-2xl bg-red-50 border border-red-200 text-red-700 text-sm">Clôture automatique suspendue pour un sponsor : la dette du client aurait changé (' + X.fmt(OS.lastCleanupError.before) + ' → ' + X.fmt(OS.lastCleanupError.after) + '). Rien n\'a été effacé. Vérifiez dans Contrôle financier.</div>';
    return '';
  }
  // Nom du compte publicitaire du sponsor (« Organique » s'il n'y en a pas).
  function adName(s) {
    if (!s.adAccountId) return 'Organique';
    var a = (appState.adAccounts || []).find(function (x) { return x.id === s.adAccountId; });
    return a ? String(a.name || 'Compte') : 'Inconnu';
  }
  function campaignBox(s) {
    var id = E(s.id), dis = ro() ? ' disabled' : '';
    return '<div class="mt-2 flex flex-wrap items-center gap-2 text-xs"><span class="text-gray-500">Compte pub : <b>' + E(adName(s)) + '</b></span>' +
      '<label class="text-gray-500" for="osCamp-' + id + '">Campagne</label><input id="osCamp-' + id + '" type="text" maxlength="120" value="' + E(s.campaignName || '') + '" placeholder="Nom de la campagne" class="p-2 border rounded-lg w-56"' + dis + '>' +
      (ro() ? '' : '<button type="button" onclick="osSaveCampaign(\'' + J(s.id) + '\')" class="px-3 py-2 rounded-lg border font-bold">Enregistrer</button>') + '</div>';
  }
  function listHtml() {
    var list = sponsors().slice().sort(function (a, b) { var o = { active: 0, stopped: 1, closing: 2, closed: 3 }; return (o[a.status] - o[b.status]) || num(b.createdAt) - num(a.createdAt); });
    if (!list.length) return '<div class="text-center py-12 text-gray-400"><i class="fas fa-infinity text-4xl mb-3"></i><p class="font-bold">Aucun sponsor ouvert</p><p class="text-sm">Créez-en un depuis « Nouvelle tâche » en choisissant « Ouvert ».</p></div>';
    return searchBox() + '<div class="overflow-x-auto bg-white dark:bg-gray-800 rounded-2xl border"><table class="w-full text-sm"><thead><tr class="text-left text-gray-500 text-xs"><th class="p-3">Client</th><th class="p-3">Campagne</th><th class="p-3">Compte pub</th><th class="p-3">Statut</th><th class="p-3 text-right">Budget actuel</th><th class="p-3 text-right">Total dépensé</th><th class="p-3 text-center">Non confirmés</th><th class="p-3"></th></tr></thead><tbody>' +
      list.map(function (s) {
        var t = totals(s), cb = s.status === 'closed' ? num(s.lastBudgetUsd) : currentBudget(s);
        return '<tr class="border-t" data-osq="' + E(searchText(s)) + '"><td class="p-3 font-bold">' + E((client(s.clientId) || {}).name || s.clientName || 'Client') + '<div class="text-[11px] text-gray-400">' + E(PLATFORMS[s.platform] || '') + ' · depuis le ' + E(X.fmtDate(s.startDate)) + (s.endDate ? ' · fin ' + E(X.fmtDate(s.endDate)) : '') + '</div></td>' +
          '<td class="p-3">' + (s.campaignName ? E(s.campaignName) : '<span class="text-gray-300">—</span>') + '</td><td class="p-3">' + E(adName(s)) + '</td><td class="p-3">' + statusBadge(s) + capBadge(s) + '</td>' +
          '<td class="p-3 text-right font-mono whitespace-nowrap">' + X.usd(cb) + '<div class="text-[11px] text-gray-400">/ jour</div></td>' +
          '<td class="p-3 text-right font-mono whitespace-nowrap">' + X.usd(t.usd) + '<div class="text-[11px] text-gray-500">' + X.fmt(t.dzd) + '</div></td>' +
          '<td class="p-3 text-center">' + (t.open ? '<span class="font-black text-amber-600">' + t.open + '</span>' : '<span class="text-green-600"><i class="fas fa-check"></i></span>') + '</td>' +
          '<td class="p-3 text-right"><button onclick="osOpen(\'' + J(s.id) + '\')" class="px-3 py-2 rounded-xl border font-bold text-xs">Fiche</button></td></tr>';
      }).join('') + noMatch(8) + '</tbody></table></div>';
  }
  function noMatch(cols) { return '<tr id="osNoMatch" class="hidden"><td colspan="' + cols + '" class="p-6 text-center text-gray-400"><i class="fas fa-search mr-1"></i>Aucun sponsor ouvert ne correspond à la recherche.</td></tr>'; }
  function dayRowHtml(d, s, editable) {
    var ok = d.status === 'confirme', cls = ok ? 'bg-green-50 os-row-ok' : 'bg-amber-50 os-row-pending';
    var who = ok ? (d.confirmePar === 'auto' ? 'auto' : E(d.confirmePar || '')) + (d.confirmeLe ? ' · ' + E(X.fmtTs(d.confirmeLe)) : '') : '';
    var input = editable ? '<input id="osIn-' + E(d.id) + '" type="number" min="0" step="0.01" inputmode="decimal" value="' + E(d.usd) + '" class="w-24 p-2 border rounded-lg text-right" aria-label="Dépense réelle USD du ' + E(X.fmtDate(d.date)) + '"> <button onclick="osConfirm(\'' + J(d.id) + '\')" class="px-3 py-2 rounded-lg ' + (ok ? 'border' : 'bg-green-600 text-white') + ' font-bold text-xs">' + (ok ? 'Modifier' : 'Confirmer') + '</button>' : '';
    return '<tr class="border-t ' + cls + '"' + (s ? ' data-osq="' + E(searchText(s) + ' ' + norm(X.fmtDate(d.date)) + ' ' + d.date) + '"' : '') + '><td class="p-2 whitespace-nowrap">' + E(X.fmtDate(d.date)) + (s ? '<div class="text-[11px] text-gray-500">' + E((client(s.clientId) || {}).name || s.clientName || '') + '</div>' : '') + '</td>' +
      '<td class="p-2 text-right font-mono">' + X.usd(d.estUsd) + '</td><td class="p-2 text-right font-mono">' + X.usd(d.usd) + '</td><td class="p-2 text-right font-mono">' + X.fmt(d.dzd) + '<div class="text-[10px] text-gray-500">à ' + E(d.rate) + ' DA/$</div></td>' +
      '<td class="p-2"><span class="text-[11px] font-bold ' + (ok ? 'text-green-700' : 'text-amber-700') + '">' + (ok ? 'Confirmé' : 'Non confirmé') + '</span><div class="text-[10px] text-gray-500">' + who + '</div></td>' +
      '<td class="p-2 text-right whitespace-nowrap">' + input + '</td></tr>';
  }
  var dayHead = '<thead><tr class="text-left text-gray-500 text-xs"><th class="p-2">Date</th><th class="p-2 text-right">Estimé</th><th class="p-2 text-right">Réel USD</th><th class="p-2 text-right">DZD</th><th class="p-2">Statut</th><th class="p-2"></th></tr></thead>';
  function detailHtml(s) {
    if (!s) return '<p class="text-gray-500">Sponsor introuvable.</p>';
    var t = totals(s), days = daysOf(s.id).slice().reverse(), live = s.status === 'active' || s.status === 'stopped', canEdit = live && !ro();
    var h = '<div class="bg-white dark:bg-gray-800 rounded-2xl border p-5 mb-4"><div class="flex items-start justify-between flex-wrap gap-3"><div><div class="flex items-center gap-2 mb-1">' + openBadge + statusBadge(s) + '</div>' +
      '<h3 class="text-xl font-black text-gray-800 dark:text-white">' + E((client(s.clientId) || {}).name || s.clientName || 'Client') + ' — ' + E(PLATFORMS[s.platform] || '') + '</h3>' +
      '<p class="text-xs text-gray-500">Début ' + E(X.fmtDate(s.startDate)) + (s.endDate ? ' · fin ' + E(X.fmtDate(s.endDate)) : ' · sans date de fin') + ' · taux ' + E(s.rate) + ' DA/$ · créé par ' + E(s.createdBy || '') + '</p>' + campaignBox(s) + '</div>' +
      '<div class="grid grid-cols-3 gap-3 text-center"><div><div class="text-[11px] text-gray-500">Budget actuel</div><div class="font-black">' + X.usd(s.status === 'closed' ? s.lastBudgetUsd : currentBudget(s)) + '</div></div><div><div class="text-[11px] text-gray-500">Total</div><div class="font-black">' + X.usd(t.usd) + '</div><div class="text-[11px]">' + X.fmt(t.dzd) + '</div></div><div><div class="text-[11px] text-gray-500">Non confirmés</div><div class="font-black ' + (t.open ? 'text-amber-600' : 'text-green-600') + '">' + t.open + '</div></div></div></div>';
    var cap = capInfo(s);
    if (cap && cap.over) h += '<div class="mt-4 p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm"><i class="fas fa-triangle-exclamation mr-1"></i><b>Plafond de dette atteint.</b> Dette du client : ' + E(X.fmt(cap.debt)) + ', plafond : ' + E(X.fmt(cap.limit)) + ' (' + CAP_DAYS + ' jours de budget). Demandez un paiement ou arrêtez le sponsor.</div>';
    if (s.status === 'active' && !ro()) h += '<div class="mt-4 grid grid-cols-1 md:grid-cols-2 gap-3">' +
      '<div class="min-w-0 p-3 rounded-xl bg-gray-50 border"><label class="text-xs font-bold text-gray-600" for="osNewBudget">Nouveau budget quotidien (USD), effectif le ' + E(X.fmtDate(X.addDays(today(), 1))) + '</label><div class="flex gap-2 mt-1"><input id="osNewBudget" type="number" min="0.01" step="0.01" inputmode="decimal" class="flex-1 min-w-0 p-2 border rounded-lg" placeholder="' + E(currentBudget(s)) + '"><button onclick="osBudget(\'' + J(s.id) + '\')" class="px-3 py-2 rounded-lg bg-indigo-600 text-white font-bold text-xs">Modifier</button></div></div>' +
      '<div class="min-w-0 p-3 rounded-xl bg-red-50 border border-red-100"><label class="text-xs font-bold text-red-700" for="osEnd">Date de fin (dernier jour facturé)</label><div class="flex flex-wrap gap-2 mt-1"><input id="osEnd" type="date" value="' + E(today()) + '" max="' + E(today()) + '" class="flex-1 min-w-[9rem] p-2 border rounded-lg"><button onclick="osStop(\'' + J(s.id) + '\')" class="px-3 py-2 rounded-lg bg-red-600 text-white font-bold text-xs">Arrêter le sponsor</button></div></div></div>';
    if (live && !ro() && !s.ownAccount) h += rateBox(s);
    if (s.status === 'stopped') h += '<p class="mt-3 text-xs text-gray-600"><i class="fas fa-clock mr-1"></i>Arrêté le ' + E(X.fmtDate(s.stopDate)) + ' par ' + E(s.stoppedBy || '') + '. Clôture automatique à partir du ' + E(X.fmtDate(X.addDays(s.stopDate, GRACE_DAYS))) + ' (jours non confirmés validés au montant estimé, puis remplacés par une vente récapitulative).</p>';
    h += '</div>';
    if (s.summary) {
      var m = s.summary;
      h += '<div class="bg-white dark:bg-gray-800 rounded-2xl border p-5 mb-4"><h4 class="font-black mb-2">Récapitulatif</h4><table class="text-sm"><tbody>' +
        [['Période', X.fmtDate(m.from) + ' → ' + X.fmtDate(m.to) + ' (' + m.days + ' j)'], ['Total USD', X.usd(m.totalUsd)], [m.rateMixed ? 'Taux moyen' : 'Taux', m.rate + ' DA/$'], ['Total DZD', X.fmt(m.totalDzd)], ['Impact sur la dette', '+ ' + X.fmt(m.debtImpact) + ' (dette du client avant / après clôture : ' + X.fmt(m.debtBefore) + ' / ' + X.fmt(m.debtAfter) + ')'], ['Vente créée', m.txId ? 'Oui : vente non payée dans l’Historique' : 'Aucune (annulé avant le premier jour, rien n’a été facturé)'], ['Clôturé le', X.fmtTs(m.closedAt) + ' par ' + (m.closedBy || '')]]
          .map(function (r) { return '<tr><td class="pr-4 py-1 text-gray-500">' + E(r[0]) + '</td><td class="py-1 font-bold">' + E(r[1]) + '</td></tr>'; }).join('') + '</tbody></table></div>';
    }
    if (days.length) h += '<div class="bg-white dark:bg-gray-800 rounded-2xl border p-5 mb-4"><h4 class="font-black mb-2">Jour par jour</h4><div class="overflow-x-auto"><table class="w-full text-sm">' + dayHead + '<tbody>' + days.map(function (d) { return dayRowHtml(d, null, canEdit); }).join('') + '</tbody></table></div></div>';
    var rh = (s.rates || []).slice().sort(function (a, b) { return num(b.at) - num(a.at); });
    if (rh.length) h += '<div class="bg-white dark:bg-gray-800 rounded-2xl border p-5 mb-4"><h4 class="font-black mb-2">Historique des taux</h4><div class="overflow-x-auto"><table class="w-full text-sm"><thead><tr class="text-left text-gray-500 text-xs"><th class="p-2">Appliqué à</th><th class="p-2 text-right">Ancien</th><th class="p-2 text-right">Nouveau</th><th class="p-2">Par</th><th class="p-2">Le</th></tr></thead><tbody>' +
      rh.map(function (r) { return '<tr class="border-t"><td class="p-2">' + (r.scope === 'all' ? 'Globalité' : r.scope === 'start' ? 'Lancement' : 'À partir du ' + E(X.fmtDate(r.from))) + '</td><td class="p-2 text-right font-mono">' + (r.prev === null || r.prev === undefined ? '—' : E(r.prev)) + '</td><td class="p-2 text-right font-mono">' + E(r.rate) + '</td><td class="p-2">' + E(r.by || '') + '</td><td class="p-2 text-xs">' + E(X.fmtTs(r.at)) + '</td></tr>'; }).join('') + '</tbody></table></div></div>';
    var hist = (s.budgets || []).slice().sort(function (a, b) { return num(b.at) - num(a.at); });
    if (hist.length) h += '<div class="bg-white dark:bg-gray-800 rounded-2xl border p-5"><h4 class="font-black mb-2">Historique des budgets</h4><div class="overflow-x-auto"><table class="w-full text-sm"><thead><tr class="text-left text-gray-500 text-xs"><th class="p-2">Date d\'effet</th><th class="p-2 text-right">Ancien</th><th class="p-2 text-right">Nouveau</th><th class="p-2">Par</th><th class="p-2">Le</th></tr></thead><tbody>' +
      hist.map(function (b) { return '<tr class="border-t"><td class="p-2">' + E(X.fmtDate(b.from)) + '</td><td class="p-2 text-right font-mono">' + (b.prev === null || b.prev === undefined ? '—' : X.usd(b.prev)) + '</td><td class="p-2 text-right font-mono">' + X.usd(b.usd) + '</td><td class="p-2">' + E(b.by || '') + '</td><td class="p-2 text-xs">' + E(X.fmtTs(b.at)) + '</td></tr>'; }).join('') + '</tbody></table></div></div>';
    return h;
  }
  // Saisie et aperçu gardés dans ui : un rafraîchissement de l'écran (synchro) ne les efface pas.
  function rateBox(s) {
    if (!ui.rate || ui.rate.sid !== s.id) ui.rate = { sid: s.id, value: '', scope: '', plan: null };
    var st = ui.rate, sid = J(s.id);
    function radio(v, label, help, off) {
      return '<label class="flex items-start gap-2 p-2 border rounded-lg cursor-pointer' + (off ? ' opacity-50' : '') + '"><input type="radio" name="osRateScope" value="' + v + '"' + (st.scope === v ? ' checked' : '') + (off ? ' disabled' : '') + ' onchange="osRateInput(\'scope\', this.value)" class="mt-1"><span><b>' + label + '</b><br><span class="text-[11px] text-gray-500">' + help + '</span></span></label>';
    }
    var h = '<div class="mt-4 p-3 rounded-xl bg-gray-50 border"><label class="text-xs font-bold text-gray-600" for="osNewRate">Taux USD → DZD (actuel : ' + E(s.rate) + ')</label>' +
      '<input id="osNewRate" type="number" min="' + RATE_MIN + '" max="' + RATE_MAX + '" step="0.01" inputmode="decimal" value="' + E(st.value) + '" oninput="osRateInput(\'value\', this.value)" placeholder="Nouveau taux" class="block w-full md:w-56 mt-1 p-2 border rounded-lg">' +
      '<div class="grid grid-cols-1 md:grid-cols-2 gap-2 mt-2 text-sm">' + radio('all', 'Pour la globalité', 'Les jours déjà consommés sont recalculés.') +
      radio('future', 'Pour les jours à venir seulement', s.status === 'active' ? 'Dès le ' + E(X.fmtDate(rateFrom(s, 'future'))) + ' ; le consommé garde son taux.' : 'Sponsor arrêté : aucun jour à venir.', s.status !== 'active') + '</div>' +
      '<button type="button" onclick="osRatePreview(\'' + sid + '\')" class="mt-2 px-3 py-2 rounded-lg border font-bold text-xs">Voir l\'aperçu</button>';
    var p = st.plan;
    if (p) {
      // Pas de tableau : sur téléphone, la colonne « après » était coupée.
      var row = function (label, a, b) { return '<div class="border-t py-1"><div class="text-[11px] text-gray-500">' + label + '</div><div class="font-mono">' + E(X.fmt(a)) + ' → <b>' + E(X.fmt(b)) + '</b></div></div>'; };
      h += '<div id="osRatePlan" class="mt-3 p-3 rounded-xl border border-indigo-200 text-sm"><div class="font-bold mb-1">Taux ' + E(p.oldRate) + ' → ' + E(p.rate) + ' DA/$, ' + (p.scope === 'all' ? 'pour la globalité' : 'à partir du ' + E(X.fmtDate(p.from))) + '</div>' +
        '<div class="text-[11px] text-gray-500 mb-1">Avant → après</div>' +
        row('Déjà consommé (' + p.days + ' j)', p.dzdBefore, p.dzdAfter) + (s.status === 'active' ? row('Par jour à venir', p.dailyBefore, p.dailyAfter) : '') + row('Dette du client', p.debtBefore, p.debtAfter) +
        '<p class="text-[11px] text-gray-500 mt-1">Paiements déjà reçus de ce client : ' + E(X.fmt(p.paid)) + ', inchangés.' + (p.debtAfter < 0 ? ' Le client aura une avance.' : '') + '</p>' +
        '<div class="flex gap-2 mt-2"><button type="button" id="osRateApply" onclick="osRateApply(\'' + sid + '\')" class="px-3 py-2 rounded-lg bg-indigo-600 text-white font-bold text-xs">Valider le nouveau taux</button><button type="button" onclick="osRateCancel()" class="px-3 py-2 rounded-lg border font-bold text-xs">Annuler</button></div></div>';
    }
    return h + '</div>';
  }
  // Une saisie différente rend l'aperçu faux : on le retire sans redessiner l'écran (le champ garde le curseur).
  window.osRateInput = function (k, v) { if (!ui.rate) return; ui.rate[k] = v; ui.rate.plan = null; var el = document.getElementById('osRatePlan'); if (el) el.remove(); };
  window.osRateCancel = function () { ui.rate = null; X.rerender(); };
  window.osRatePreview = async function (sid) {
    var st = ui.rate; if (!st || st.sid !== sid) return;
    try { var p = await OS.previewRate(sid, st.value, st.scope); if (ui.rate === st) st.plan = p; } catch (e) { X.toast(String(e && e.message || e), 'error'); }
    X.rerender();
  };
  var rateBusy = false;
  window.osRateApply = async function (sid) {
    var st = ui.rate; if (rateBusy || !st || st.sid !== sid || !st.plan) return;
    rateBusy = true;
    try { await OS.changeRate(sid, st.plan.rate, st.plan.scope, st.plan); ui.rate = null; X.toast('Taux modifié', 'success'); }
    catch (e) { st.plan = null; X.toast(String(e && e.message || e), 'error'); }
    finally { rateBusy = false; }
    X.rerender();
  };

  // ------------------------------------------------------------------ 8. lignes « Ouvert » dans l'Historique (lecture seule)
  // Affichage seulement : rien n'entre dans appState.transactions, donc aucun total ne change. Dès la clôture, la vente
  // récapitulative (tx-os-<id>) prend la place de la ligne : jamais les deux à la fois.
  OS.historyRows = function () {
    if (typeof window.hasTabAccess === 'function' && !window.hasTabAccess('opensponsors')) return [];
    return sponsors().filter(function (s) { return s && s.status !== 'closed' && !X.find(appState.transactions, 'tx-os-' + s.id); }).map(function (s) {
      var t = totals(s);
      return { id: s.id, _openSponsor: true, clientName: (client(s.clientId) || {}).name || s.clientName || 'Client',
        offerName: 'Sponsor ouvert ' + (PLATFORMS[s.platform] || '') + (s.campaignName ? ' · ' + s.campaignName : ''), status: 'ouvert', state: s.status,
        adAccountId: s.adAccountId || null, launchedByName: s.launchedByName || 'Admin', date: s.startDate, endDate: s.endDate,
        createdAt: s.createdAt, updatedAt: s.updatedAt, amount: t.usd, priceDzd: t.dzd };
    });
  };
  OS.historyRowHtml = function (r) {
    return '<tr class="hover:bg-gray-50" data-open-sponsor="' + E(r.id) + '">' +
      '<td class="p-4 whitespace-nowrap"><div class="text-gray-700 font-semibold">' + E(X.fmtDate(r.date)) + '</div><div class="text-xs text-gray-400 mt-0.5">Fin : ' + (r.endDate ? E(X.fmtDate(r.endDate)) : 'sans date') + '</div></td>' +
      '<td class="p-4 font-bold">' + E(r.clientName) + '</td><td class="p-4 text-gray-600">' + E(r.offerName) + '</td>' +
      '<td class="p-4 text-gray-600">' + E(adName(r)) + '</td>' +
      '<td class="p-4 text-right font-mono">' + E(X.usd(r.amount)) + '<div class="text-[10px] text-gray-400">à ce jour</div></td>' +
      '<td class="p-4 text-right font-black text-indigo-600">' + E(X.fmt(r.priceDzd)) + '<div class="text-[10px] font-normal text-gray-400">à ce jour</div></td>' +
      '<td class="p-4 text-xs font-semibold text-gray-700 whitespace-nowrap"><i class="fas fa-user text-gray-300 mr-1"></i>' + E(r.launchedByName) + '</td>' +
      '<td class="p-4 text-center">' + openBadge + (r.state === 'active' ? '' : '<div class="mt-1 text-[9px] font-black text-gray-500 uppercase">Arrêté</div>') + '</td>' +
      '<td class="p-4 text-center"><button onclick="osShow(\'' + J(r.id) + '\')" class="px-3 py-2 rounded-xl border font-bold text-xs whitespace-nowrap" title="Lecture seule ici : la modification se fait dans les sponsors ouverts"><i class="fas fa-eye mr-1"></i>Voir</button></td></tr>';
  };
  window.osShow = function (id) { ui.view = 'detail'; ui.open = id; ui.focus = false; if (typeof showTab === 'function') showTab('opensponsors'); };
  // Les sponsors ouverts arrivent du cloud après l'affichage : l'Historique est redessiné (sauf pendant une saisie).
  function refreshHistory() {
    var c = document.getElementById('tabContentContainer');
    if (appState.currentTab === 'history' && c && !c.querySelector('input:focus') && typeof window.renderTransactionsTable === 'function') window.renderTransactionsTable(c);
  }

  function confirmHtml() {
    var rows = allPendingActive();
    if (!rows.length) return '<div class="text-center py-12 text-green-600"><i class="fas fa-circle-check text-4xl mb-3"></i><p class="font-bold">Toutes les dépenses sont confirmées</p></div>';
    return '<p class="text-sm text-gray-600 mb-3">Saisissez la dépense réelle de chaque jour (montant affiché = budget estimé). Seule la différence est reportée sur la dette du client.</p>' +
      searchBox() + '<div class="overflow-x-auto bg-white dark:bg-gray-800 rounded-2xl border"><table class="w-full text-sm">' + dayHead + '<tbody>' + rows.map(function (r) { return dayRowHtml(r.d, r.s, !ro()); }).join('') + noMatch(6) + '</tbody></table></div>';
  }
  function render(c) {
    var body = ui.view === 'detail' ? detailHtml(sponsor(ui.open)) : ui.view === 'confirm' ? confirmHtml() : listHtml();
    c.innerHTML = '<div class="os-scope">' + head(ui.view === 'confirm' ? 'Confirmer les dépenses' : 'Sponsors ouverts', 'Budget quotidien en USD, sans date de fin. Les lignes de la veille sont créées automatiquement à l\'ouverture du CRM.') + warnHtml() + body + '</div>';
    applySearch();
    var sb = document.getElementById('osSearch');
    if (ui.focus && sb) { sb.focus({ preventScroll: true }); try { if (ui.caret) sb.setSelectionRange(ui.caret[0], ui.caret[1]); } catch (e) {} return; }
    if (ui.view === 'confirm' && !ui.q) { var y = allPendingActive().filter(function (r) { return r.d.date === yesterday(); })[0]; if (y) { var el = document.getElementById('osIn-' + y.d.id); if (el && window.innerWidth >= 768) el.focus({ preventScroll: true }); } }
  }
  window.osView = function (v) { ui.view = v; ui.open = null; ui.focus = false; X.rerender(); };
  window.osOpen = function (id) { ui.rate = null; ui.view = 'detail'; ui.open = id; ui.focus = false; X.rerender(); };
  async function act(fn, ok) { try { await fn(); if (ok) X.toast(ok, 'success'); } catch (e) { X.toast(String(e && e.message || e), 'error'); } X.rerender(); }
  window.osConfirm = function (id) { var el = document.getElementById('osIn-' + id); act(function () { return OS.confirmDay(id, el ? el.value : ''); }, 'Dépense confirmée'); };
  window.osBudget = function (sid) { var el = document.getElementById('osNewBudget'); act(function () { return OS.changeBudget(sid, el ? el.value : ''); }, 'Budget modifié à partir de demain'); };
  window.osStop = function (sid) {
    var el = document.getElementById('osEnd'), s = sponsor(sid); if (!s) return;
    if (!confirm('Arrêter le sponsor ouvert de ' + ((client(s.clientId) || {}).name || s.clientName || '') + ' ?\nDernier jour facturé : ' + X.fmtDate(el ? el.value : '') + '.\nLa génération et les rappels s\'arrêtent ; clôture automatique dans ' + GRACE_DAYS + ' jours.')) return;
    act(function () { return OS.stop(sid, el ? el.value : ''); }, 'Sponsor arrêté');
  };

  X.registerTab('opensponsors', { nav: { group: 'ventes', groupLabel: 'Ventes', groupIcon: 'fa-bullhorn', label: 'Sponsors ouverts', icon: 'fa-infinity' }, render: render });

  // ------------------------------------------------------------------ démarrage
  document.addEventListener('ext:rendered', function (e) {
    var tab = e && e.detail && e.detail.tab;
    if (tab === 'todo') injectForm();
    listen();
    refreshUi();
  });
  function boot() { listen(); refreshUi(); }
  if (window.auth && typeof auth.onAuthStateChanged === 'function') { try { auth.onAuthStateChanged(function () { setTimeout(boot, 0); }); } catch (e) {} }
  window.addEventListener('load', function () { setTimeout(boot, 600); });

  OS._internals = { budgetAt: budgetAt, rateAt: rateAt, capInfo: capInfo, dzdOf: dzdOf, debtOf: debtOf, generate: generate, cleanup: cleanup, dayId: dayId, needsUpdate: needsUpdate, totals: totals };
})();
