// =====================================================================
//  CLAUDE CHAT — assistant de l'admin et de l'équipe dans le CRM
//
//  • Visible seulement pour l'admin et les employés connectés (jamais pour l'espace client).
//  • À l'ouverture, le navigateur prépare un résumé des données du CRM, LIMITÉ aux onglets
//    auxquels la personne a accès (un employé sans « Frais » ne verra pas les frais, etc.).
//  • Accès au serveur : jeton Firebase pour l'admin, sinon « code équipe » donné par l'admin
//    (demandé une fois, gardé sur l'appareil).
//  Le serveur (dossier worker/) garde la clé Anthropic. Après son déploiement, coller son adresse ci-dessous.
// =====================================================================
(function () {
  'use strict';
  var CHAT_URL = '';   // ex. 'https://hichem-claude-chat.<compte>.workers.dev/chat'
  var CODE_KEY = 'hs_claude_team_code';
  var DAYS = 120;      // historique envoyé (ventes, paiements, frais)

  // Adresse fixée dans le code (pas dans les réglages Firestore, modifiables par n'importe qui tant que les règles sont ouvertes).
  function url() { return CHAT_URL; }
  function role() { try { return typeof getUserRole === 'function' ? getUserRole() : 'none'; } catch (e) { return 'none'; } }
  function staff() { var r = role(); return r === 'admin' || r === 'employee'; }
  function can(tab) { try { return role() === 'admin' || (typeof hasTabAccess === 'function' && hasTabAccess(tab)); } catch (e) { return false; } }
  function n(v) { var x = Number(v); return isFinite(x) ? x : 0; }
  function cell(v) { return String(v == null ? '' : v).replace(/[;\r\n]+/g, ' ').trim(); }
  function row(a) { return a.map(cell).join(';'); }
  function list(x) { return Array.isArray(x) ? x : []; }
  function today() { try { return getLocalDateString(); } catch (e) { return new Date().toISOString().slice(0, 10); } }
  function since(days) { var d = new Date(today() + 'T12:00:00'); d.setDate(d.getDate() - days); return d.toISOString().slice(0, 10); }
  function recent(arr, from) { return list(arr).filter(function (x) { return x && String(x.date || '') >= from; }).sort(function (a, b) { return String(b.date).localeCompare(String(a.date)); }); }
  function who() {
    try {
      if (role() === 'admin') return 'Admin (' + ((window.auth && auth.currentUser && auth.currentUser.email) || '') + ')';
      var s = appState.session || {}; return 'Employé : ' + (s.name || s.employeeName || s.login || '');
    } catch (e) { return ''; }
  }

  // ------------------------------------------------------------------ résumé des données (texte compact, format CSV « ; »)
  function buildContext() {
    var S = window.appState || {}, out = [], from = since(DAYS), month = today().slice(0, 7);
    out.push('Date du jour (Alger) : ' + today() + ' — ' + who());
    out.push('Onglets accessibles : ' + ['dashboard', 'clients', 'todo', 'history', 'transactions', 'paiements', 'expenses', 'achats', 'performance', 'opensponsors'].filter(can).join(', '));
    var clientName = {}; list(S.clients).forEach(function (c) { if (c) clientName[c.id] = c.name; });

    if (can('dashboard')) {
      var tx = list(S.transactions).filter(function (t) { return t && String(t.date || '').slice(0, 7) === month && t.status !== 'problem'; });
      var ca = tx.reduce(function (a, t) { return a + n(t.priceDzd); }, 0);
      var debts = list(S.clients).reduce(function (a, c) { return a + Math.max(0, n(c && c.unpaid)); }, 0);
      out.push('\n## Synthèse\nCA du mois ' + month + ' : ' + Math.round(ca) + ' DA (' + tx.length + ' ventes)\nDettes clients totales : ' + Math.round(debts) + ' DA\nNombre de clients : ' + list(S.clients).length);
      if (role() === 'admin' && S.balances) out.push('Soldes des caisses : ' + Object.keys(S.balances).map(function (k) { return k + ' = ' + Math.round(n(S.balances[k])); }).join(', '));
    }
    if (can('clients')) {
      var cl = list(S.clients).filter(Boolean).slice().sort(function (a, b) { return n(b.unpaid) - n(a.unpaid) || n(b.totalSpent) - n(a.totalSpent); }).slice(0, 400);
      out.push('\n## Clients (' + cl.length + ', triés par dette) : nom;réf;dette DA;total dépensé DA;source;notes');
      cl.forEach(function (c) { out.push(row([c.name, c.readableId || '', Math.round(n(c.unpaid)), Math.round(n(c.totalSpent)), c.source || '', String(c.notes || '').slice(0, 80)])); });
    }
    if (can('history') || can('transactions')) {
      var sales = recent(S.transactions, from).slice(0, 800);
      out.push('\n## Ventes des ' + DAYS + ' derniers jours (' + sales.length + ') : date;client;offre;prix DA;USD;payé;statut;lancé par');
      sales.forEach(function (t) { out.push(row([t.date, t.clientName || clientName[t.clientId] || '', t.offerName || '', Math.round(n(t.priceDzd)), n(t.amount), t.paid ? 'oui' : 'non', t.status || '', t.launchedByName || t.employeeName || ''])); });
    }
    if (can('todo')) {
      var todo = list(S.todoTransactions).filter(Boolean).slice(0, 200);
      if (todo.length) {
        out.push('\n## Tâches en cours (' + todo.length + ') : date;client;offre;prix DA;USD;employé');
        todo.forEach(function (t) { out.push(row([t.date, t.clientName || clientName[t.clientId] || '', t.offerName || '', Math.round(n(t.priceDzd)), n(t.amount), t.employeeName || t.launchedByName || ''])); });
      }
    }
    if (can('paiements')) {
      var pays = recent(S.payments, from).slice(0, 600);
      out.push('\n## Paiements reçus (' + DAYS + ' j, ' + pays.length + ') : date;client;montant DA;moyen;note');
      pays.forEach(function (p) { out.push(row([p.date, p.clientName || clientName[p.clientId] || '', Math.round(n(p.amount)), p.method || p.account || '', String(p.note || '').slice(0, 60)])); });
    }
    if (can('expenses')) {
      var exp = recent(S.expenses, from).slice(0, 400);
      out.push('\n## Frais (' + DAYS + ' j, ' + exp.length + ') : date;catégorie;caisse;montant DA;note');
      exp.forEach(function (x) { out.push(row([x.date, x.category || '', x.account || '', Math.round(n(x.amount)), String(x.note || '').slice(0, 60)])); });
    }
    if (can('achats')) {
      var usd = recent(S.usdPurchases, since(365)).slice(0, 200);
      out.push('\n## Achats USD (12 mois, ' + usd.length + ') : date;USD;taux;total DA;source');
      usd.forEach(function (u) { out.push(row([u.date, n(u.amount), n(u.rate), Math.round(n(u.totalDzd) || n(u.amount) * n(u.rate)), u.source || ''])); });
    }
    if (can('opensponsors') && list(S.openSponsors).length) {
      out.push('\n## Sponsors ouverts : client;plateforme;statut;début;fin;budget $/j;taux');
      list(S.openSponsors).forEach(function (s) { if (s) out.push(row([s.clientName || clientName[s.clientId] || '', s.platform || '', s.status || '', s.startDate || '', s.endDate || '', n(s.lastBudgetUsd) || '', n(s.rate)])); });
      var pend = list(S.openSponsorDays).filter(function (d) { return d && d.status !== 'confirme'; }).length;
      out.push('Jours de sponsor ouvert non confirmés : ' + pend);
    }
    if (role() === 'admin') {
      var emps = list(S.employees).filter(Boolean);
      if (emps.length) {
        out.push('\n## Équipe (' + emps.length + ') : nom;poste;salaire de base DA;actif');
        emps.forEach(function (e) { out.push(row([e.name, e.title || '', Math.round(n(e.salary)), e.active === false ? 'non' : 'oui'])); });
      }
    }
    return out.join('\n').slice(0, 150000);
  }

  // ------------------------------------------------------------------ accès au serveur
  async function headers() {
    var h = {};
    try {
      var u = window.auth && auth.currentUser;
      if (role() === 'admin' && u && !u.isAnonymous && u.getIdToken) h.Authorization = 'Bearer ' + await u.getIdToken();
    } catch (e) {}
    try { var c = localStorage.getItem(CODE_KEY); if (c) h['X-Team-Code'] = c; } catch (e) {}
    return h;
  }
  async function askCode() {
    var c = window.prompt('Code équipe de l\'assistant Claude (donné par l\'administrateur) :');
    if (!c) return false;
    try { localStorage.setItem(CODE_KEY, c.trim()); } catch (e) { return false; }
    return true;
  }

  // ------------------------------------------------------------------ affichage selon la connexion
  var widget = null;
  function sync() {
    var want = staff() && !!url();
    if (want && !widget && window.ClaudeChat) {
      widget = ClaudeChat.mount({
        url: url(), mode: 'team', autoDark: false, accent: '#4f46e5',
        button: 'Assistant', title: 'Assistant Claude', subtitle: 'Questions sur les données du CRM',
        welcome: 'Bonjour ! Je lis un **résumé des données du CRM** (selon vos accès) et je réponds à vos questions : dettes, ventes, rentabilité, relances…\n\nJe ne modifie rien : je vous dis où agir.',
        placeholder: 'Ex. : qui relancer ?',
        suggestions: role() === 'admin'
          ? ['Quels clients doivent le plus et depuis quand ?', 'Résume le CA et les dépenses de ce mois', 'Quelles offres rapportent le plus ?', 'Que dois-je faire en priorité aujourd\'hui ?']
          : ['Quels clients relancer aujourd\'hui ?', 'Quelles sont mes tâches en cours ?', 'Résume les ventes de la semaine'],
        note: 'Claude (IA) peut se tromper : vérifiez les chiffres importants dans le CRM.',
        getContext: buildContext, getHeaders: headers, onAuthError: askCode,
      });
    } else if (!want && widget) {
      try { widget.root.remove(); } catch (e) {}
      widget = null;
    }
  }
  setInterval(sync, 3000);
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', sync); else sync();

  window.ClaudeChatCRM = { buildContext: buildContext, sync: sync };
})();
