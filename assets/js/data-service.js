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
 * Sauvegarde Cloud (Firestore)
 * - Les collections (clients, ventes, to-do, paiements…) sont envoyées MÊME SI le document de réglages échoue :
 *   avant, un seul échec (document trop gros, accès refusé, session employé) bloquait toute la synchronisation.
 * - Une seule sauvegarde à la fois : les demandes qui arrivent pendant ce temps sont regroupées en une seule.
 * - En cas d'échec : message qui dit la vraie cause, nouvel essai automatique (20 s, puis au retour d'internet).
 */
var SETTINGS_DOC_MAX = 1000000; // Firestore refuse un document de plus de 1 Mio (1 048 576 octets)
var _saveRun = null, _saveAgain = false, _retryTimer = null, _lastErrToast = 0;

function _byteSize(o) {
  var s = JSON.stringify(o);
  try { return new TextEncoder().encode(s).length; } catch (e) { return s.length * 2; }
}

function _syncErrInfo(err) {
  var code = String((err && err.code) || '').replace(/^firestore\//, '');
  var msg = String((err && err.message) || err || '');
  if (code === 'settings-too-big') return { code: code, text: msg };
  if (code === 'permission-denied' || /insufficient permissions/i.test(msg)) return { code: 'permission-denied', text: 'accès refusé par les règles Firebase (compte non autorisé ou session expirée)' };
  if (code === 'resource-exhausted' || /quota/i.test(msg)) return { code: 'resource-exhausted', text: 'quota gratuit Firebase du jour épuisé — reprise automatique après la remise à zéro (vers 9 h)' };
  if (/exceeds the maximum|maximum size|too large/i.test(msg)) return { code: 'too-big', text: 'un élément dépasse la taille maximale Firestore (1 Mo)' };
  if (code === 'unavailable' || code === 'deadline-exceeded' || (typeof navigator !== 'undefined' && navigator.onLine === false)) return { code: 'offline', text: 'pas de connexion internet (réessai automatique)' };
  if (code === 'unauthenticated') return { code: code, text: 'session expirée : reconnectez-vous' };
  return { code: code || 'unknown', text: msg.slice(0, 120) || 'erreur inconnue' };
}

function _scheduleRetry() {
  if (_retryTimer) return;
  _retryTimer = setTimeout(function () { _retryTimer = null; if (appState.sync && appState.sync.pendingCloudSave) window.saveToCloud(); }, 20000);
}
if (typeof window !== 'undefined' && window.addEventListener) {
  window.addEventListener('online', function () { if (appState.sync && appState.sync.pendingCloudSave) window.saveToCloud(); });
}

// Document de réglages (globalConfig, dont toutes les données des modules ajoutés) : réduit le journal d'activité
// si besoin pour rester sous la limite de Firestore, sinon refuse avec la liste des parties les plus lourdes.
function _buildSettingsDoc() {
  var log = Array.isArray(appState.activityLog) ? appState.activityLog : [];
  var limits = [500, 200, 50], doc = null, size = 0; // jamais moins de 50 lignes de journal
  for (var i = 0; i < limits.length; i++) {
    doc = JSON.parse(JSON.stringify({
      globalConfig: appState.globalConfig || null,
      settings: appState.settings || null,
      manualBalances: appState.manualBalances || null,
      activityLog: log.slice(0, limits[i]),
      lastUpdated: appState.lastUpdated || Date.now()
    }));
    size = _byteSize({ data: doc });
    if (size <= SETTINGS_DOC_MAX) {
      if (i > 0) console.warn('Réglages cloud : journal d\'activité réduit à ' + limits[i] + ' lignes pour rester sous 1 Mo (' + Math.round(size / 1024) + ' Ko).');
      return { doc: doc, size: size };
    }
  }
  var parts = [], ext = (appState.globalConfig && appState.globalConfig.ext) || {};
  Object.keys(ext).forEach(function (k) { parts.push([k, _byteSize(ext[k] === undefined ? null : ext[k])]); });
  Object.keys(appState.globalConfig || {}).forEach(function (k) { if (k !== 'ext') parts.push(['globalConfig.' + k, _byteSize(appState.globalConfig[k] === undefined ? null : appState.globalConfig[k])]); });
  parts.sort(function (a, b) { return b[1] - a[1]; });
  var top = parts.slice(0, 3).map(function (p) { return p[0] + ' ' + Math.round(p[1] / 1024) + ' Ko'; }).join(', ');
  var e = new Error('réglages trop volumineux (' + Math.round(size / 1024) + ' Ko pour 1 024 Ko max) — plus lourds : ' + top);
  e.code = 'settings-too-big';
  throw e;
}

// Ligne « Dernière mise à jour » en haut de l'écran : état réel de la dernière synchronisation
function _showSyncLine() {
  try {
    var el = document.getElementById('globalLastUpdated');
    if (!el) return;
    var s = appState.sync || {};
    if (s.pendingCloudSave && s.lastError) {
      el.textContent = '⚠ Synchro incomplète : ' + s.lastError;
      el.title = s.lastError;
      el.style.color = '#dc2626';
    } else if (s.lastOkAt) {
      el.textContent = '✓ Synchronisé à ' + new Date(s.lastOkAt).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
      el.title = '';
      el.style.color = '';
    }
  } catch (e) {}
}

var SAVE_WATCHDOG_MS = 15000;
window.saveToCloud = function () {
  if (_saveRun) { _saveAgain = true; return _saveRun; }
  var finished = false;
  var watchdog = new Promise(function (resolve) {
    setTimeout(function () {
      if (finished) return resolve();
      if (!appState.sync) appState.sync = {};
      appState.sync.pendingCloudSave = true;
      appState.sync.lastError = 'en attente de Firebase (pas de réponse) — modifications gardées sur cet appareil';
      _showSyncLine(); _scheduleRetry();
      resolve();
    }, SAVE_WATCHDOG_MS);
  });
  var run = _saveToCloudOnce();
  run.then(function () { finished = true; }, function () { finished = true; });
  _saveRun = Promise.race([run, watchdog]).then(function () {
    _saveRun = null;
    if (_saveAgain) { _saveAgain = false; return window.saveToCloud(); }
  }, function () { _saveRun = null; });
  return _saveRun;
};

async function _saveToCloudOnce() {
  const uid = auth?.currentUser?.uid || appState?.adminUid;
  if (!uid) return;
  if (!appState.sync) appState.sync = { pendingCloudSave: false, pendingDeletions: [] };
  const db = firebase.firestore();
  const manual = !!window.isManualSave;
  window.isManualSave = false;
  const isEmployee = !!(appState.session && appState.session.type === 'employee');
  const errors = [];

  appState.lastUpdated = Date.now();

  // 1) Réglages : un échec ici est noté mais ne bloque plus le reste
  const settingsJob = (async () => {
    const built = _buildSettingsDoc();
    await db.collection('users').doc(uid).set({ data: built.doc }, { merge: true });
  })().catch(err => {
    const info = _syncErrInfo(err);
    // Un employé n'a pas toujours le droit d'écrire les réglages de l'admin : ce n'est pas une panne de synchro.
    if (isEmployee && info.code === 'permission-denied') { console.warn('Réglages non enregistrés (session employé) :', err && err.message); return; }
    console.error('Erreur sauvegarde réglages cloud:', err);
    errors.push({ part: 'réglages', info: info });
  });

  // 2) Collections (clients, ventes, paiements…), élément par élément
  const granularJob = syncGranularToCloud().then(r => {
    if (r && r.failed) errors.push({ part: r.failed + ' élément(s) (' + r.where + ')', info: _syncErrInfo(r.firstError) });
  }, err => { console.error('Erreur synchro des collections:', err); errors.push({ part: 'collections', info: _syncErrInfo(err) }); });

  await Promise.all([settingsJob, granularJob]);

  // 3) Suppressions en attente : on ne retire de la file QUE les suppressions réellement réussies
  if (Array.isArray(appState.sync.pendingDeletions) && appState.sync.pendingDeletions.length > 0) {
    const batch = appState.sync.pendingDeletions.slice();
    const results = await Promise.all(batch.map(del => {
      try {
        return db.collection(del.col).doc(del.id).delete()
          .then(() => ({ del, ok: true }))
          .catch(e => { console.error('Del Err', e); return { del, ok: false, e }; });
      } catch (e) { return Promise.resolve({ del, ok: false, e }); }
    }));
    const done = new Set(results.filter(r => r.ok).map(r => r.del.col + ':' + r.del.id));
    const bad = results.filter(r => !r.ok);
    bad.forEach(r => { r.del.tries = (r.del.tries || 0) + 1; });
    appState.sync.pendingDeletions = (appState.sync.pendingDeletions || []).filter(d =>
      !done.has(d.col + ':' + d.id) && (d.tries || 0) < 20);
    saveToLocalStorage();
    if (bad.length) errors.push({ part: bad.length + ' suppression(s)', info: _syncErrInfo(bad[0].e) });
  }

  appState.sync.pendingCloudSave = errors.length > 0;
  // une même cause n'est écrite qu'une fois : « réglages, 3 élément(s) (offers) : quota… »
  const byCause = [];
  errors.forEach(e => { const g = byCause.find(x => x.text === e.info.text); if (g) g.parts.push(e.part); else byCause.push({ text: e.info.text, parts: [e.part] }); });
  appState.sync.lastError = byCause.map(g => g.parts.join(', ') + ' : ' + g.text).join(' · ');
  if (!errors.length) appState.sync.lastOkAt = Date.now();
  if (typeof updateSyncIndicator === 'function') { try { updateSyncIndicator(); } catch (e) {} }
  _showSyncLine();

  if (errors.length) {
    // Problème de contenu ou de droits : réessayer ne sert à rien, on attend une modification ou une reconnexion.
    if (errors.some(e => e.info.code === 'offline' || e.info.code === 'resource-exhausted' || e.info.code === 'unknown')) _scheduleRetry();
    if (manual || Date.now() - _lastErrToast > 20000) {
      _lastErrToast = Date.now();
      showToast('Synchronisation incomplète — ' + appState.sync.lastError, 'error');
    }
  } else if (manual) {
    showToast('Sauvegarde Cloud réussie !', 'success');
  }
}

/**
 * Synchronisation granulaire (Delta) — chaque élément est envoyé séparément :
 * un élément refusé n'empêche plus les autres d'être enregistrés.
 */
function _stableStr(v) {
  if (Array.isArray(v)) return '[' + v.map(_stableStr).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + _stableStr(v[k])).join(',') + '}';
  return JSON.stringify(v === undefined ? null : v);
}

