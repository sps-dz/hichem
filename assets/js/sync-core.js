// =====================================================================
//  SYNC-CORE.JS — moteur de synchronisation du CRM (chargé avant data-service.js)
//
//  Principes (aucun changement de format des données, aucune migration) :
//   1. On n'écrit RIEN tant que le serveur n'a pas envoyé les réglages et chaque collection.
//   2. Chaque sauvegarde ne contient que ce qui a changé (un « patch »). Elle est d'abord gardée
//      dans ce navigateur (journal), puis retirée seulement après confirmation du serveur.
//   3. L'envoi se fait dans une transaction qui relit la version en ligne et y applique le patch :
//      les changements des autres appareils sont conservés, et une clé supprimée l'est vraiment.
//   4. Une opération est appliquée en entier ou pas du tout. Le marqueur `_sync` écrit dans les
//      documents évite de l'appliquer deux fois si la réponse du serveur s'est perdue.
//   5. Le journal est séparé par compte ET par personne : l'admin n'envoie jamais à sa place
//      une opération refusée à un employé.
//
//  Conflits : un élément supprimé ailleurs n'est pas recréé par une simple modification (sauf un
//  élément d'une liste des réglages, par exemple un rendez-vous qui vient de recevoir un versement) ;
//  les soldes (dette, solde d'un compte pub) s'additionnent ; pour le reste,
//  la dernière saisie envoyée gagne, champ par champ.
// =====================================================================
(function (root) {
  'use strict';

  var COLS = ['clients', 'offers', 'transactions', 'todoTransactions', 'payments', 'usdPurchases', 'expenses', 'clientRequests',
    'recurringExpenses', 'usdtExpenses', 'employees', 'adAccounts', 'products', 'employeePayments', 'employeePerformance'];
  var SETTINGS = ['globalConfig', 'settings', 'manualBalances', 'activityLog'];
  // (totalSpent n'y est pas : il est recalculé à partir des ventes)
  var SUMS = { clients: ['unpaid'], adAccounts: ['balance'] };
  var LOG_MAX = 500, MAX_CHANGES = 200, PREFIX = 'hsSyncOp:';

  // ------------------------------------------------------------------ comparer, différence, application
  function json(v) { return v === undefined ? undefined : JSON.parse(JSON.stringify(v)); }
  function isObj(v) { return !!v && typeof v === 'object' && !Array.isArray(v) && typeof v.toDate !== 'function'; }
  function stable(v) {
    if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
    if (v && typeof v === 'object') return '{' + Object.keys(v).filter(function (k) { return v[k] !== undefined; }).sort().map(function (k) { return JSON.stringify(k) + ':' + stable(v[k]); }).join(',') + '}';
    return v === undefined ? 'undefined' : JSON.stringify(v);
  }
  function eq(a, b) { return a === b || stable(a) === stable(b); }
  function has(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }
  function byId(list) { var m = new Map(); list.forEach(function (x) { m.set(String(x.id), x); }); return m; }
  function withIds(list) { return Array.isArray(list) && list.every(function (x) { return isObj(x) && x.id !== undefined && x.id !== null; }) && byId(list).size === list.length; }
  function put(o, k, v) { Object.defineProperty(o, k, { value: v, enumerable: true, configurable: true, writable: true }); }

  /** Différence entre l'état de départ et l'état local ; undefined si rien n'a changé. */
  function diff(base, local) {
    if (eq(base, local)) return undefined;
    if (isObj(base) && isObj(local)) {
      var o = {};
      Object.keys(Object.assign({}, base, local)).forEach(function (k) {
        var p = diff(has(base, k) ? base[k] : undefined, has(local, k) ? local[k] : undefined);
        if (p) put(o, k, p);
      });
      var node = { o: o }, s = JSON.stringify(local);
      if (s.length < 4000) node.full = json(local);
      return node;
    }
    if (Array.isArray(base) && withIds(base) && withIds(local)) {
      var B = byId(base), L = byId(local), items = [], seen = false;
      local.forEach(function (x) {
        var old = B.get(String(x.id));
        if (old) { seen = true; var p = diff(old, x); if (p) items.push({ id: String(x.id), p: p, full: json(x) }); }
        else items.push({ id: String(x.id), add: json(x), head: !seen && base.length > 0 });
      });
      base.forEach(function (x) { if (!L.has(String(x.id))) items.push({ id: String(x.id), was: json(x) }); });
      return items.length ? { a: items } : undefined;       // seul l'ordre a changé : rien à envoyer
    }
    var leaf = {};
    if (base !== undefined) leaf.b = json(base);
    if (local !== undefined) leaf.l = json(local);
    return leaf;
  }

  function mergeLeaf(b, l, r, sum) {
    if (sum && typeof l === 'number' && typeof r === 'number' && (typeof b === 'number')) return Math.round((r + l - b) * 100) / 100;
    if (eq(r, b)) return l;
    if (l === undefined) return r;                           // supprimé ici mais modifié ailleurs : on garde
    if (r === undefined || eq(l, r)) return l;
    if (isObj(l) && isObj(r)) return apply(diff({}, l), r);
    if (Array.isArray(l) && Array.isArray(r)) {
      var base = Array.isArray(b) ? b : [];
      if (withIds(l) && withIds(r) && withIds(base)) return apply(diff(base, l), r);
      var key = function (x) { return stable(x); }, kb = base.map(key), kl = l.map(key), kr = r.map(key);
      var simple = l.concat(r).every(function (x) { return x === null || typeof x !== 'object'; });
      var appended = kb.every(function (k) { return kl.indexOf(k) >= 0 && kr.indexOf(k) >= 0; });
      if (simple || appended) {
        return r.filter(function (x, i) { return !(kb.indexOf(kr[i]) >= 0 && kl.indexOf(kr[i]) < 0); })
          .concat(l.filter(function (x, i) { return kb.indexOf(kl[i]) < 0 && kr.indexOf(kl[i]) < 0; }));
      }
    }
    return l;
  }

  /** Applique une différence sur la version en ligne `remote`, sans la modifier. */
  function apply(patch, remote, sums) {
    if (!patch) return remote;
    if (patch.o) {
      if (!isObj(remote)) {
        if (patch.full) return json(patch.full);
        remote = {};
      }
      var out = Object.assign({}, remote);
      Object.keys(patch.o).forEach(function (k) {
        var sub = patch.o[k], cur = has(remote, k) ? remote[k] : undefined;
        var v = (sums && sums.indexOf(k) >= 0 && !sub.o && !sub.a) ? mergeLeaf(sub.b, sub.l, cur, true) : apply(sub, cur);
        if (v === undefined) delete out[k]; else put(out, k, v);
      });
      return out;
    }
    if (patch.a) {
      var list = Array.isArray(remote) ? remote.slice() : [], head = [];
      patch.a.forEach(function (it) {
        var i = list.findIndex(function (x) { return x && String(x.id) === it.id; });
        if (it.add) {
          if (i >= 0) list[i] = apply(diff({}, it.add), list[i]);
          else if (it.head) head.push(json(it.add));
          else list.push(json(it.add));
        } else if (it.p) {
          if (i >= 0) list[i] = apply(it.p, list[i]); else list.push(json(it.full));
        } else if (i >= 0 && eq(list[i], it.was)) list.splice(i, 1);
      });
      return head.concat(list);
    }
    return mergeLeaf(patch.b, patch.l, remote);
  }

  /** Vrai si la différence contient autre chose que des listes vides créées à l'affichage. */
  function meaningful(p, key) {
    if (!p) return false;
    if (p.o) return Object.keys(p.o).some(function (k) { return meaningful(p.o[k], k); });
    if (p.a) return p.a.length > 0;
    if (key === 'legacyBuyRate') return false;
    if (p.b === undefined && p.l && typeof p.l === 'object' && !Object.keys(p.l).length) return false;
    return true;
  }

  function stripDoc(d) { if (!d) return undefined; var o = Object.assign({}, d); delete o._sync; return o; }
  function fixClient(c) {
    if (!c) return c;
    var due = Number(c.unpaid || 0);
    if (due <= 0 && c.debtStartDate) c = Object.assign({}, c, { debtStartDate: null });
    return c;
  }

  /** Résultat d'un changement sur un document (cur = version actuelle sans marqueur, ou undefined). */
  function changeDoc(c, cur, op) {
    if (c.del) return undefined;
    if (c.add) return cur === undefined ? json(c.add) : apply(diff({}, c.add), cur);
    if (cur === undefined) return undefined;                 // supprimé sur un autre appareil
    var sums = op.sum ? SUMS[c.col] : null, next = apply(c.p, cur, sums);
    if (c.col === 'clients' && sums) {
      next = fixClient(next);
      if (Number(next.unpaid || 0) > 0 && !next.debtStartDate && cur.debtStartDate) next = Object.assign({}, next, { debtStartDate: cur.debtStartDate });
    }
    return next;
  }

  // ------------------------------------------------------------------ moteur
  var E = null, off = false, lastSeq = 0;
  var hooks = {};                                            // renseignés par data-service.js
  function call(name) { if (hooks[name]) return hooks[name].apply(null, Array.prototype.slice.call(arguments, 1)); }
  function changed() { if (E) call('status', info()); }
  function store() { try { return root.localStorage; } catch (e) { return null; } }
  /** Identifiant fixe de cet appareil pour cette personne (sert au marqueur `_sync`). */
  function writerId(who) {
    var id = '';
    try { id = store().getItem('hsSyncDevice') || ''; } catch (e) {}
    if (!id) { id = Math.random().toString(36).slice(2, 12); try { store().setItem('hsSyncDevice', id); } catch (e) {} }
    return id + ':' + who;
  }
  function prefix(e) { return PREFIX + e.uid + ':' + e.who + ':'; }
  function newId() { lastSeq = Math.max(Date.now(), lastSeq + 1); return String(lastSeq).padStart(15, '0') + '-' + Math.random().toString(36).slice(2, 8); }

  function readOps(e) {
    var s = store(), out = [], p = prefix(e);
    if (!s) return out;
    for (var i = 0; i < s.length; i++) {
      var k = s.key(i);
      if (k && k.indexOf(p) === 0) { try { var op = JSON.parse(s.getItem(k)); if (op && op.id && Array.isArray(op.changes)) out.push(op); } catch (err) { console.error('Journal illisible', k); } }
    }
    return out.sort(function (a, b) { return a.id < b.id ? -1 : 1; });
  }
  function writeOp(e, op) {
    try {
      var clean = Object.assign({}, op); delete clean.mem;
      store().setItem(prefix(e) + op.id, JSON.stringify(clean)); delete op.mem; return true;
    } catch (err) { op.mem = true; console.error('Journal local plein', err); return false; }
  }
  function dropOp(e, op) {
    e.ops = e.ops.filter(function (x) { return x.id !== op.id; });
    try { store().removeItem(prefix(e) + op.id); } catch (err) {}
  }
  /** Relit le journal : un autre onglet a pu ajouter ou envoyer des opérations. */
  function reloadOps(e) {
    e.group = null;                                          // une opération relue pour l'envoi ne change plus
    var mem = e.ops.filter(function (o) { return o.mem; });
    e.ops = readOps(e).concat(mem).sort(function (a, b) { return a.id < b.id ? -1 : 1; });
  }

  function settled(s) { return s === 'server' || s === 'denied'; }
  function isReady(e) {
    return !!e && (e.status.users === 'server' || (e.status.users === 'denied' && !e.admin)) && COLS.every(function (c) { return settled(e.status[c]); });
  }
  function info() {
    var ops = E ? E.ops : [];
    return {
      ready: isReady(E), started: !!E, pending: ops.filter(function (o) { return !o.blocked; }).length,
      blocked: ops.filter(function (o) { return o.blocked; }).length, notStored: ops.some(function (o) { return o.mem; }),
      denied: E ? COLS.filter(function (c) { return E.status[c] === 'denied'; }) : [], error: E ? E.error : ''
    };
  }

  function pickSettings(state) {
    var out = {};
    SETTINGS.forEach(function (k) { if (state[k] !== undefined) out[k] = json(k === 'activityLog' ? (state[k] || []).slice(0, LOG_MAX) : state[k]); });
    return out;
  }
  function applied(doc, op) { return !!(doc && doc._sync && doc._sync[op.w] === op.id); }

  function rebuildCol(e, col) {
    var state = root.appState, raw = e.cloud[col];
    if (!raw) return;
    e.group = null;
    var cur = new Map();
    raw.forEach(function (d, id) { if (!d.movedTo) cur.set(id, stripDoc(d)); });
    e.ops.forEach(function (op) {
      op.changes.forEach(function (c) {
        if (c.col !== col || applied(raw.get(c.id), op)) return;
        var v = changeDoc(c, cur.get(c.id), op);
        if (v === undefined) cur.delete(c.id); else cur.set(c.id, v);
      });
    });
    var list = [], shadow = new Map();
    var gone = ((state.sync && state.sync.pendingDeletions) || []).filter(function (d) { return d.col === col; }).map(function (d) { return d.id; });
    cur.forEach(function (d, id) { var s = JSON.stringify(d); shadow.set(id, s); if (gone.indexOf(id) < 0) list.push(JSON.parse(s)); });
    e.shadow[col] = shadow;
    state[col] = list;
  }
  function rebuildSettings(e) {
    e.group = null;
    if (e.status.users === 'denied') { if (e.shadowSettings) Object.assign(root.appState, json(e.shadowSettings)); return; }
    if (!e.settingsLoaded) return;
    var data = (e.settingsDoc && e.settingsDoc.data) || {};
    e.ops.forEach(function (op) {
      op.changes.forEach(function (c) { if (c.col === 'users' && !applied(e.settingsDoc, op)) data = apply(c.p, data) || {}; });
    });
    Object.assign(root.appState, json(data));
    call('normalize');
    // Compte tout neuf : la première vraie action enregistre aussi les réglages de départ.
    e.shadowSettings = e.settingsDoc || e.ops.some(function (o) { return o.changes.some(function (c) { return c.col === 'users'; }); }) ? pickSettings(root.appState) : {};
  }
  function rebuildAll() {
    if (!E) return;
    rebuildSettings(E);
    COLS.forEach(function (c) { rebuildCol(E, c); });
    call('render');
  }

  /** Calcule ce qui a changé depuis le dernier état connu et le garde dans le journal. */
  function capture() {
    if (!isReady(E)) return null;
    var e = E, state = root.appState, changes = [], refused = [], g = e.group;
    if (!state.sync) state.sync = {};
    var dels = Array.isArray(state.sync.pendingDeletions) ? state.sync.pendingDeletions : [];
    // Une même action (un clic) appelle souvent plusieurs fois la sauvegarde : tout part dans UNE opération,
    // recalculée depuis l'état d'avant l'action. Elle est quand même gardée sur l'appareil dès le premier appel.
    if (g) {
      Object.assign(e.shadow, g.shadow); e.shadowSettings = g.settings;
      dels = g.dels = g.dels.concat(dels);
    } else {
      g = e.group = { shadow: Object.assign({}, e.shadow), settings: e.shadowSettings, dels: dels.slice(), ops: [] };
      Promise.resolve().then(function () { if (e.group === g) e.group = null; });
    }
    COLS.forEach(function (col) {
      var shadow = e.shadow[col] || new Map(), next = new Map(), colChanges = [];
      (Array.isArray(state[col]) ? state[col] : []).forEach(function (item) {
        if (!item || typeof item !== 'object') return;
        if (!item.id) item.id = root.generateId ? root.generateId() : newId();
        item.uid = e.uid; item.updatedAt = item.updatedAt || Date.now();
        var id = String(item.id), s = JSON.stringify(item), old = shadow.get(id);
        next.set(id, s);
        if (s === old) return;
        if (old === undefined) return colChanges.push({ col: col, id: id, add: JSON.parse(s) });
        var p = diff(JSON.parse(old), JSON.parse(s));
        if (p) colChanges.push({ col: col, id: id, p: p });
      });
      dels.forEach(function (d) {
        var id = String(d.id);
        if (d.col !== col || next.has(id) || !shadow.has(id) || colChanges.some(function (c) { return c.id === id; })) return;
        colChanges.push(d.movedTo ? { col: col, id: id, del: true, movedTo: d.movedTo } : { col: col, id: id, del: true });
      });
      if (e.status[col] === 'denied') {
        if (colChanges.length) refused.push(col);
        return;
      }
      // un élément absent mais jamais supprimé explicitement reste connu : il n'est pas effacé en ligne
      shadow.forEach(function (s, id) { if (!next.has(id) && !colChanges.some(function (c) { return c.id === id && c.del; })) next.set(id, s); });
      e.nextShadow = e.nextShadow || {}; e.nextShadow[col] = next;
      changes = changes.concat(colChanges);
    });
    state.sync.pendingDeletions = [];

    var settings = pickSettings(state), sp = diff(e.shadowSettings || {}, settings);
    if (e.status.users === 'denied') {
      var rest = sp && sp.o ? Object.assign({}, sp.o) : {}; delete rest.activityLog;
      if (meaningful({ o: rest })) refused.push('users');
    } else if (sp && (changes.length || meaningful(sp))) {
      changes.push({ col: 'users', id: e.uid, p: sp, had: !!e.settingsDoc });
      e.shadowSettings = settings;
    }
    var old = g.ops; g.ops = [];
    // Une partie de l'action est interdite : on annule TOUTE l'action (pas de versement sans son avance, par exemple).
    if (refused.length) {
      e.nextShadow = null; e.group = null;
      old.forEach(function (o) { dropOp(e, o); });
      rebuildAll(); call('refused', refused); changed();
      return null;
    }
    if (e.nextShadow) { Object.assign(e.shadow, e.nextShadow); e.nextShadow = null; }
    if (!changes.length) { old.forEach(function (o) { dropOp(e, o); }); changed(); return null; }

    var sum = !(state.globalConfig && state.globalConfig.ext && state.globalConfig.ext.ledgerStart);   // sinon la dette est recalculée
    for (var i = 0; i < changes.length; i += MAX_CHANGES) {
      var prev = old.shift(), op = { id: prev ? prev.id : newId(), w: e.writer, at: Date.now(), sum: sum, changes: changes.slice(i, i + MAX_CHANGES) };
      g.ops.push(op);
      if (prev) e.ops[e.ops.indexOf(prev)] = op; else e.ops.push(op);
      if (!writeOp(e, op)) call('storageFull');
    }
    old.forEach(function (o) { dropOp(e, o); });
    changed();
    return e.ops[e.ops.length - 1];
  }

  function ref(e, c) { return e.db.collection(c.col).doc(c.id); }
  async function commit(e, op, blind) {
    var result = null;
    await e.db.runTransaction(async function (tx) {
      result = [];
      var snaps = await Promise.all(op.changes.map(function (c) { return blind && c.add ? null : tx.get(ref(e, c)); }));
      var raws = snaps.map(function (s) { return s && s.exists ? s.data() : undefined; });
      if (raws.some(function (d) { return applied(d, op); })) { result = null; return; }       // déjà fait : réponse perdue
      op.changes.forEach(function (c, i) {
        var raw = raws[i], mark = Object.assign({}, raw && raw._sync); put(mark, op.w, op.id);
        if (c.col === 'users') {
          if (c.had && !raw) { var err = new Error('Réglages introuvables en ligne'); err.code = 'settings-missing'; throw err; }
          var data = apply(c.p, (raw && raw.data) || {}) || {};
          if (Array.isArray(data.activityLog)) data.activityLog = data.activityLog.slice(0, LOG_MAX);
          data.lastUpdated = Date.now();
          var doc = Object.assign({}, raw, { data: data, _sync: mark });
          tx.set(ref(e, c), doc); result.push({ c: c, doc: doc });
          return;
        }
        if (c.del) {
          if (!raw) return;
          // Élément déplacé (tâche validée → vente) : seul l'admin peut supprimer ; l'employé le marque « déplacé ».
          if (c.movedTo && !e.admin) { var moved = Object.assign({}, raw, { movedTo: c.movedTo, _sync: mark }); tx.set(ref(e, c), moved); result.push({ c: c, doc: moved }); }
          else { tx.delete(ref(e, c)); result.push({ c: c, doc: null }); }
          return;
        }
        var next = changeDoc(c, stripDoc(raw), op);
        if (next === undefined) return;
        next = Object.assign({}, next, { _sync: mark });
        tx.set(ref(e, c), next); result.push({ c: c, doc: next });
      });
    });
    return result;
  }
  function remember(e, result) {
    (result || []).forEach(function (r) {
      if (r.c.col === 'users') { e.settingsDoc = r.doc; return; }
      var m = e.cloud[r.c.col]; if (!m) return;
      if (r.doc) m.set(r.c.id, json(r.doc)); else m.delete(r.c.id);
    });
  }
  function docKeys(op) { return op.changes.filter(function (c) { return c.col !== 'users'; }).map(function (c) { return c.col + '/' + c.id; }); }

  var PERMANENT = ['permission-denied', 'invalid-argument', 'settings-missing'];
  async function sendAll(e) {
    reloadOps(e);
    var held = new Set(), done = new Set();
    for (;;) {
      if (E !== e) return;
      var op = e.ops.find(function (o) { return !done.has(o.id); });
      if (!op) break;
      done.add(op.id); e.group = null;
      var keys = docKeys(op);
      // une suite d'opérations sur le même document doit rester dans l'ordre
      if (op.blocked || keys.some(function (k) { return held.has(k); })) { keys.forEach(function (k) { held.add(k); }); continue; }
      try {
        var res;
        try { res = await commit(e, op, false); }
        catch (err) {
          // Certaines règles refusent de lire un document qui n'existe pas encore : on crée alors sans lecture.
          if (err && err.code === 'permission-denied' && op.changes.some(function (c) { return c.add; })) res = await commit(e, op, true);
          else throw err;
        }
        remember(e, res); dropOp(e, op); e.error = ''; e.retry = 0;
        changed();
      } catch (err) {
        var code = (err && err.code) || 'inconnu';
        e.error = code;
        console.error('Envoi impossible (' + code + ')', err);
        if (PERMANENT.indexOf(code) >= 0) {
          op.blocked = code; writeOp(e, op); keys.forEach(function (k) { held.add(k); });
          call('blocked', code); changed();
          continue;
        }
        e.retry = Math.min((e.retry || 0) + 1, 5);
        plan(e, e.retry * 10000); changed();
        return;
      }
    }
  }
  function plan(e, ms) {
    if (e.timer) clearTimeout(e.timer);
    e.timer = setTimeout(function () { e.timer = null; if (E === e) flush(); }, ms);
  }
  /** Envoie le journal. Un seul envoi à la fois, même avec plusieurs onglets. */
  function flush() {
    var e = E;
    if (!e || !isReady(e)) return Promise.resolve(info());
    if (e.flushing) { e.again = true; return e.flushing; }
    var nav = root.navigator;
    var run = async function () { await Promise.resolve(); await Promise.resolve(); do { e.again = false; await sendAll(e); } while (e.again && E === e && !e.timer); };
    var job = nav && nav.locks && nav.locks.request ? nav.locks.request('crm-sync:' + e.uid + ':' + e.who, run) : run();
    e.flushing = Promise.resolve(job).catch(function (err) { console.error('Synchronisation', err); plan(e, 10000); })
      .then(function () { e.flushing = null; changed(); return info(); });
    return e.flushing;
  }

  function becameReady(e) {
    if (e.wasReady || !isReady(e)) return;
    e.wasReady = true;
    rebuildAll();
    // réglages illisibles (employé) : ce que l'application prépare au démarrage n'est pas une modification
    if (e.status.users === 'denied') e.shadowSettings = pickSettings(root.appState);
    call('ready', info());
    flush();
  }
  function listen(e, col, source, onData) {
    if (E !== e) return;
    var again = function () { setTimeout(function () { listen(e, col, source, onData); }, 10000); };
    e.unsubs.push(source.onSnapshot({ includeMetadataChanges: true }, function (snap) {
      if (E !== e) return;
      var fresh = !(snap.metadata && snap.metadata.fromCache), before = e.status[col];
      if (fresh) e.status[col] = 'server'; else if (!before) e.status[col] = 'cache';
      var moved = onData(snap);
      // hors ligne, on affiche les données du cache (consultation seulement)
      if (moved && (e.wasReady || (e.status.users && COLS.every(function (c) { return e.status[c]; })))) call('render');
      if (before !== e.status[col] || moved) changed();
      becameReady(e);
    }, function (err) {
      if (E !== e) return;
      console.error('Lecture impossible : ' + col, err && err.code);
      if (err && err.code === 'permission-denied') {
        if (e.status[col] !== 'server') {
          e.status[col] = 'denied';
          if (col === 'users') e.shadowSettings = pickSettings(root.appState); else { e.cloud[col] = new Map(); e.shadow[col] = new Map(); }
        } else again();
        call('readDenied', col, e.admin);
      } else again();
      changed(); becameReady(e);
    }));
  }

  function start(opts) {
    stop(); off = false;
    var e = E = {
      db: opts.db, uid: opts.uid, who: String(opts.who), admin: !!opts.admin, writer: writerId(String(opts.who)),
      status: {}, cloud: {}, shadow: {}, shadowSettings: null, settingsDoc: null, settingsLoaded: false, ops: [], unsubs: [], error: '', wasReady: false
    };
    e.ops = readOps(e);
    e.ops.forEach(function (o) { if (o.blocked) { delete o.blocked; writeOp(e, o); } });          // nouvel essai à chaque ouverture
    listen(e, 'users', e.db.collection('users').doc(e.uid), function (snap) {
      var doc = snap.exists ? snap.data() : null;
      // un cache vide n'est pas un compte vide : seul le serveur peut dire que les réglages n'existent pas
      if (!doc && snap.metadata && snap.metadata.fromCache) return false;
      if (e.settingsLoaded && eq(json(doc), json(e.settingsDoc))) return false;
      e.settingsDoc = doc; e.settingsLoaded = true;
      rebuildSettings(e);
      return true;
    });
    COLS.forEach(function (col) {
      listen(e, col, e.db.collection(col).where('uid', '==', e.uid), function (snap) {
        var docs = snap.docs.map(function (d) { var v = d.data(); if (!v.id && d.id) v.id = d.id; return v; });
        if (root.filterSafeDocs) docs = root.filterSafeDocs(docs, col);
        var map = new Map(); docs.forEach(function (d) { map.set(String(d.id), json(d)); });
        var old = e.cloud[col];
        if (old && old.size === map.size && Array.from(map).every(function (p) { return old.has(p[0]) && eq(old.get(p[0]), p[1]); })) return false;
        e.cloud[col] = map;
        rebuildCol(e, col);
        call('collection', col, root.appState[col]);
        return true;
      });
    });
    changed();
  }
  function stop() {
    if (!E) return;
    E.unsubs.forEach(function (u) { try { u(); } catch (err) {} });
    if (E.timer) clearTimeout(E.timer);
    E = null;
  }

  if (root.addEventListener) {
    root.addEventListener('online', function () { if (E) flush(); });
    root.addEventListener('beforeunload', function (ev) {
      if (info().notStored) { ev.preventDefault(); ev.returnValue = ''; }
    });
  }

  root.CrmSync = {
    COLS: COLS, hooks: hooks, start: start, flush: flush, capture: capture, rebuildAll: rebuildAll, info: info,
    stop: function () { stop(); },
    /** Mode démo : aucune synchronisation, aucune restriction. */
    disable: function () { stop(); off = true; },
    started: function () { return !!E; },
    /** Vrai tant que les modifications doivent être bloquées (données pas encore reçues du serveur). */
    locked: function () { return !off && !!call('uid') && !isReady(E); },
    /** Les soldes calculés ne doivent pas modifier les fiches pendant un chargement partiel. */
    computable: function () { return off || !E || isReady(E); },
    retryBlocked: function () { if (E) { reloadOps(E); E.ops.forEach(function (o) { if (o.blocked) { delete o.blocked; writeOp(E, o); } }); } return flush(); },
    /** Abandonne les opérations refusées, et celles qui dépendent d'elles. */
    discardBlocked: function () {
      if (!E || E.flushing) return 0;
      reloadOps(E);
      var keys = new Set(), n = 0;
      E.ops.slice().forEach(function (o) {
        var k = docKeys(o);
        if (o.blocked || k.some(function (x) { return keys.has(x); })) { k.forEach(function (x) { keys.add(x); }); dropOp(E, o); n++; }
      });
      rebuildAll(); changed();
      return n;
    },
    _pure: { diff: diff, apply: apply, eq: eq, meaningful: meaningful }
  };
})(typeof window !== 'undefined' ? window : globalThis);
