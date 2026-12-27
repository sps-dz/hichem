// =====================================================================
//  NOS COMPTES À SPONSORISER — la pub de nos propres comptes est une CHARGE, pas une vente.
//  Lancer un sponsor sur un de nos comptes crée une dépense USDT « Pub pour nous » : dollars consommés × taux d'achat.
//  Le bénéfice baisse et le stock de dollars aussi (calculs existants) ; ni client, ni dette, ni chiffre d'affaires.
//  Comptes : collection `products` (inutilisée jusqu'ici, déjà autorisée par les règles et lisible par les employés),
//  documents kind:'ourAccount'. Rien d'effacé : une annulation marque le document `_deleted`.
// =====================================================================
(function () {
  'use strict';
  if (!window.Ext) return;
  var X = Ext, E = X.esc, J = X.js;
  var NC = window.NosComptes = { _test: {} };
  var CATEGORY = 'Pub pour nous', MAX_USD = 100000, busy = false;

  function num(v) { var n = Number(v); return isFinite(n) ? n : 0; }
  function today() { return NC._test.today || X.today(); }
  function ro() { return typeof window.isReadOnlySession === 'function' && window.isReadOnlySession(); }
  function isEmployee() { return !!(appState.session && appState.session.type === 'employee'); }
  function uidOwner() { try { return (window.auth && auth.currentUser && auth.currentUser.uid) || appState.adminUid || null; } catch (e) { return null; } }
  function fdb() { try { return (typeof getDb === 'function' ? getDb() : null) || firebase.firestore(); } catch (e) { return null; } }
  function live(l) { return (Array.isArray(l) ? l : []).filter(function (x) { return x && !x._deleted; }); }
  NC.accounts = function () { return live(appState.products).filter(function (p) { return p.kind === 'ourAccount'; }).sort(function (a, b) { return String(a.name).localeCompare(String(b.name)); }); };
  NC.spends = function (accountId) { return live(appState.usdtExpenses).filter(function (e) { return e.ourAccountId === accountId; }).sort(function (a, b) { return String(b.date).localeCompare(String(a.date)) || num(b.createdAt) - num(a.createdAt); }); };

  // Taux d'achat : le réglage ; une session employé ne lit pas les réglages → dernier achat de dollars. Jamais de valeur inventée.
  NC.buyRate = function () {
    var g = appState.globalConfig, r = num(g && g.rates && g.rates.buy);
    if (r > 0) return r;
    var last = live(appState.usdPurchases).filter(function (u) { return num(u.rate) > 0; }).sort(function (a, b) { return String(a.date).localeCompare(String(b.date)) || num(a.createdAt) - num(b.createdAt); }).pop();
    return last ? num(last.rate) : 0;
  };

  async function write(col, doc) {
    var uid = uidOwner(), db = fdb();
    if (ro()) throw new Error('Session en lecture seule');
    if (!uid || !db) throw new Error('Connexion au cloud indisponible');
    doc.uid = uid;
    await db.collection(col).doc(doc.id).set(JSON.parse(JSON.stringify(doc)));
    var list = Array.isArray(appState[col]) ? appState[col] : (appState[col] = []);
    var i = list.findIndex(function (x) { return x && x.id === doc.id; });
    if (i > -1) list[i] = doc; else list.push(doc);
    return doc;
  }

  NC.addAccount = async function (name, page) {
    var n = String(name || '').trim().slice(0, 80);
    if (!n) throw new Error('Donnez un nom au compte');
    if (NC.accounts().some(function (a) { return String(a.name).toLowerCase() === n.toLowerCase(); })) throw new Error('Ce compte existe déjà');
    var now = Date.now();
    var a = await write('products', { id: X.uid('own'), kind: 'ourAccount', name: n, page: String(page || '').trim().slice(0, 200), createdBy: X.actor(), createdAt: now, updatedAt: now });
    X.log('Compte à nous ajouté', n);
    return a;
  };

  NC.launch = async function (accountId, usdInput, date) {
    var a = NC.accounts().find(function (x) { return x.id === accountId; }); if (!a) throw new Error('Compte introuvable');
    var usd = Math.round(Number(String(usdInput == null ? '' : usdInput).trim().replace(',', '.')) * 100) / 100;
    if (!(usd > 0 && usd <= MAX_USD)) throw new Error('Montant en dollars invalide');
    if (!X.isYmd(date) || X.addDays(date, 0) !== date || date > today()) throw new Error('Date invalide (aujourd\'hui ou avant)');
    var c = (((appState.globalConfig || {}).ext || {}).closures || {})[date.slice(0, 7)];
    if (c && c.locked) throw new Error('Ce mois est clôturé');
    var rate = NC.buyRate(); if (!(rate > 0)) throw new Error('Taux d\'achat inconnu : enregistrez un achat de dollars');
    var now = Date.now();
    var e = await write('usdtExpenses', { id: X.uid('own_pub'), date: date, amount: usd, buyRate: rate, costDzd: Math.round(usd * rate), category: CATEGORY,
      note: CATEGORY + ' — ' + a.name, ourAccountId: a.id, createdBy: X.actor(), createdAt: now, updatedAt: now });
    X.log('Pub pour nous', a.name + ' — ' + usd + ' $ (' + e.costDzd + ' DA au taux ' + rate + ')');
    if (typeof recalculateFinanceBalances === 'function') try { recalculateFinanceBalances(); } catch (err) {}
    return e;
  };

  NC.cancel = async function (id) {
    var e = live(appState.usdtExpenses).find(function (x) { return x.id === id; }); if (!e || !e.ourAccountId) throw new Error('Charge introuvable');
    await write('usdtExpenses', Object.assign({}, e, { _deleted: true, deletedAt: Date.now(), updatedAt: Date.now() }));
    appState.usdtExpenses = live(appState.usdtExpenses);
    X.log('Pub pour nous annulée', e.note + ' — ' + e.amount + ' $');
    if (typeof recalculateFinanceBalances === 'function') try { recalculateFinanceBalances(); } catch (err) {}
  };

  // ------------------------------------------------------------------ écran (fenêtre, ouverte depuis l'onglet Clients)
  // Les employés voient les dollars seulement : les DA révéleraient le taux d'achat.
  NC.html = function () {
    var showDa = !isEmployee(), inp = 'p-2 border rounded-lg bg-white text-gray-800';
    var cards = NC.accounts().map(function (a) {
      var l = NC.spends(a.id), usd = Math.round(l.reduce(function (s, e) { return s + num(e.amount); }, 0) * 100) / 100, dzd = l.reduce(function (s, e) { return s + num(e.costDzd); }, 0);
      return '<div class="border rounded-2xl p-3" data-own="' + E(a.id) + '"><div class="font-black text-gray-800">' + E(a.name) + '</div><div class="text-xs text-gray-500">' + E(a.page || '') + '</div>' +
        '<div class="text-sm mt-1">Total consommé : <b>' + E(X.usd(usd)) + '</b>' + (showDa ? ' · charge ' + E(X.fmt(dzd)) : '') + '</div>' +
        (ro() ? '' : '<div class="flex flex-wrap gap-2 mt-2"><input id="ncUsd-' + E(a.id) + '" type="number" min="0.01" step="0.01" inputmode="decimal" placeholder="Dollars consommés" class="' + inp + ' w-40">' +
          '<input id="ncDate-' + E(a.id) + '" type="date" value="' + E(today()) + '" max="' + E(today()) + '" class="' + inp + '">' +
          '<button type="button" onclick="ncLaunch(\'' + J(a.id) + '\')" class="px-3 py-2 rounded-lg bg-indigo-600 text-white font-bold text-xs">Lancer un sponsor</button></div>') +
        l.slice(0, 5).map(function (e) { return '<div class="flex justify-between gap-2 border-t mt-1 pt-1 text-xs text-gray-600"><span>' + E(X.fmtDate(e.date)) + ' · ' + E(X.usd(e.amount)) + (showDa ? ' · ' + E(X.fmt(e.costDzd)) : '') + '</span>' + (ro() ? '' : '<button type="button" onclick="ncCancel(\'' + J(e.id) + '\')" class="text-red-600 font-bold">Annuler</button>') + '</div>'; }).join('') + '</div>';
    }).join('');
    return '<div class="bg-white rounded-3xl p-5 w-full max-w-xl space-y-3" style="max-height:90vh;overflow:auto">' +
      '<div class="flex justify-between items-center"><h3 class="text-xl font-black text-gray-800">Nos comptes à sponsoriser</h3><button type="button" onclick="ncClose()" class="px-3 py-1 border rounded-lg font-bold">Fermer</button></div>' +
      '<p class="text-xs text-gray-500">La pub de nos comptes est une charge « Pub pour nous » : pas de vente, pas de client, pas de dette.</p>' +
      (ro() ? '' : '<div class="flex flex-wrap gap-2"><input id="ncName" type="text" maxlength="80" placeholder="Nom du compte" class="' + inp + ' flex-1"><input id="ncPage" type="text" maxlength="200" placeholder="Page Instagram / Facebook" class="' + inp + ' flex-1"><button type="button" onclick="ncAdd()" class="px-3 py-2 rounded-lg bg-green-600 text-white font-bold text-xs">Ajouter le compte</button></div>') +
      (cards || '<p class="text-center text-gray-400 py-4">Aucun compte pour le moment.</p>') + '</div>';
  };
  function box() { return document.getElementById('ncModal'); }
  function redraw() { var m = box(); if (m) m.innerHTML = NC.html(); }
  async function act(fn, ok) {
    if (busy) return; busy = true;
    try { await fn(); X.toast(ok, 'success'); redraw(); } catch (e) { X.toast(String(e && e.message || e), 'error'); }
    finally { busy = false; }
  }
  function val(id) { var el = document.getElementById(id); return el ? el.value : ''; }
  window.ncOpen = function () {
    if (box()) return;
    var m = document.createElement('div'); m.id = 'ncModal';
    m.style.cssText = 'position:fixed;inset:0;z-index:9000;background:rgba(15,23,42,.6);display:flex;align-items:center;justify-content:center;padding:12px';
    document.body.appendChild(m); redraw();
  };
  window.ncClose = function () { var m = box(); if (m) m.remove(); };
  window.ncAdd = function () { act(function () { return NC.addAccount(val('ncName'), val('ncPage')); }, 'Compte ajouté'); };
  window.ncLaunch = function (id) { act(function () { return NC.launch(id, val('ncUsd-' + id), val('ncDate-' + id)); }, 'Charge « Pub pour nous » enregistrée'); };
  window.ncCancel = function (id) { if (confirm('Annuler cette charge ? Le bénéfice et le stock de dollars seront corrigés.')) act(function () { return NC.cancel(id); }, 'Charge annulée'); };

  document.addEventListener('ext:rendered', function (ev) {
    var c = document.getElementById('tabContentContainer');
    if (!ev.detail || ev.detail.tab !== 'clients' || !c || document.getElementById('ncOpenBtn')) return;
    c.insertAdjacentHTML('afterbegin', '<button type="button" id="ncOpenBtn" onclick="ncOpen()" class="px-4 py-3 rounded-2xl bg-indigo-600 text-white font-bold"><i class="fas fa-bullhorn mr-2"></i>Nos comptes à sponsoriser</button>');
  });
})();
