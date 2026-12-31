// =====================================================================
//  NOS COMPTES À SPONSORISER — nos propres comptes, sponsorisés exactement comme un client (durée fixe ou ouvert).
//  Différence : rien n'est facturé (prix 0, ni dette ni encaissement) et le coût (dollars × taux d'achat)
//  est compté dans les CHARGES au lieu du coût des ventes. Un compte = une fiche client `ownAccount: true`.
// =====================================================================
(function () {
  'use strict';
  if (!window.Ext) return;
  var X = Ext, E = X.esc, J = X.js;
  var NC = window.NosComptes = {};
  var busy = false;

  function num(v) { var n = Number(v); return isFinite(n) ? n : 0; }
  function ro() { return typeof window.isReadOnlySession === 'function' && window.isReadOnlySession(); }
  function isEmployee() { return !!(appState.session && appState.session.type === 'employee'); }
  function list(l) { return (Array.isArray(l) ? l : []).filter(function (x) { return x && !x._deleted; }); }

  NC.accounts = function () { return list(appState.clients).filter(function (c) { return c.ownAccount; }).sort(function (a, b) { return String(a.name).localeCompare(String(b.name)); }); };
  NC.isOwn = function (clientId) { return !!clientId && NC.accounts().some(function (c) { return c.id === clientId; }); };
  window.isOwnSale = function (t) { return !!t && (t.ownAccount === true || (!num(t.priceDzd) && NC.isOwn(t.clientId))); };

  // Taux d'achat : le réglage ; une session employé ne lit pas les réglages → dernier achat de dollars.
  NC.buyRate = function () {
    var g = appState.globalConfig, r = num(g && g.rates && g.rates.buy);
    if (r > 0) return r;
    var last = list(appState.usdPurchases).filter(function (u) { return num(u.rate) > 0; }).sort(function (a, b) { return String(a.date).localeCompare(String(b.date)) || num(a.createdAt) - num(b.createdAt); }).pop();
    return last ? num(last.rate) : 0;
  };

  NC.addAccount = function (name, page) {
    if (ro()) throw new Error('Session en lecture seule');
    var n = String(name || '').trim().slice(0, 80);
    if (!n) throw new Error('Donnez un nom au compte');
    if (list(appState.clients).some(function (c) { return String(c.name).toLowerCase() === n.toLowerCase(); })) throw new Error('Ce nom existe déjà dans les clients');
    var now = Date.now();
    var c = { id: X.uid('own'), name: n, phone: '', instagram: String(page || '').trim().slice(0, 200), ownAccount: true, totalSpent: 0, paid: 0, unpaid: 0, createdAt: now, updatedAt: now };
    (appState.clients || (appState.clients = [])).push(c);
    X.save();
    X.log('Compte à nous ajouté', n);
    return c;
  };

  // Historique des dépenses : sponsors terminés + jours déjà consommés des sponsors ouverts en cours (jamais les deux)
  NC.history = function () {
    var names = {}; NC.accounts().forEach(function (a) { names[a.id] = a.name; });
    var sales = list(appState.transactions), done = {};
    sales.forEach(function (t) { if (t.openSponsorId) done[t.openSponsorId] = 1; });
    var out = sales.filter(function (t) { return names[t.clientId] && t.status !== 'problem' && window.isOwnSale(t); }).map(function (t) {
      return { date: String(t.date || ''), id: t.clientId, name: names[t.clientId], usd: num(t.amount), dzd: num(t.amount) * X.txRate(t), open: false };
    });
    var open = {}; list(appState.openSponsors).forEach(function (s) { if (s.ownAccount && s.status !== 'closed' && !done[s.id]) open[s.id] = s; });
    list(appState.openSponsorDays).forEach(function (d) {
      var s = open[d.sponsorId];
      if (s && names[s.clientId]) out.push({ date: String(d.date), id: s.clientId, name: names[s.clientId], usd: num(d.usd), dzd: num(d.usd) * (num(s.buyRate) || NC.buyRate()), open: true });
    });
    return out.sort(function (a, b) { return b.date.localeCompare(a.date); });
  };
  function sum(l, k) { return l.reduce(function (s, e) { return s + e[k]; }, 0); }

  // Ce mois (du 1er à aujourd'hui) contre les MÊMES jours du mois dernier : comparaison juste en cours de mois
  NC.roi = function (today) {
    var y = +today.slice(0, 4), m = +today.slice(5, 7), day = +today.slice(8, 10), py = m === 1 ? y - 1 : y, pm = m === 1 ? 12 : m - 1;
    var pad = function (n) { return (n < 10 ? '0' : '') + n; };
    var last = new Date(Date.UTC(py, pm, 0)).getUTCDate();
    function period(yy, mm, to) {
      var from = yy + '-' + pad(mm) + '-01', end = yy + '-' + pad(mm) + '-' + pad(to);
      var pub = NC.history().filter(function (e) { return e.date >= from && e.date <= end; });
      var ventes = typeof window.getProfitSummaryYmd === 'function' ? num(window.getProfitSummaryYmd(from, end).revenue) : 0;
      var nouveaux = list(appState.clients).filter(function (c) {
        if (c.ownAccount || !num(c.createdAt)) return false;
        var d = new Date(c.createdAt), ymd = d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
        return ymd >= from && ymd <= end;
      }).length;
      var dzd = sum(pub, 'dzd');
      return { usd: sum(pub, 'usd'), dzd: dzd, ventes: ventes, nouveaux: nouveaux, parDa: dzd > 0 ? ventes / dzd : null };
    }
    return { now: period(y, m, day), prev: period(py, pm, Math.min(day, last)), day: day };
  };

  // ------------------------------------------------------------------ écran (fenêtre, ouverte depuis l'onglet Clients)
  // Les employés voient les dollars seulement : les DA et les ventes restent à l'administrateur.
  function bar(label, value, max, text, strong) {
    var w = max > 0 ? Math.max(value > 0 ? 3 : 0, Math.round(value / max * 100)) : 0;
    return '<div class="flex items-center gap-2 text-xs"><span class="text-gray-500" style="width:5.5rem">' + label + '</span>' +
      '<span class="flex-1 rounded-full bg-gray-100" style="height:10px;overflow:hidden"><span class="block rounded-full" style="height:10px;width:' + w + '%;background:' + (strong ? '#4f46e5' : '#9ca3af') + '"></span></span>' +
      '<span class="font-mono text-right text-gray-800" style="min-width:6.5rem">' + E(text) + '</span></div>';
  }
  function metric(title, now, prev, show) {
    var diff = prev > 0 ? Math.round((now - prev) / prev * 100) : null, max = Math.max(now, prev);
    return '<div class="space-y-1"><div class="flex justify-between text-sm"><span class="font-bold text-gray-800">' + title + '</span><span class="text-gray-500">' +
      (diff === null ? '' : (diff > 0 ? '+' : '') + diff + ' %') + '</span></div>' + bar('Ce mois', now, max, show(now), true) + bar('Mois dernier', prev, max, show(prev), false) + '</div>';
  }
  function roiHtml() {
    var r = NC.roi(X.today()), a = r.now, p = r.prev, x = function (v) { return (Math.round(v * 10) / 10).toLocaleString('fr-FR'); };
    var head = a.parDa === null ? '<div class="text-sm text-gray-600">Pas encore de pub ce mois.</div>' :
      '<div class="text-gray-800"><span class="text-3xl font-black">' + x(a.parDa) + ' DA</span> de ventes pour 1 DA de pub' +
      (p.parDa === null ? '' : '<div class="text-xs text-gray-500">Mois dernier : ' + x(p.parDa) + ' DA</div>') + '</div>';
    return '<section class="border rounded-2xl p-4 space-y-3"><h4 class="font-black text-gray-800">Retour sur investissement</h4>' + head +
      metric('Pub pour nous', a.dzd, p.dzd, X.fmt) + metric('Ventes aux clients', a.ventes, p.ventes, X.fmt) + metric('Nouveaux clients', a.nouveaux, p.nouveaux, String) +
      '<p class="text-xs text-gray-500">Du 1er au ' + r.day + ', comparé aux mêmes jours du mois dernier. C\'est une estimation : toutes les ventes ne viennent pas de la pub.</p></section>';
  }
  NC.html = function () {
    var emp = isEmployee(), inp = 'p-2 border rounded-lg bg-white text-gray-800', h = NC.history();
    var line = function (usd, dzd) { return X.usd(usd) + (emp ? '' : ' · ' + X.fmt(dzd)); };
    var cards = NC.accounts().map(function (a) {
      var l = h.filter(function (e) { return e.id === a.id; });
      return '<div class="flex justify-between gap-2 border-b py-2"><div><div class="font-bold text-gray-800">' + E(a.name) + '</div><div class="text-xs text-gray-500">' + E(a.instagram || '') + '</div></div>' +
        '<div class="text-right text-sm font-mono text-gray-800">' + E(line(sum(l, 'usd'), sum(l, 'dzd'))) + '<div class="text-[11px] text-gray-500">dépensé au total</div></div></div>';
    }).join('');
    var rows = h.slice(0, 50).map(function (e) {
      return '<div class="flex justify-between gap-2 border-b py-1 text-xs text-gray-700"><span>' + E(X.fmtDate(e.date)) + ' — ' + E(e.name) + (e.open ? ' (en cours)' : '') + '</span><span class="font-mono whitespace-nowrap">' + E(line(e.usd, e.dzd)) + '</span></div>';
    }).join('');
    return '<div class="bg-white rounded-3xl p-5 w-full max-w-xl space-y-4" style="max-height:90vh;overflow:auto">' +
      '<div class="flex justify-between items-center"><h3 class="text-xl font-black text-gray-800">Nos comptes à sponsoriser</h3><button type="button" onclick="ncClose()" class="px-3 py-1 border rounded-lg font-bold">Fermer</button></div>' +
      '<p class="text-xs text-gray-500">Ajoutez le compte ici, puis lancez un sponsor comme pour un client (à durée fixe ou ouvert). Le coût va dans les charges : pas de vente, pas de dette.</p>' +
      (ro() ? '' : '<div class="flex flex-wrap gap-2"><input id="ncName" type="text" maxlength="80" placeholder="Nom du compte" class="' + inp + ' flex-1"><input id="ncPage" type="text" maxlength="200" placeholder="Page Instagram / Facebook" class="' + inp + ' flex-1"><button type="button" onclick="ncAdd()" class="px-3 py-2 rounded-lg bg-green-600 text-white font-bold text-xs">Ajouter le compte</button></div>') +
      (cards ? '<div>' + cards + '</div>' : '<p class="text-center text-gray-400 py-4">Aucun compte pour le moment.</p>') +
      (emp || !cards ? '' : roiHtml()) +
      (rows ? '<section><h4 class="font-black text-gray-800 mb-1">Historique des dépenses</h4>' + rows + '</section>' : '') + '</div>';
  };
  function box() { return document.getElementById('ncModal'); }
  function redraw() { var m = box(); if (m) m.innerHTML = NC.html(); }
  function val(id) { var el = document.getElementById(id); return el ? el.value : ''; }
  window.ncOpen = function () {
    if (box()) return;
    var m = document.createElement('div'); m.id = 'ncModal';
    m.style.cssText = 'position:fixed;inset:0;z-index:9000;background:rgba(15,23,42,.6);display:flex;align-items:center;justify-content:center;padding:12px';
    document.body.appendChild(m); redraw();
  };
  window.ncClose = function () { var m = box(); if (m) m.remove(); };
  window.ncAdd = function () {
    if (busy) return; busy = true;
    try { NC.addAccount(val('ncName'), val('ncPage')); X.toast('Compte ajouté', 'success'); redraw(); } catch (e) { X.toast(String(e && e.message || e), 'error'); }
    finally { busy = false; }
  };

  document.addEventListener('ext:rendered', function (ev) {
    var c = document.getElementById('tabContentContainer');
    if (!ev.detail || ev.detail.tab !== 'clients' || !c || document.getElementById('ncOpenBtn')) return;
    c.insertAdjacentHTML('afterbegin', '<button type="button" id="ncOpenBtn" onclick="ncOpen()" class="px-4 py-3 rounded-2xl bg-indigo-600 text-white font-bold"><i class="fas fa-bullhorn mr-2"></i>Nos comptes à sponsoriser</button>');
  });
})();