async function syncGranularToCloud() {
  const db = firebase.firestore();
  const uid = auth?.currentUser?.uid || appState?.adminUid;
  if (!uid) return { failed: 0 };

  const collections = ['clients', 'offers', 'transactions', 'todoTransactions', 'payments', 'usdPurchases', 'expenses', 'clientRequests', 'recurringExpenses', 'usdtExpenses', 'employees', 'adAccounts', 'products', 'employeePayments', 'employeePerformance'];

  const promises = [];
  let failed = 0, firstError = null;
  const where = new Set();
  const fail = (colName, item, e) => {
    failed++; where.add(colName);
    if (!firstError) firstError = e;
    console.error('Synchro refusée pour ' + colName + '/' + (item && item.id), e);
  };

  if (!window.lastCloudState) window.lastCloudState = {};

  collections.forEach(colName => {
    const items = appState[colName];
    const oldItems = window.lastCloudState[colName] || [];

    // Build quick lookup map for deep comparison (ordre des champs ignoré)
    const oldMap = {};
    oldItems.forEach(o => { if (o && o.id) oldMap[o.id] = _stableStr(o); });

    if (!Array.isArray(items)) return;
    items.forEach(item => {
      if (!item || typeof item !== 'object') return;
      try {
        if (!item.id) item.id = generateId();
        item.uid = uid;
        item.updatedAt = item.updatedAt || Date.now();

        const sanitizedItem = JSON.parse(JSON.stringify(item));
        const newStr = JSON.stringify(sanitizedItem);

        // Only write to Firebase if the document is new or different
        if (oldMap[item.id] === _stableStr(sanitizedItem)) return;
        promises.push(db.collection(colName).doc(String(item.id)).set(sanitizedItem, { merge: true }).then(() => {
          // Update local cloud clone to reflect the strict reality of the server
          if (!window.lastCloudState[colName]) window.lastCloudState[colName] = [];
          const existIdx = window.lastCloudState[colName].findIndex(x => x.id === item.id);
          if (existIdx > -1) window.lastCloudState[colName][existIdx] = JSON.parse(newStr);
          else window.lastCloudState[colName].push(JSON.parse(newStr));
        }, e => fail(colName, item, e)));
      } catch (e) {
        // identifiant invalide (ex. contient « / ») : on signale sans bloquer le reste
        fail(colName, item, e);
      }
    });
  });

  await Promise.all(promises);
  return { failed, firstError, where: Array.from(where).join(', ') };
}

