// =====================================================================
//  CLÉS EMPLOYÉS — étape 2 de la fermeture des règles Firestore
//
//  But : donner à chaque employé une vraie identité Firebase (« clé »)
//  SANS RIEN CHANGER à sa connexion ni au fonctionnement du CRM.
//
//  • Après une connexion employé réussie (ancien système, inchangé), on crée
//    en arrière-plan son compte Firebase, sur une connexion Firebase SÉPARÉE
//    (application secondaire « staffKeys ») : la connexion principale du CRM
//    (`auth`, Firestore, synchro) n'est jamais touchée.
//  • Si quoi que ce soit échoue (réseau, quota, règles pas encore publiées),
//    rien n'est bloqué : on réessaiera à la prochaine connexion.
//  • L'employé s'enregistre dans `staffKeys/{uid}` avec approved=false ;
//    SEUL l'admin peut valider (onglet Système › Clés employés). Une clé non
//    validée ne donnera jamais accès à rien (étapes 3-4).
//  • Le mot de passe Firebase est dérivé (SHA-256 de « fbkey|id|mot de passe ») :
//    le vrai mot de passe ne sort pas, et il ne se déduit pas du hash stocké.
//  Coût : une fois par employé (1 création de compte, 1 lecture, 1 écriture).
// =====================================================================
(function () {
  'use strict';
  var COL = 'staffKeys';
  var DOMAIN = 'staff.sponsor-crm.app';
  var APP_NAME = 'staffKeys';
  var SK = window.StaffKeys = { status: {} };

  // ------------------------------------------------------------------ fonctions pures (testées)
  function safeId(id) { return String(id || '').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 60); }
  function emailOf(employeeId) { var s = safeId(employeeId); return s ? 'emp-' + s + '@' + DOMAIN : null; }
  async function derivePassword(employeeId, password) {
    var data = new TextEncoder().encode('fbkey|' + String(employeeId) + '|' + String(password));
    var d = await crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(d)).map(function (b) { return b.toString(16).padStart(2, '0'); }).join('');
  }
  var NOT_FOUND = ['auth/user-not-found', 'auth/invalid-credential', 'auth/invalid-login-credentials'];
  SK._test = { safeId: safeId, emailOf: emailOf, derivePassword: derivePassword };

  // ------------------------------------------------------------------ application Firebase secondaire
  function secondaryApp() {
    if (!window.firebase || typeof firebase.initializeApp !== 'function') return null;
    var cfg = (typeof firebaseConfig !== 'undefined') ? firebaseConfig : null;    // défini dans firebase-init.js
    if (!cfg) return null;
    return (firebase.apps || []).find(function (a) { return a.name === APP_NAME; }) || firebase.initializeApp(cfg, APP_NAME);
  }
  function localKey(empId) { return 'staffKey:' + safeId(empId); }

  // Crée / vérifie la clé d'un employé. Ne lance JAMAIS d'erreur vers l'appelant.
  SK.ensure = async function (emp, password) {
    var res = { ok: false, step: 'start' }, used = null;
    try {
      if (!emp || !emp.id || !password) return (res.step = 'skip', res);
      try { if (localStorage.getItem(localKey(emp.id))) return { ok: true, step: 'deja-fait' }; } catch (e) {}
      var app = secondaryApp(); if (!app) return (res.step = 'pas-de-firebase', res);
      var a = used = app.auth();
      try { await a.setPersistence(firebase.auth.Auth.Persistence.NONE); } catch (e) {}
      var email = emailOf(emp.id), pwd = await derivePassword(emp.id, password), cred;
      try {
        cred = await a.signInWithEmailAndPassword(email, pwd);
      } catch (e) {
        if (NOT_FOUND.indexOf(e && e.code) < 0) throw e;
        try { cred = await a.createUserWithEmailAndPassword(email, pwd); res.created = true; }
        catch (e2) {
          // Compte déjà existant avec un autre mot de passe (mot de passe employé changé) : l'admin régénérera.
          if (e2 && e2.code === 'auth/email-already-in-use') { res.step = 'mot-de-passe-change'; SK.status[emp.id] = res; return res; }
          throw e2;
        }
      }
      var uid = cred && cred.user && cred.user.uid; if (!uid) throw new Error('uid manquant');
      var ref = app.firestore().collection(COL).doc(uid);
      var snap = await ref.get();
      if (!snap.exists) {
        await ref.set({ employeeId: String(emp.id), login: String(emp.login || ''), name: String(emp.name || ''), createdAt: Date.now(), approved: false });
        res.registered = true;
      }
      try { localStorage.setItem(localKey(emp.id), uid); } catch (e) {}
      res.ok = true; res.step = 'ok'; res.uid = uid;
    } catch (e) {
      res.step = 'erreur'; res.error = String(e && (e.code || e.message) || e);
      console.warn('[Clés employés] réessai à la prochaine connexion :', res.error);
    } finally {
      try { if (used) await used.signOut(); } catch (e) {}                 // ne reste jamais connecté
    }
    if (emp && emp.id) SK.status[emp.id] = res;
    return res;
  };

  // ------------------------------------------------------------------ écran admin (Système › Clés employés)
  if (!window.Ext) return;
  var X = Ext, E = X.esc, J = X.js;
  var ui = { list: null, loading: false, error: null };
  function fdb() { try { return (typeof getDb === 'function' ? getDb() : null) || firebase.firestore(); } catch (e) { return null; } }
  function isAdminAuth() { try { return !!(window.auth && auth.currentUser) && (!appState.session || appState.session.type !== 'employee'); } catch (e) { return false; } }

  async function load() {
    var db = fdb(); if (!db || ui.loading) return;
    ui.loading = true; ui.error = null;
    try { var s = await db.collection(COL).get(); ui.list = s.docs.map(function (d) { return Object.assign({ uid: d.id }, d.data()); }); }
    catch (e) { ui.error = String(e && (e.code || e.message) || e); ui.list = ui.list || []; }
    ui.loading = false; X.rerender();
  }
  window.skReload = function () { ui.list = null; load(); };
  window.skApprove = async function (uid, ok) {
    var k = (ui.list || []).find(function (x) { return x.uid === uid; }); if (!k) return;
    var emp = (appState.employees || []).find(function (e) { return e.id === k.employeeId; });
    if (ok && !emp) { X.toast('Cette clé ne correspond à aucun employé du CRM : refusez-la.', 'error'); return; }
    if (!confirm(ok ? 'Valider la clé de ' + (emp.name || k.name) + ' ?' : 'Refuser et supprimer cette clé ?')) return;
    try {
      var ref = fdb().collection(COL).doc(uid);
      if (ok) await ref.update({ approved: true, approvedBy: X.actor(), approvedAt: Date.now() });
      else await ref.delete();
      X.log('Clés employés', (ok ? 'Validée : ' : 'Refusée : ') + (k.name || k.employeeId));
      X.toast(ok ? 'Clé validée' : 'Clé supprimée', 'success');
    } catch (e) { X.toast(String(e && (e.code || e.message) || e), 'error'); }
    window.skReload();
  };

  function render(c) {
    if (!isAdminAuth()) { c.innerHTML = X.card('Clés employés', 'fa-key', '<p class="text-gray-500">Réservé au compte administrateur.</p>'); return; }
    if (ui.list === null && !ui.loading) load();
    var keys = ui.list || [], emps = (appState.employees || []).filter(function (e) { return e && !e._deleted && e.active !== false; });
    var byEmp = {}; keys.forEach(function (k) { (byEmp[k.employeeId] = byEmp[k.employeeId] || []).push(k); });
    var rows = emps.map(function (e) {
      var ks = byEmp[e.id] || [], ok = ks.some(function (k) { return k.approved; }), wait = ks.filter(function (k) { return !k.approved; });
      var st = ok ? '<span class="text-green-600 font-bold"><i class="fas fa-check-circle mr-1"></i>Clé validée</span>'
        : wait.length ? '<span class="text-amber-600 font-bold"><i class="fas fa-hourglass-half mr-1"></i>À valider</span>'
        : '<span class="text-gray-400">Pas encore de clé (se crée à sa prochaine connexion)</span>';
      var act = wait.map(function (k) { return X.btn('Valider', "skApprove('" + J(k.uid) + "',true)", 'bg-green-600 text-white', 'fa-check') + ' ' + X.btn('Refuser', "skApprove('" + J(k.uid) + "',false)", 'bg-gray-100 text-gray-700', 'fa-times'); }).join(' ');
      return '<tr><td class="p-3 font-bold">' + E(e.name || '') + '</td><td class="p-3 text-gray-500">' + E(e.login || '') + '</td><td class="p-3">' + st + '</td><td class="p-3">' + act + '</td></tr>';
    }).join('');
    var orphans = keys.filter(function (k) { return !emps.some(function (e) { return e.id === k.employeeId; }); });
    var orphanHtml = orphans.length ? '<div class="mt-4 p-3 rounded-xl bg-red-50 text-red-700 text-sm"><b>Clés inconnues</b> (ne correspondent à aucun employé actif) : à refuser.<div class="mt-2 flex flex-wrap gap-2">' +
      orphans.map(function (k) { return '<span>' + E(k.name || k.login || k.uid) + ' ' + X.btn('Refuser', "skApprove('" + J(k.uid) + "',false)", 'bg-red-600 text-white', 'fa-trash') + '</span>'; }).join('') + '</div></div>' : '';
    var done = emps.filter(function (e) { return (byEmp[e.id] || []).some(function (k) { return k.approved; }); }).length;
    c.innerHTML = '<div class="mb-4"><h2 class="text-2xl font-bold text-gray-800 dark:text-white"><i class="fas fa-key text-indigo-600 mr-2"></i>Clés employés</h2>' +
      '<p class="text-xs text-gray-500 mt-1">Préparation de la sécurité de la base. Chaque employé reçoit sa clé automatiquement à sa prochaine connexion (rien ne change pour lui). Validez ici celles de vos employés. Pour l’instant, les clés ne changent encore rien aux accès.</p></div>' +
      (ui.error ? '<div class="p-3 mb-4 rounded-xl bg-amber-50 text-amber-800 text-sm">Lecture impossible : ' + E(ui.error) + ' (nouvelles règles Firestore publiées ?)</div>' : '') +
      X.card('Avancement : ' + done + ' / ' + emps.length + ' employé(s) avec clé validée', 'fa-user-shield',
        X.table([['Employé'], ['Identifiant'], ['Clé'], ['Action']], rows, { empty: 'Aucun employé actif' }) + orphanHtml,
        X.btn(ui.loading ? 'Chargement…' : 'Actualiser', 'skReload()', 'bg-gray-100 text-gray-700', 'fa-sync'));
  }

  X.registerTab('staffkeys', { nav: { group: 'systeme', groupLabel: 'Système', groupIcon: 'fa-cog', label: 'Clés employés', icon: 'fa-key' }, render: render });
  window.addEventListener('load', function () { setTimeout(function () { if (X.installTabs) X.installTabs(); }, 800); });
})();
