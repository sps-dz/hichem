// === DATA-SERVICE.JS ===

/**
 * Normalise l'état global de l'application
 */
window.normalizeAppState = function() {
  const currentUid = auth.currentUser ? auth.currentUser.uid : null;
  const now = Date.now();
  let changed = false;

  if (!appState.balances) {
    appState.balances = { liquide: 0, baridimob: 0, usdt: 0 };
    changed = true;
  }
  
  if (!appState.settings) {
    appState.settings = { storageMode: 'cloud', autoSaveEnabled: true };
    changed = true;
  }
  if (!appState.settings.storageMode) {
    appState.settings.storageMode = 'cloud';
    changed = true;
  }
  if (appState.settings.autoSaveEnabled === undefined) {
    appState.settings.autoSaveEnabled = true;
    changed = true;
  }
  
  if (!appState.sync) {
    appState.sync = { pendingCloudSave: false, retryDelayMs: 5000, itemSnapshots: {}, pendingDeletions: [] };
    changed = true;
  }

  const collections = ['clients', 'offers', 'transactions', 'todoTransactions', 'payments', 'usdPurchases', 'expenses', 'usdtExpenses', 'recurringExpenses', 'clientRequests', 'employees', 'adAccounts', 'products', 'employeePayments', 'employeePerformance'];
  
  // Initialiser performanceConfig si non existant
  if (!appState.performanceConfig) {
    appState.performanceConfig = {
      ratePerTask: 1700,
      fixedCosts: {
        salary: 40000,
        internet: 3000,
        pub: 20000,
        risque: 15000
      }
    };
    changed = true;
  }
  
  collections.forEach(col => {
    if (!Array.isArray(appState[col])) {
      appState[col] = [];
      changed = true;
    }
  });

  // Migration : pour les clients déjà en dette avant l'ajout du suivi
  // "Dettes & Relances", on initialise la date de début rétroactivement
  // afin qu'elle s'affiche correctement (le compteur "fois en dette",
  // lui, est toujours recalculé en direct à partir des transactions
  // réelles dans getClientDebtStats(), donc il n'a pas besoin de migration).
  if (Array.isArray(appState.clients)) {
    appState.clients.forEach(c => {
      if (!c || typeof c !== 'object') return;
      if (Number(c.unpaid || 0) > 0 && !c.debtStartDate) {
        c.debtStartDate = c.updatedAt ? getLocalDateString(new Date(c.updatedAt)) : getLocalDateString();
        changed = true;
      }
    });
  }

  if (Array.isArray(appState.offers)) {
    appState.offers.forEach(o => {
      if (!o || typeof o !== 'object') return;
      if (o.priceDzd == null && o.price != null) o.priceDzd = o.price;
      const p = Number(o.priceDzd || 0);
      o.priceDzd = Number.isFinite(p) ? p : 0;
      const c = Number(o.costPerUnit || 0);
      o.costPerUnit = Number.isFinite(c) ? c : 0;
      if (!o.name) o.name = 'Offre';
    });
  }

  if (changed) {
    saveToLocalStorage();
  }
};

/**
 * Sauvegarde locale (Session uniquement)
 */
window.saveToLocalStorage = function() {
  const sessionData = {
    session: appState.session || null,
    adminUid: appState.adminUid || null,
    // Suppressions pas encore confirmées par le cloud : conservées si l'onglet est fermé / coupure réseau
    pendingDeletions: (appState.sync && Array.isArray(appState.sync.pendingDeletions)) ? appState.sync.pendingDeletions : []
  };
  localStorage.setItem('hichemSponsorSession', JSON.stringify(sessionData));
};

/**
 * Chargement local (Session uniquement)
 */
window.loadFromLocalStorage = function() {
  try {
    const raw = localStorage.getItem('hichemSponsorSession');
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed.session) appState.session = parsed.session;
      if (parsed.adminUid) appState.adminUid = parsed.adminUid;
      if (Array.isArray(parsed.pendingDeletions) && parsed.pendingDeletions.length) {
        if (!appState.sync) appState.sync = {};
        if (!Array.isArray(appState.sync.pendingDeletions)) appState.sync.pendingDeletions = [];
        parsed.pendingDeletions.forEach(d => {
          if (d && d.col && d.id && !appState.sync.pendingDeletions.some(x => x.col === d.col && x.id === d.id)) appState.sync.pendingDeletions.push(d);
        });
      }
    }
  } catch(e) { console.error('Erreur lecture session locale', e); }
  
  // Suppression de l'ancienne version complète pour éviter les conflits ghost
  localStorage.removeItem('hichemSponsor');
};