/**
 * Chargement Cloud
 */
// Track unsubscribe functions
window.cloudListeners = [];

window.loadFromCloud = async function() {
  try {
    const uid = auth?.currentUser?.uid || appState?.adminUid;
    if (!uid) return;
    const db = firebase.firestore();
    
    // Cleanup previous listeners if any
    if (window.cloudListeners.length > 0) {
        window.cloudListeners.forEach(unsub => unsub());
        window.cloudListeners = [];
    }
    
    // Listen to user settings document
    const unsubSettings = db.collection('users').doc(uid).onSnapshot(doc => {
        if (doc.exists) {
            const cloudData = doc.data().data || {};
            Object.assign(appState, cloudData);
            normalizeAppState();
            if (typeof renderTables === 'function') renderTables();
        }
    }, err => _listenError('réglages', err));
    
    window.cloudListeners.push(unsubSettings);
    
    // Initiate granular listeners
    loadGranularFromCloud();
    
    showToast('Synchronisation Cloud en temps réel activée', 'success');
  } catch (err) {
    console.error('Erreur init cloud listeners:', err);
    showToast('Erreur de synchronisation Cloud', 'error');
  }
};

// Une écoute qui échoue (quota épuisé, accès refusé) s'arrête : on le dit clairement et on relance plus tard.
var _listenRetry = null, _listenToast = 0;
function _listenError(where, err) {
  console.error('Lecture cloud impossible (' + where + ') :', err);
  var info = _syncErrInfo(err);
  if (!appState.sync) appState.sync = {};
  appState.sync.pendingCloudSave = true;
  appState.sync.lastError = 'lecture ' + where + ' : ' + info.text;
  _showSyncLine();
  if (Date.now() - _listenToast > 20000) { _listenToast = Date.now(); showToast('Données non chargées — ' + info.text, 'error'); }
  if (!_listenRetry && info.code !== 'permission-denied') {
    _listenRetry = setTimeout(function () { _listenRetry = null; if (typeof window.loadFromCloud === 'function') window.loadFromCloud(); }, 5 * 60 * 1000);
  }
}

