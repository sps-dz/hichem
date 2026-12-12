// =====================================================================
//  STUDIO-SITE-SYNC.JS — les réservations du SITE CLIENT dans le CRM
//
//  Le site client (studio/web) enregistre ses demandes dans un AUTRE projet Firebase
//  (« sponsorhichem »), lisible seulement par l'équipe du studio. Ce module :
//   • ouvre une 2e connexion Firebase vers ce projet (application nommée « studio »),
//     avec le compte Google de l'équipe (bouton « Connecter le studio », une seule fois) ;
//   • écoute les demandes en direct et les montre dans « Rendez-vous studio »
//     (les créneaux restent en lecture seule ; dès l'acompte confirmé, le client et le reste à payer
//     entrent dans le CRM via studio-crm-link.js) ;
//   • ajoute les alertes dans la cloche : demandes en attente d'acompte, délai dépassé,
//     annulations par le client, autres services demandés ; plus un message à chaque nouvelle demande.
//  Limite : pas de serveur (forfait Spark) → les alertes n'arrivent que quand le CRM est ouvert.
// =====================================================================
(function () {
  'use strict';
  if (!window.Ext) return;
  var X = Ext, E = X.esc;

  // Configuration publique du projet du site (même valeur que studio/web/lib/firebase.js).
  var CFG = {
    apiKey: 'AIzaSyBIrjOoXsXqJh5_Dh2LrfFfT-132VFFW5I',
    authDomain: 'sponsorhichem.firebaseapp.com',
    projectId: 'sponsorhichem',
    storageBucket: 'sponsorhichem.firebasestorage.app',
    messagingSenderId: '499965988228',
    appId: '1:499965988228:web:21f6a573fd08767e5c61d1'
  };
  var ADMIN_URL = 'studio/web/admin/';
  var SERVICE = { studio: 'Location studio', product: 'Shooting produit', video: 'Vidéo', editing: 'Montage', ad: 'Production publicitaire' };

  // state : off (Firebase absent) | out (pas connecté) | loading | on | denied | error
  var st = { state: 'loading', user: null, orders: [], first: true, err: '', prev: {} };
  var app = null, auth = null, db = null, unsub = null;

  function num(v) { var n = Number(v); return isFinite(n) ? n : 0; }
  function ms(ts) { return ts && typeof ts.toMillis === 'function' ? ts.toMillis() : (ts && ts.seconds ? ts.seconds * 1000 : 0); }
  function code(id) { return String(id || '').slice(0, 6).toUpperCase(); }

  function init() {
    try {
      if (!window.firebase || typeof firebase.initializeApp !== 'function' || !firebase.auth || !firebase.firestore) { st.state = 'off'; return; }
      app = (firebase.apps || []).find(function (a) { return a.name === 'studio'; }) || firebase.initializeApp(CFG, 'studio');
      auth = app.auth(); db = app.firestore();
      auth.onAuthStateChanged(function (u) {
        st.user = u || null;
        if (unsub) { try { unsub(); } catch (e) {} unsub = null; }
        if (!u) { st.state = 'out'; st.orders = []; changed(); return; }
        st.state = 'loading'; st.first = true; changed();
        unsub = db.collection('orders').orderBy('createdAt', 'desc').limit(300).onSnapshot(onSnap, function (e) {
          st.state = e && e.code === 'permission-denied' ? 'denied' : 'error'; st.err = (e && e.message) || ''; st.orders = []; changed();
        });
      });
    } catch (e) { st.state = 'error'; st.err = e.message || String(e); }
  }

  function onSnap(snap) {
    var list = [];
    snap.forEach(function (d) { var o = d.data() || {}; o.id = d.id; list.push(o); });
    if (!st.first) {
      snap.docChanges().forEach(function (ch) {
        var o = ch.doc.data() || {}, who = (o.customer && o.customer.name) || 'Client', before = st.prev[ch.doc.id];
        if (ch.type === 'added' && o.status === 'pending') announce('Nouvelle demande sur le site', who + ' · ' + summary(o) + ' — en attente de l\'acompte');
        else if (ch.type === 'modified' && before && before !== o.status) {
          if (o.status === 'cancelled' && o.cancelledBy === 'client') announce('Demande annulée par le client', who + ' · ' + summary(o));
          else if (o.status === 'confirmed') X.toast('Réservation confirmée : ' + who + ' (' + summary(o) + ')', 'success');
        }
      });
    }
    st.prev = {}; list.forEach(function (o) { st.prev[o.id] = o.status; });
    st.orders = list; st.state = 'on'; st.first = false; changed();
    // clients et dettes du CRM (studio-crm-link.js)
    if (window.StudioCrm && typeof StudioCrm.reconcile === 'function') { try { StudioCrm.reconcile(list); } catch (e) { console.warn('[Studio site] CRM', e); } }
  }

  function announce(title, body) {
    X.toast(title + ' : ' + body, 'info');
    try { if (window.Notification && Notification.permission === 'granted') new Notification(title, { body: body, tag: 'studio-site' }); } catch (e) {}
  }

  // Rafraîchit la cloche ; redessine l'onglet studio seulement si personne n'est en train de taper.
  var _t = null;
  function changed() {
    clearTimeout(_t);
    _t = setTimeout(function () {
      if (typeof window.NotificationsRefresh === 'function') window.NotificationsRefresh();
      var a = document.activeElement, typing = a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName);
      if (window.appState && appState.currentTab === 'studio' && !typing) X.rerender();
    }, 300);
  }

  function pLines(o) { return (o.pricing && Array.isArray(o.pricing.lines)) ? o.pricing.lines : []; }
  function summary(o) {
    return pLines(o).map(function (l) { return l.booking ? 'studio ' + l.booking.date + ' ' + l.booking.start : (SERVICE[l.service] || l.label || 'service'); }).slice(0, 3).join(', ') || 'demande';
  }
  function holdExpired(o) { var h = ms(o.holdExpiresAt); return o.status === 'pending' && h > 0 && h < Date.now(); }

  // Lignes « Location studio » du site, au format des rendez-vous du CRM (lecture seule).
  function rows() {
    var out = [];
    st.orders.forEach(function (o) {
      if (o.status !== 'pending' && o.status !== 'confirmed' && o.status !== 'done') return;
      var dep = o.deposit && num(o.deposit.amount), firstDone = false;
      pLines(o).forEach(function (l, i) {
        var b = l.booking; if (l.service !== 'studio' || !b || !b.date || !b.start) return;
        var pays = [];
        if (dep && !firstDone) {
          pays.push({ amount: dep, date: '', account: 'baridimob' }); firstDone = true;
          // reste encaissé dans le CRM (studio-crm-link.js) : compté pour le « reste à encaisser » et les alertes
          (appState.payments || []).forEach(function (p) { if (p && p.studioOrderId === o.id) pays.push({ amount: num(p.amount), date: p.date || '', account: p.account || 'liquide', crm: true }); });
        }
        out.push({
          id: 'site_' + o.id + '_' + i, site: true, orderId: o.id, code: code(o.id), ref: o.ref || '',
          clientName: (o.customer && o.customer.name) || 'Client du site', phone: (o.customer && o.customer.phone) || '',
          date: b.date, start: b.start, durationMin: num(b.durationMinutes) || 60, kind: l.label || 'Location studio',
          price: l.price === null ? 0 : num(l.price), payments: pays,
          status: o.status === 'confirmed' ? 'confirme' : o.status === 'done' ? 'termine' : 'attente',
          expired: holdExpired(o), note: o.note || ''
        });
      });
    });
    return out;
  }

  // ------------------------------------------------------------------ bandeau dans « Rendez-vous studio »
  function banner() {
    var open = '<a href="' + ADMIN_URL + '" target="_blank" rel="noopener" class="px-3 py-1.5 rounded-xl bg-sky-600 text-white text-xs font-bold"><i class="fas fa-up-right-from-square mr-1"></i>Ouvrir Studio équipe</a>';
    var box = function (cls, icon, html, btns) { return '<div class="mb-4 p-3 rounded-2xl border ' + cls + ' flex flex-wrap items-center justify-between gap-2 text-xs"><div><i class="fas ' + icon + ' mr-1"></i>' + html + '</div><div class="flex flex-wrap gap-2">' + btns + '</div></div>'; };
    var connect = '<button type="button" onclick="studioSiteConnect()" class="px-3 py-1.5 rounded-xl bg-indigo-600 text-white text-xs font-bold"><i class="fab fa-google mr-1"></i>Connecter le studio</button>';
    if (st.state === 'off') return '';
    if (st.state === 'out') return box('bg-amber-50 border-amber-200 text-amber-800', 'fa-globe', '<b>Réservations du site non reliées.</b> Connectez-vous avec le compte Google de l\'équipe du studio pour voir ici les demandes du site et recevoir les alertes.' + (st.err ? '<br><span class="text-red-600">' + E(st.err) + '</span>' : ''), connect + open);
    if (st.state === 'denied') return box('bg-red-50 border-red-200 text-red-700', 'fa-lock', '<b>' + E((st.user && st.user.email) || '') + '</b> n\'est pas un membre actif de l\'équipe du studio. Ajoutez-le dans Studio équipe → Équipe, ou connectez un autre compte.', '<button type="button" onclick="studioSiteDisconnect()" class="px-3 py-1.5 rounded-xl bg-gray-200 text-gray-700 text-xs font-bold">Changer de compte</button>' + open);
    if (st.state === 'error') return box('bg-red-50 border-red-200 text-red-700', 'fa-triangle-exclamation', '<b>Lecture des réservations du site impossible.</b> ' + E(st.err), '<button type="button" onclick="studioSiteDisconnect()" class="px-3 py-1.5 rounded-xl bg-gray-200 text-gray-700 text-xs font-bold">Se reconnecter</button>' + open);
    if (st.state === 'loading') return box('bg-gray-50 border-gray-200 text-gray-600', 'fa-spinner fa-spin', 'Chargement des réservations du site…', open);
    var pend = st.orders.filter(function (o) { return o.status === 'pending'; });
    var notif = (window.Notification && Notification.permission === 'default') ? '<button type="button" onclick="studioSiteNotif()" class="px-3 py-1.5 rounded-xl bg-gray-100 text-gray-700 text-xs font-bold"><i class="fas fa-bell mr-1"></i>Activer les notifications</button>' : '';
    return box('bg-green-50 border-green-200 text-green-800', 'fa-globe', '<b>Site relié</b> (' + E((st.user && st.user.email) || '') + ') : les réservations du site apparaissent dans le planning avec l\'étiquette <b>Site</b>.' + (pend.length ? ' <b class="text-amber-700">' + pend.length + ' demande(s) en attente d\'acompte.</b>' : '') + '<br><span class="text-green-700/80">Confirmer un acompte ou annuler : dans Studio équipe. Dès l\'acompte confirmé, le client entre dans vos clients (badge Studio) et le reste à payer dans ses dettes ; encaissez le reste ici avec « Encaisser le reste ». L\'acompte reste compté dans Studio équipe, pas dans les caisses du CRM.</span>', notif + '<button type="button" onclick="studioSiteDisconnect()" class="px-3 py-1.5 rounded-xl bg-white border text-gray-600 text-xs font-bold">Déconnecter</button>' + open);
  }

  // Autres services (shooting, vidéo, montage, pub) : liste courte des demandes ouvertes.
  function otherCard() {
    var o = st.orders.filter(function (x) { return (x.status === 'pending' || x.status === 'confirmed') && pLines(x).some(function (l) { return l.service !== 'studio'; }); });
    if (!o.length) return '';
    return '<div class="mb-4 p-3 rounded-2xl border border-indigo-200 bg-indigo-50 dark:bg-gray-900 dark:border-indigo-800 text-xs"><div class="font-black text-indigo-800 dark:text-indigo-300 mb-2"><i class="fas fa-box-open mr-1"></i>Autres services demandés sur le site</div>' +
      o.slice(0, 8).map(function (x) {
        return '<div class="flex flex-wrap justify-between gap-2 py-1 border-t border-indigo-100 dark:border-gray-700"><span><b>' + E((x.customer && x.customer.name) || '') + '</b> · ' + E(pLines(x).filter(function (l) { return l.service !== 'studio'; }).map(function (l) { return l.label || SERVICE[l.service] || l.service; }).join(', ')) + '</span><span class="flex flex-wrap items-center gap-2">' + (x.status === 'pending' ? '<b class="text-amber-700">en attente d\'acompte</b>' : '<b class="text-green-700">confirmée</b>') + ' · n° ' + E(code(x.id)) + crmBox(x.id) + '</span></div>';
      }).join('') + '</div>';
  }

  // Reste à payer + bouton « Encaisser le reste » (studio-crm-link.js), si la demande est reliée au CRM.
  function crmBox(orderId) { try { return (window.StudioCrm && StudioCrm.orderBox(orderId)) || ''; } catch (e) { return ''; } }

  // Carte d'un rendez-vous du site.
  function row(b, payInfo, endHM, dayName) {
    var p = payInfo(b);
    var badge = b.status === 'confirme' ? '<span class="px-2 py-0.5 rounded-full text-[10px] font-black bg-indigo-100 text-indigo-700">Confirmé</span>'
      : b.status === 'termine' ? '<span class="px-2 py-0.5 rounded-full text-[10px] font-black bg-blue-100 text-blue-700">Terminé</span>'
      : b.expired ? '<span class="px-2 py-0.5 rounded-full text-[10px] font-black bg-red-100 text-red-700">Délai d\'acompte dépassé</span>'
      : '<span class="px-2 py-0.5 rounded-full text-[10px] font-black bg-amber-100 text-amber-700">En attente d\'acompte</span>';
    var wa = String(b.phone || '').replace(/\D/g, '');
    return '<div class="p-4 rounded-2xl border-2 border-sky-200 dark:border-sky-800 bg-sky-50/40 dark:bg-gray-800 mb-3">' +
      '<div class="flex flex-wrap items-start justify-between gap-2"><div><div class="font-black text-gray-800 dark:text-white"><span class="px-1.5 py-0.5 mr-1 rounded bg-sky-600 text-white text-[10px] align-middle">SITE</span>' + E(b.start) + ' – ' + E(endHM) + ' · ' + E(b.clientName) + '</div>' +
      '<div class="text-xs text-gray-500">' + E(dayName(b.date)) + ' · ' + E(b.kind) + ' · demande n° ' + E(b.code) + (b.ref ? ' · ' + E(b.ref) : '') + '</div></div><div>' + badge + '</div></div>' +
      '<div class="flex flex-wrap items-center gap-2 mt-2">' + (wa ? '<a href="https://wa.me/' + E(wa) + '" target="_blank" rel="noopener" class="px-2 py-1 rounded-lg bg-green-100 text-green-700 text-[11px] font-bold"><i class="fab fa-whatsapp mr-1"></i>' + E(b.phone) + '</a>' : '') +
      '<span class="text-xs text-gray-600 dark:text-gray-300">Prix ' + X.fmt(b.price) + ' · acompte reçu ' + X.fmt(p.paid) + (b.status !== 'attente' && p.rest > 0 && !crmBox(b.orderId) ? ' · <b class="text-red-600">reste ' + X.fmt(p.rest) + '</b>' : '') + '</span>' + crmBox(b.orderId) +
      '<a href="' + ADMIN_URL + '" target="_blank" rel="noopener" class="px-2 py-1 rounded-lg bg-sky-600 text-white text-[11px] font-bold">' + (b.status === 'attente' ? 'Confirmer l\'acompte dans Studio équipe' : 'Gérer dans Studio équipe') + '</a></div>' +
      (b.note ? '<div class="text-xs text-gray-500 mt-1">' + E(b.note) + '</div>' : '') + '</div>';
  }

  // ------------------------------------------------------------------ actions
  window.studioSiteConnect = function () {
    if (!auth) return X.toast('Firebase n\'est pas chargé', 'error');
    var pr = new firebase.auth.GoogleAuthProvider(); pr.setCustomParameters({ prompt: 'select_account' });
    st.err = '';
    auth.signInWithPopup(pr).catch(function (e) {
      var c = e && e.code;
      st.err = c === 'auth/unauthorized-domain' ? 'Ce site (' + location.hostname + ') n\'est pas autorisé : Console Firebase « sponsorhichem » → Authentication → Paramètres → Domaines autorisés → ajouter ' + location.hostname + '.'
        : c === 'auth/popup-blocked' ? 'La fenêtre de connexion a été bloquée : autorisez les fenêtres pop-up pour ce site.'
        : c === 'auth/popup-closed-by-user' || c === 'auth/cancelled-popup-request' ? '' : ((e && e.message) || 'Connexion impossible.');
      if (st.err) X.toast(st.err, 'error');
      changed();
    });
  };
  window.studioSiteDisconnect = function () { if (auth) auth.signOut(); };
  window.studioSiteNotif = function () {
    try { Notification.requestPermission().then(function () { X.rerender(); }); } catch (e) {}
  };

  // ------------------------------------------------------------------ cloche
  var _prev = window.GuardsAlerts;
  window.GuardsAlerts = function (add, admin) {
    if (typeof _prev === 'function') { try { _prev(add, admin); } catch (e) {} }
    try {
      if (st.state === 'out' && admin) add('info', 'fa-globe', 'Réservations du site non reliées au CRM', 'Rendez-vous studio → « Connecter le studio »', 'studio');
      if (st.state === 'denied') add('warn', 'fa-globe', 'Compte non autorisé pour les réservations du site', (st.user && st.user.email) || '', 'studio');
      if (st.state !== 'on') return;
      var name = function (o) { return (o.customer && o.customer.name) || ''; };
      var pend = st.orders.filter(function (o) { return o.status === 'pending' && !holdExpired(o); });
      if (pend.length) add('warn', 'fa-globe', pend.length + ' demande(s) du site en attente d\'acompte', pend.map(function (o) { return name(o) + ' (' + summary(o) + ')'; }).slice(0, 3).join(', '), 'studio', pend.length);
      var exp = st.orders.filter(holdExpired);
      if (exp.length) add('danger', 'fa-hourglass-end', exp.length + ' demande(s) du site : délai d\'acompte dépassé (créneau encore bloqué)', exp.map(name).slice(0, 3).join(', '), 'studio', exp.length);
      var week = Date.now() - 7 * 86400000;
      var canc = st.orders.filter(function (o) { return o.status === 'cancelled' && o.cancelledBy === 'client' && (ms(o.cancelledAt) > week || (o.deposit && !o.refund)); });
      if (canc.length) add('danger', 'fa-ban', canc.length + ' demande(s) annulée(s) par le client à traiter', canc.map(function (o) { return name(o) + (o.deposit && !o.refund ? ' (acompte à rembourser)' : ''); }).slice(0, 3).join(', '), 'studio', canc.length);
    } catch (e) { console.warn('[Studio site] alertes', e); }
  };

  window.StudioSite = { rows: rows, banner: banner, otherCard: otherCard, row: row, state: function () { return st.state; }, _st: st, _onSnap: onSnap };
  init();
})();