/**
 * Synchronisation Cloud (Firestore) : le moteur est dans sync-core.js.
 */
function getSyncUid() {
  const user = (typeof auth !== 'undefined' && auth) ? auth.currentUser : null;
  return (user && user.uid) || (window.appState && appState.adminUid) || null;
}
let lastSyncToast = 0;
function syncToast(message, type) {
  if (Date.now() - lastSyncToast < 1500) return;
  lastSyncToast = Date.now();
  showToast(message, type);
}

/** Message à afficher dans le bandeau ; null si tout est envoyé. */
function syncMessage(st) {
  if (!window.CrmSync || !CrmSync.started()) return null;
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
  if (st.notStored) return { level: 'bad', text: 'La mémoire de ce navigateur est pleine : NE FERMEZ PAS cette page, des modifications ne sont pas encore envoyées.' };
  if (st.blocked) return { level: 'bad', action: true, text: st.blocked + ' modification(s) refusée(s) par le serveur, non enregistrée(s) en ligne. Cliquez ici.' };
  if (!st.ready) return { level: 'wait', text: offline ? 'Hors ligne : consultation seulement. Les modifications seront possibles au retour d\'Internet.' : 'Chargement des données… Les modifications sont bloquées pour l\'instant.' };
  if (st.pending) return { level: 'wait', text: st.pending + ' modification(s) gardée(s) sur cet appareil, pas encore envoyée(s)' + (offline || st.error ? '. Nouvel essai automatique.' : '…') };
  return null;
}
let syncBarTimer = null;
function showSyncStatus(st) {
  if (!appState.sync) appState.sync = {};
  appState.sync.pendingCloudSave = !!(st.pending || st.blocked);
  clearTimeout(syncBarTimer);
  // Un envoi normal prend moins d'une seconde : pas de bandeau qui clignote.
  syncBarTimer = setTimeout(() => drawSyncBar(CrmSync.info()), st.pending && !st.blocked && st.ready ? 1200 : 0);
}
function drawSyncBar(st) {
  const msg = syncMessage(st);
  let bar = document.getElementById('crmSyncBar');
  if (!msg) { if (bar) bar.remove(); return; }
  if (!bar) {
    bar = document.createElement('button');
    bar.id = 'crmSyncBar'; bar.type = 'button';
    bar.setAttribute('role', 'status');
    if (!document.body) return;
    document.body.appendChild(bar);
  }
  bar.textContent = msg.text;
  bar.style.cssText = 'position:fixed;left:12px;right:12px;bottom:12px;margin:0 auto;width:fit-content;z-index:9995;padding:10px 16px;border:0;border-radius:12px;'
    + 'font-size:13px;font-weight:700;line-height:1.35;text-align:center;color:#fff;box-shadow:0 8px 24px rgba(0,0,0,.25);'
    + 'background:' + (msg.level === 'bad' ? '#b91c1c' : '#374151') + ';cursor:' + (msg.action ? 'pointer' : 'default');
  bar.onclick = msg.action ? window.reviewBlockedChanges : null;
}
/** Modifications refusées par le serveur : réessayer, ou les abandonner. */
window.reviewBlockedChanges = async function() {
  if (confirm('Le serveur a refusé des modifications (droits insuffisants, par exemple). Elles sont gardées sur cet appareil.\n\nOK : réessayer maintenant.\nAnnuler : ne pas réessayer.')) {
    const st = await CrmSync.retryBlocked();
    if (!st.blocked) return showToast('Modifications envoyées', 'success');
  }
  const n = CrmSync.info().blocked;
  if (n && confirm('Toujours ' + n + ' modification(s) refusée(s).\n\nVoulez-vous les ABANDONNER définitivement ? Les modifications faites ensuite sur les mêmes éléments seront aussi abandonnées.\n\nAnnuler : les garder sur cet appareil (conseillé : prévenez l\'administrateur).')) {
    const dropped = CrmSync.discardBlocked();
    if (dropped) logActivity('Modifications refusées abandonnées', dropped + ' opération(s)');
  }
};