/**
 * Variables to prevent infinite loops during initial sync
 */
let initialLoadCount = 0;

function loadGranularFromCloud() {
  const db = firebase.firestore();
  const uid = auth?.currentUser?.uid || appState?.adminUid;
  if (!uid) return;

  const collections = ['clients', 'offers', 'transactions', 'todoTransactions', 'payments', 'usdPurchases', 'expenses', 'clientRequests', 'recurringExpenses', 'usdtExpenses', 'employees', 'adAccounts', 'products', 'employeePayments', 'employeePerformance'];
  const totalCollections = collections.length;
  initialLoadCount = 0;

  collections.forEach(colName => {
    const unsub = db.collection(colName).where('uid', '==', uid).onSnapshot(snapshot => {
      let data = snapshot.docs.map(d => d.data());
      // Sécurité : on ignore les documents dont l'identifiant contient des caractères dangereux
      if (typeof filterSafeDocs === 'function') data = filterSafeDocs(data, colName);
      // Un élément supprimé ici mais pas encore supprimé côté cloud ne doit pas réapparaître
      const pendingDel = (appState.sync && Array.isArray(appState.sync.pendingDeletions)) ? appState.sync.pendingDeletions.filter(d => d.col === colName) : [];
      if (pendingDel.length) data = data.filter(d => !pendingDel.some(x => x.id === d.id));
      appState[colName] = data;
      
      // Real-time Employee Session Validation
      if (colName === 'employees' && window.appState?.session?.type === 'employee') {
          const me = data.find(e => e.id === window.appState.session.employeeId);
          if (me) {
              if (me.active === false) {
                  showToast("Votre compte a été désactivé par l'administrateur.", 'error');
                  if (typeof logout === 'function') setTimeout(logout, 2000);
                  return;
              }
              if (me.permissions) {
                  window.appState.session.permissions = me.permissions;
                  if (typeof updateAuthUI === 'function') updateAuthUI(null);
              }
          }
      }
      
      // Update baseline cloud state to avoid redundant writes back to the server
      if (!window.lastCloudState) window.lastCloudState = {};
      window.lastCloudState[colName] = JSON.parse(JSON.stringify(data));
      
      initialLoadCount++;
      if (initialLoadCount >= totalCollections) {
          // Only render after everything is loaded initially, or on subsequent single-collection updates
          normalizeAppState();
          if (typeof renderTables === 'function') renderTables();
          if (typeof recalculateFinanceBalances === 'function') recalculateFinanceBalances();
      }
    }, err => _listenError(colName, err));
    
    window.cloudListeners.push(unsub);
  });
}

/**
 * Auto-sauvegarde déclenchée par les changements
 */
window.autoSave = function() {
  saveToLocalStorage();
  const uid = auth?.currentUser?.uid || appState?.adminUid;
  if (appState.settings?.autoSaveEnabled && uid) {
    saveToCloud();
  }
};
