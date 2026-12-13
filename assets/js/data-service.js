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
    var reads = (typeof window.cloudReadsToday === 'function') ? window.cloudReadsToday() : 0;
    var readsTxt = 'Lectures Firebase aujourd\'hui sur cet appareil : ' + reads.toLocaleString('fr-FR') + ' (plan gratuit : 50 000 / jour pour tous les appareils)';
    if (s.pendingCloudSave && s.lastError && s.waitingForLoad && !/quota|refusé|volumineux|connexion/.test(s.lastError)) {
      el.textContent = '⏳ Chargement des données…';
      el.title = s.lastError + '\n' + readsTxt;
      el.style.color = '#d97706';
    } else if (s.pendingCloudSave && s.lastError) {
      el.textContent = '⚠ Synchro incomplète : ' + s.lastError;
      el.title = s.lastError + '\n' + readsTxt;
      el.style.color = '#dc2626';
    } else if (s.lastOkAt) {
      el.textContent = '✓ Synchronisé à ' + new Date(s.lastOkAt).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
      el.title = readsTxt;
      el.style.color = '';
    } else if (window.cloudReady && typeof SYNC_COLS !== 'undefined' && SYNC_COLS.every(function (c) { return window.cloudReady[c]; })) {
      el.textContent = '✓ Données à jour';
      el.title = readsTxt;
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
    if (r && r.waiting && r.waiting.length) { appState.sync.waitingForLoad = true; errors.push({ part: 'données', info: { code: 'loading', text: 'en attente du chargement depuis le cloud — enregistrement automatique ensuite' } }); }
  }, err => { console.error('Erreur synchro des collections:', err); errors.push({ part: 'collections', info: _syncErrInfo(err) }); });

  await Promise.all([settingsJob, granularJob]);

  // 3) Suppressions en attente : on ne retire de la file QUE les suppressions réellement réussies
  if (Array.isArray(appState.sync.pendingDeletions) && appState.sync.pendingDeletions.length > 0) {
    const batch = appState.sync.pendingDeletions.slice();
    const results = await Promise.all(batch.map(del => {
      try {
        const ref = db.collection(del.col).doc(del.id);
        // Collections suivies : marqueur de suppression (vu par les autres appareils sans tout relire)
        const job = SYNC_COLS.indexOf(del.col) > -1
          ? ref.update({ _deleted: true, deletedAt: Date.now(), _syncAt: _serverStamp() }).catch(e => { if (e && (e.code === 'not-found' || /not.?found|no document/i.test(e.message || ''))) return; throw e; })
          : ref.delete();
        return job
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
    if (errors.some(e => e.info.code !== 'loading') && (manual || Date.now() - _lastErrToast > 20000)) {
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

  const waiting = [];
  collections.forEach(colName => {
    const items = appState[colName];
    // Référence cloud pas encore chargée : écrire maintenant réécrirait tout (et écraserait le cloud avec une vieille copie).
    if (window.cloudReady && window.cloudReady[colName] !== true) { if (Array.isArray(items) && items.length) waiting.push(colName); return; }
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
        promises.push(db.collection(colName).doc(String(item.id)).set(Object.assign({}, sanitizedItem, { _syncAt: _serverStamp() }), { merge: true }).then(() => {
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
  return { failed, firstError, where: Array.from(where).join(', '), waiting };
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
 * Chargement économe en lectures Firebase (plan gratuit : 50 000 lectures / jour).
 *  - Chaque appareil garde une copie des collections (IndexedDB « crmSyncCache »).
 *  - À l'ouverture : la copie est affichée tout de suite, puis seuls les documents modifiés depuis
 *    (champ _syncAt, heure du serveur, posé à chaque écriture) sont téléchargés et écoutés en direct.
 *  - Rechargement complet seulement au premier passage sur l'appareil, puis une fois par semaine.
 *  - Une suppression laisse un marqueur « _deleted » (le document reste lisible par les anciennes versions).
 */
var SYNC_COLS = ['clients', 'offers', 'transactions', 'todoTransactions', 'payments', 'usdPurchases', 'expenses', 'clientRequests', 'recurringExpenses', 'usdtExpenses', 'employees', 'adAccounts', 'products', 'employeePayments', 'employeePerformance'];
var FULL_RELOAD_MS = 7 * 24 * 3600 * 1000;      // rechargement complet hebdomadaire (rattrape tout oubli)
var CURSOR_OVERLAP_MS = 5 * 60 * 1000;           // marge de sécurité sur l'heure de reprise
window.cloudReady = {};                          // collection -> true quand sa référence cloud est connue
var _colState = {}, _loadGen = 0, _cacheTimers = {};

function _tsMs(v) {
  if (!v) return 0;
  if (typeof v.toMillis === 'function') return v.toMillis();
  if (typeof v.seconds === 'number') return v.seconds * 1000 + Math.floor((v.nanoseconds || 0) / 1e6);
  return typeof v === 'number' ? v : 0;
}
function _serverStamp() {
  try { return firebase.firestore.FieldValue.serverTimestamp(); } catch (e) { return Date.now(); }
}

// Toute écriture dans une collection suivie reçoit l'heure du serveur, quel que soit le module qui écrit
// (ventes, studio, sponsor ouvert, espace client…) : les autres appareils la voient passer.
(function _stampWrites() {
  try {
    var FS = window.firebase && firebase.firestore;
    if (!FS || !FS.FieldValue) return;
    var tracked = {}; SYNC_COLS.forEach(function (c) { tracked[c] = 1; });
    function stamp(ref, d) {
      var col = null; try { col = ref && ref.parent && ref.parent.id; } catch (e) {}
      if (!tracked[col] || !d || typeof d !== 'object' || Array.isArray(d)) return d;
      var o = Object.assign({}, d); o._syncAt = FS.FieldValue.serverTimestamp(); return o;
    }
    var D = FS.DocumentReference && FS.DocumentReference.prototype;
    if (D && !D.__stamped) {
      var dSet = D.set, dUpd = D.update;
      D.set = function () { var a = Array.prototype.slice.call(arguments); a[0] = stamp(this, a[0]); return dSet.apply(this, a); };
      D.update = function () { var a = Array.prototype.slice.call(arguments); if (a.length === 1) a[0] = stamp(this, a[0]); return dUpd.apply(this, a); };
      D.__stamped = true;
    }
    ['Transaction', 'WriteBatch'].forEach(function (n) {
      var P = FS[n] && FS[n].prototype;
      if (!P || P.__stamped) return;
      var pSet = P.set, pUpd = P.update;
      P.set = function () { var a = Array.prototype.slice.call(arguments); a[1] = stamp(a[0], a[1]); return pSet.apply(this, a); };
      P.update = function () { var a = Array.prototype.slice.call(arguments); if (a.length === 2) a[1] = stamp(a[0], a[1]); return pUpd.apply(this, a); };
      P.__stamped = true;
    });
  } catch (e) { console.warn('Horodatage des écritures indisponible :', e); }
})();

// ---- Copie locale (IndexedDB) ----
var _idbP = null;
function _idb() {
  if (_idbP) return _idbP;
  _idbP = new Promise(function (res) {
    var done = false, fin = function (v) { if (!done) { done = true; res(v); } };
    setTimeout(function () { fin(null); }, 3000);
    try {
      if (!window.indexedDB) return fin(null);
      var rq = indexedDB.open('crmSyncCache', 1);
      rq.onupgradeneeded = function () { try { rq.result.createObjectStore('cols'); } catch (e) {} };
      rq.onsuccess = function () { fin(rq.result); };
      rq.onerror = function () { fin(null); };
      rq.onblocked = function () { fin(null); };
    } catch (e) { fin(null); }
  });
  return _idbP;
}
function _idbGet(key) {
  return _idb().then(function (db) {
    if (!db) return null;
    return new Promise(function (res) {
      try { var rq = db.transaction('cols', 'readonly').objectStore('cols').get(key); rq.onsuccess = function () { res(rq.result || null); }; rq.onerror = function () { res(null); }; } catch (e) { res(null); }
    });
  });
}
function _idbPut(key, val) {
  return _idb().then(function (db) {
    if (!db) return false;
    return new Promise(function (res) {
      try { var t = db.transaction('cols', 'readwrite'); t.objectStore('cols').put(val, key); t.oncomplete = function () { res(true); }; t.onerror = function () { res(false); }; } catch (e) { res(false); }
    });
  });
}
function _saveColCacheSoon(colName) {
  clearTimeout(_cacheTimers[colName]);
  _cacheTimers[colName] = setTimeout(function () {
    var st = _colState[colName]; if (!st) return;
    _idbPut(st.key, { v: 1, docs: st.docs, cursor: st.cursor, fullAt: st.fullAt });
  }, 1500);
}

// ---- Compteur de lectures Firebase (cet appareil, aujourd'hui) ----
function _countReads(n) {
  if (!n) return;
  try {
    var day = new Date().toISOString().slice(0, 10), o = JSON.parse(localStorage.getItem('crmCloudReads') || '{}');
    if (o.day !== day) o = { day: day, n: 0 };
    o.n += n; localStorage.setItem('crmCloudReads', JSON.stringify(o));
  } catch (e) {}
}
window.cloudReadsToday = function () {
  try { var o = JSON.parse(localStorage.getItem('crmCloudReads') || '{}'); return o.day === new Date().toISOString().slice(0, 10) ? o.n : 0; } catch (e) { return 0; }
};

function _ingest(st, id, d) {
  var ms = _tsMs(d && d._syncAt);
  if (ms > st.cursor) st.cursor = ms;
  var c = Object.assign({}, d); delete c._syncAt;
  st.docs[id] = c;
}

// Copie locale -> appState (mêmes traitements qu'avant : sécurité, suppressions en attente, session employé)
function _publishCol(colName, uid) {
  var st = _colState[colName]; if (!st) return;
  var data = Object.keys(st.docs).map(function (k) { return st.docs[k]; })
    .filter(function (d) { return d && !d._deleted && d.uid === uid; })
    .map(function (d) { return JSON.parse(JSON.stringify(d)); });
  if (typeof filterSafeDocs === 'function') data = filterSafeDocs(data, colName);
  var pendingDel = (appState.sync && Array.isArray(appState.sync.pendingDeletions)) ? appState.sync.pendingDeletions.filter(function (d) { return d.col === colName; }) : [];
  if (pendingDel.length) data = data.filter(function (d) { return !pendingDel.some(function (x) { return x.id === d.id; }); });
  appState[colName] = data;

  if (colName === 'employees' && window.appState && appState.session && appState.session.type === 'employee') {
    var me = data.find(function (e) { return e.id === appState.session.employeeId; });
    if (me) {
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
  }

  if (!window.lastCloudState) window.lastCloudState = {};
  window.lastCloudState[colName] = JSON.parse(JSON.stringify(data));
  var first = !window.cloudReady[colName];
  window.cloudReady[colName] = true;
  _renderSoon();
  // Une sauvegarde attendait que cette collection soit chargée : on la relance.
  if (first && appState.sync && appState.sync.waitingForLoad) { appState.sync.waitingForLoad = false; setTimeout(function () { if (typeof window.saveToCloud === 'function') window.saveToCloud(); }, 500); }
}

var _renderTimer = null;
function _renderSoon() {
  clearTimeout(_renderTimer);
  _renderTimer = setTimeout(function () {
    if (!SYNC_COLS.every(function (c) { return window.cloudReady[c]; })) return; // premier affichage quand tout est là
    normalizeAppState();
    if (typeof renderTables === 'function') renderTables();
    if (typeof recalculateFinanceBalances === 'function') recalculateFinanceBalances();
    _showSyncLine();
  }, 60);
}

async function _startCol(colName, uid, db, gen) {
  var key = uid + ':' + colName;
  var cache = await _idbGet(key);
  if (gen !== _loadGen) return;
  var st = _colState[colName] = { key: key, docs: {}, cursor: 0, fullAt: 0 };
  var useCache = !!(cache && cache.v === 1 && cache.docs && (Date.now() - (cache.fullAt || 0)) < FULL_RELOAD_MS);
  if (useCache) {
    st.docs = cache.docs; st.cursor = cache.cursor || 0; st.fullAt = cache.fullAt;
    _publishCol(colName, uid);
  } else {
    var snap;
    try { snap = await db.collection(colName).where('uid', '==', uid).get(); }
    catch (err) { if (gen === _loadGen) _listenError(colName, err); return; }
    if (gen !== _loadGen) return;
    _countReads(snap.metadata && snap.metadata.fromCache ? 0 : snap.size);
    snap.docs.forEach(function (d) { _ingest(st, d.id, d.data()); });
    st.fullAt = Date.now();
    _publishCol(colName, uid);
    _saveColCacheSoon(colName);
  }
  var since = Math.max(0, st.cursor - CURSOR_OVERLAP_MS);
  var sinceTs = (firebase.firestore.Timestamp && firebase.firestore.Timestamp.fromMillis) ? firebase.firestore.Timestamp.fromMillis(since) : since;
  var unsub = db.collection(colName).where('_syncAt', '>', sinceTs).onSnapshot(function (snap) {
    if (gen !== _loadGen) return;
    var changes = snap.docChanges();
    if (!(snap.metadata && snap.metadata.fromCache)) _countReads(changes.length);
    var touched = false;
    changes.forEach(function (ch) {
      if (ch.type === 'removed') return; // un document ne sort de cette requête que s'il est effacé pour de bon : rattrapé au rechargement hebdomadaire
      var d = ch.doc.data();
      if (!d || d.uid !== uid) return;
      _ingest(st, ch.doc.id, d); touched = true;
    });
    if (touched) { _publishCol(colName, uid); _saveColCacheSoon(colName); }
  }, function (err) { _listenError(colName, err); });
  window.cloudListeners.push(unsub);
}

function loadGranularFromCloud() {
  var db = firebase.firestore();
  var uid = auth?.currentUser?.uid || appState?.adminUid;
  if (!uid) return;
  var gen = ++_loadGen;
  window.cloudListeners.push(function () { if (_loadGen === gen) _loadGen++; }); // arrêt propre si on recharge
  SYNC_COLS.forEach(function (c) { window.cloudReady[c] = false; });
  SYNC_COLS.forEach(function (colName) { _startCol(colName, uid, db, gen); });
}

// Tout retélécharger depuis Firebase sur cet appareil (dépannage) : coûte une lecture par document.
window.forceFullCloudReload = async function () {
  var uid = auth?.currentUser?.uid || appState?.adminUid;
  if (!uid) return;
  await Promise.all(SYNC_COLS.map(function (c) { return _idbPut(uid + ':' + c, null); }));
  if (typeof window.loadFromCloud === 'function') await window.loadFromCloud();
  showToast('Rechargement complet depuis le cloud lancé', 'info');
};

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