const SYNC_NAMES = { users: 'réglages, studio et paie', clients: 'clients', transactions: 'ventes', todoTransactions: 'tâches', payments: 'paiements', expenses: 'frais', employees: 'employés' };
Object.assign(CrmSync.hooks, {
  uid: getSyncUid,
  normalize: () => normalizeAppState(),
  status: showSyncStatus,
  render: () => {
    normalizeAppState();
    if (typeof recalculateFinanceBalances === 'function') recalculateFinanceBalances();
    if (typeof renderTables === 'function') renderTables();
  },
  ready: () => showToast('Données à jour : synchronisation activée', 'success'),
  refused: (cols) => showToast('Non enregistré : votre compte n\'a pas accès à : ' + cols.map(c => SYNC_NAMES[c] || c).join(', ') + '. La modification a été annulée.', 'error'),
  blocked: (code) => showToast(code === 'permission-denied'
    ? 'Modification refusée par le serveur (droits insuffisants). Elle reste sur cet appareil.'
    : 'Modification impossible à enregistrer en ligne (' + code + '). Elle reste sur cet appareil.', 'error'),
  storageFull: () => showToast('Mémoire du navigateur pleine : ne fermez pas cette page avant la fin de l\'envoi.', 'error'),
  readDenied: (col, admin) => {
    if (col !== 'users' || admin) syncToast('Accès refusé par le serveur : ' + (SYNC_NAMES[col] || col), 'error');
  },
  // Compte employé désactivé ou droits modifiés pendant la session
  collection: (colName, data) => {
    if (colName !== 'employees' || !appState.session || appState.session.type !== 'employee') return;
    const me = (data || []).find(e => e.id === appState.session.employeeId);
    if (!me) return;
    if (me.active === false) {
      showToast("Votre compte a été désactivé par l'administrateur.", 'error');
      if (typeof logout === 'function') setTimeout(logout, 2000);
      return;
    }
    if (me.permissions) {
      appState.session.permissions = me.permissions;
      if (typeof updateAuthUI === 'function') updateAuthUI(null);
    }
  }
});

/**
 * Sauvegarde : les changements sont d'abord gardés sur cet appareil, puis envoyés.
 * Ils ne quittent l'appareil qu'après confirmation du serveur.
 */
window.saveToCloud = async function(opts) {
  const manual = window.isManualSave;
  window.isManualSave = false;
  try {
    if (!getSyncUid()) return;
    if (CrmSync.locked()) {
      if (!CrmSync.started()) return;              // démarrage : rien n'est encore chargé
      CrmSync.rebuildAll();                        // ne jamais laisser croire que c'est enregistré
      syncToast('Non enregistré : les données ne sont pas encore chargées. Réessayez dans un instant.', 'error');
      return;
    }
    if (!CrmSync.started()) return;
    CrmSync.capture();                             // avant tout « await »
    saveToLocalStorage();
    if (opts && opts.localOnly) return;

    const st = manual ? await CrmSync.retryBlocked() : await CrmSync.flush();
    if (!manual) return;
    if (st.blocked) showToast('Certaines modifications ont été refusées par le serveur.', 'error');
    else if (st.pending) showToast('Pas encore envoyé : les modifications sont gardées sur cet appareil.', 'warning');
    else showToast('Sauvegarde Cloud réussie !', 'success');
  } catch (err) {
    console.error('Erreur sauvegarde cloud:', err);
    showToast('Erreur de sauvegarde : ne fermez pas cette page et prévenez l\'administrateur.', 'error');
  }
};

/**
 * Chargement Cloud (et suivi en direct)
 */
window.loadFromCloud = async function() {
  try {
    const uid = getSyncUid();
    if (!uid) return;
    const user = auth ? auth.currentUser : null;
    const session = appState.session || {};
    CrmSync.start({
      db: firebase.firestore(),
      uid,
      who: user ? 'auth-' + user.uid : 'emp-' + (session.employeeId || 'inconnu'),
      admin: typeof getUserRole === 'function' && getUserRole() === 'admin'
    });
  } catch (err) {
    console.error('Erreur init cloud listeners:', err);
    showToast('Erreur de synchronisation Cloud', 'error');
  }
};

/**
 * Auto-sauvegarde déclenchée par les changements
 */
window.autoSave = function() {
  saveToLocalStorage();
  // Sauvegarde automatique désactivée : le changement est quand même gardé sur l'appareil.
  if (getSyncUid()) return saveToCloud({ localOnly: !(appState.settings && appState.settings.autoSaveEnabled) });
};
