// Tests de studio-crm-link.js : clients du site studio → clients, dettes et paiements du CRM.
// Lancer : node --test tests/crm/
// Firestore est simulé en mémoire (transactions comprises) ; aucun accès au vrai projet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SRC = fs.readFileSync(path.join(ROOT, 'assets/js/studio-crm-link.js'), 'utf8');

// ------------------------------------------------------------------ Firestore en mémoire
function fakeDb() {
  const data = {};                               // { col: { id: doc } }
  const listeners = [];
  const col = (c) => (data[c] = data[c] || {});
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const notify = () => listeners.forEach((l) => l());
  const ref = (c, id) => ({
    c, id,
    get: async () => snap(c, id),
    set: async (d) => { col(c)[id] = clone(d); notify(); },
    update: async (d) => { if (!col(c)[id]) throw new Error('not-found'); Object.assign(col(c)[id], clone(d)); notify(); },
  });
  const snap = (c, id) => ({ exists: !!col(c)[id], data: () => clone(col(c)[id]) });
  let txLock = Promise.resolve();
  const db = {
    data,
    collection: (c) => ({
      doc: (id) => ref(c, id),
      where: (f, op, v) => ({
        onSnapshot: (ok) => {
          const fire = () => ok({ docs: Object.values(col(c)).filter((d) => d[f] === v).map((d) => ({ data: () => clone(d) })) });
          listeners.push(fire); fire(); return () => {};
        },
      }),
    }),
    // transactions sérialisées : écritures appliquées à la fin, comme Firestore
    runTransaction: (fn) => {
      const run = txLock.then(async () => {
        const writes = [];
        const tx = {
          get: async (r) => snap(r.c, r.id),
          set: (r, d) => writes.push(() => { col(r.c)[r.id] = clone(d); }),
          update: (r, d) => writes.push(() => { if (!col(r.c)[r.id]) throw new Error('not-found'); Object.assign(col(r.c)[r.id], clone(d)); }),
        };
        const out = await fn(tx);
        writes.forEach((w) => w()); notify();
        return out;
      });
      txLock = run.catch(() => {});
      return run;
    },
  };
  return db;
}

// ------------------------------------------------------------------ environnement minimal du CRM
function load({ ledger = false, clients = [], payments = [], transactions = [] } = {}) {
  const db = fakeDb();
  clients.forEach((c) => { db.data.clients = db.data.clients || {}; db.data.clients[c.id] = JSON.parse(JSON.stringify(c)); });
  const appState = { clients: JSON.parse(JSON.stringify(clients)), payments, transactions };
  const logs = [];
  let n = 0;
  const X = {
    esc: (v) => String(v == null ? '' : v), js: (v) => String(v), fmt: (v) => Math.round(v) + ' DA', input: '',
    today: () => '2026-12-12', ymdOf: (d) => d.toISOString().slice(0, 10), find: (a, id) => (a || []).find((x) => x && x.id === id),
    uid: (p) => p + '_' + (++n), actor: () => 'test', log: (a, d) => logs.push(a + ' | ' + d), save: () => {}, toast: () => {}, rerender: () => {},
  };
  const win = {
    Ext: X, appState, auth: { currentUser: { uid: 'owner' } }, lastCloudState: { clients: JSON.parse(JSON.stringify(clients)) },
    FinanceCore: { active: () => ledger },
    adjustClientUnpaid: (c, d) => { const b = Number(c.unpaid || 0); c.unpaid = b + d; if (b <= 0 && c.unpaid > 0) c.debtStartDate = '2026-12-12'; else if (c.unpaid <= 0) c.debtStartDate = null; },
    document: { activeElement: null, getElementById: () => null, querySelectorAll: () => [] },
  };
  win.window = win;
  win.getDb = () => db;
  const ctx = vm.createContext(Object.assign(win, { console, setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0, Promise, JSON, Math, Date, Number, String, Array, Object, isFinite }));
  vm.runInContext(SRC, ctx, { filename: 'studio-crm-link.js' });
  const L = win.StudioCrm;
  L.listen();
  return { L, db, appState, logs, win };
}

const order = (o = {}) => Object.assign({
  id: 'ord1', ref: 'STU-2026-000001', status: 'confirmed',
  customer: { name: 'Amina B', phone: '+213555123456' },
  pricing: { total: 20000, lines: [{ service: 'studio', booking: { date: '2026-12-20', start: '10:00' } }] },
  deposit: { amount: 6000, method: 'baridimob', at: { seconds: Date.UTC(2026, 11, 12) / 1000 } },
}, o);

test('demande sans acompte : rien dans le CRM', async () => {
  const { L, db, appState } = load();
  await L.reconcile([order({ status: 'pending', deposit: null })]);
  assert.equal(appState.clients.length, 0);
  assert.equal(Object.keys(db.data.studioSiteLinks || {}).length, 0);
});

test('acompte confirmé : nouveau client avec badge Studio et dette = total − acompte', async () => {
  const { L, db, appState } = load();
  await L.reconcile([order()]);
  assert.equal(appState.clients.length, 1);
  const c = appState.clients[0];
  assert.equal(c.id, 'client_stu_555123456');
  assert.equal(c.studio, true);
  assert.equal(c.name, 'Amina B');
  assert.equal(c.unpaid, 14000);
  assert.equal(c.debtStartDate, '2026-12-12');
  assert.equal(db.data.clients[c.id].unpaid, 14000, 'dette écrite dans le cloud');
  assert.equal(db.data.studioSiteLinks.sso_ord1.charge, 14000);
  assert.equal(L.restOf(L.linkOf('ord1')), 14000);
  assert.equal(L.openRests(c.id).length, 1);
});

test('client déjà connu par son téléphone (format 0555…) : même fiche, badge ajouté, dette cumulée', async () => {
  const known = { id: 'client_x', uid: 'owner', name: 'Amina', phone: '0555 12 34 56', unpaid: 5000 };
  const { L, db, appState } = load({ clients: [known] });
  await L.reconcile([order()]);
  assert.equal(appState.clients.length, 1, 'pas de doublon');
  assert.equal(appState.clients[0].studio, true);
  assert.equal(appState.clients[0].unpaid, 19000);
  assert.equal(db.data.clients.client_x.unpaid, 19000);
  assert.equal(db.data.studioSiteLinks.sso_ord1.clientId, 'client_x');
});

test('deux appareils en même temps : un seul lien, dette ajoutée une seule fois', async () => {
  const { L, db, appState, win } = load();
  const o = order();
  // les deux « appareils » lancent la création avant d'avoir vu le lien de l'autre
  await Promise.all([L._test.createLink(o, 14000), L._test.createLink(o, 14000)]);
  assert.equal(db.data.clients.client_stu_555123456.unpaid, 14000);
  assert.equal(Object.keys(db.data.studioSiteLinks).length, 1);
  assert.equal(appState.clients.length, 1);
  // et un nouveau passage ne change rien
  await L.reconcile([o]);
  assert.equal(db.data.clients.client_stu_555123456.unpaid, 14000);
  void win;
});

test('encaisser le reste : paiement CRM dans la caisse choisie, dette et reste baissent', async () => {
  const { L, appState } = load();
  await L.reconcile([order()]);
  const p = L.pay('ord1', 10000, 'baridimob');
  assert.equal(p.amount, 10000);
  assert.equal(p.account, 'baridimob');
  assert.equal(p.method, 'BaridiMob');
  assert.equal(p.studioOrderId, 'ord1');
  assert.equal(p.clientId, 'client_stu_555123456');
  assert.equal(appState.payments.length, 1);
  assert.equal(appState.clients[0].unpaid, 4000);
  assert.equal(L.restOf(L.linkOf('ord1')), 4000);
  L.pay('ord1', 4000, 'liquide');
  assert.equal(appState.clients[0].unpaid, 0);
  assert.equal(appState.clients[0].debtStartDate, null);
  assert.equal(L.restOf(L.linkOf('ord1')), 0);
  assert.equal(L.openRests('client_stu_555123456').length, 0, 'sort des relances studio');
  assert.throws(() => L.pay('inconnu', 100, 'liquide'));
  assert.throws(() => L.pay('ord1', 0, 'liquide'));
});

test('prix corrigé puis annulation dans Studio équipe : seule la différence est appliquée', async () => {
  const { L, db, appState } = load();
  await L.reconcile([order()]);
  await L.reconcile([order({ pricing: { total: 23000, lines: [] } })]);
  assert.equal(appState.clients[0].unpaid, 17000);
  assert.equal(db.data.studioSiteLinks.sso_ord1.charge, 17000);
  await L.reconcile([order({ status: 'cancelled', pricing: { total: 23000, lines: [] } })]);
  assert.equal(appState.clients[0].unpaid, 0);
  assert.equal(db.data.clients.client_stu_555123456.unpaid, 0);
  assert.equal(db.data.studioSiteLinks.sso_ord1.status, 'cancelled');
  assert.equal(L.orderBox('ord1'), '');
});

test('annulée avant tout lien : rien n’est créé', async () => {
  const { L, appState } = load();
  await L.reconcile([order({ status: 'cancelled' })]);
  assert.equal(appState.clients.length, 0);
});

test('mode « Nouveau départ » : aucune écriture sur la dette, elle passe par addDebtDeltas', async () => {
  const { L, db, appState } = load({ ledger: true });
  await L.reconcile([order()]);
  assert.equal(appState.clients[0].unpaid, 0);
  assert.equal(db.data.clients.client_stu_555123456.unpaid, 0);
  assert.equal(db.data.studioSiteLinks.sso_ord1.debtApplied, 0);
  const d = {};
  L.addDebtDeltas(d, () => true);
  assert.deepEqual(JSON.parse(JSON.stringify(d)), { client_stu_555123456: 14000 });
  await L.reconcile([order({ status: 'cancelled' })]);
  const d2 = {}; L.addDebtDeltas(d2, () => true);
  assert.deepEqual(JSON.parse(JSON.stringify(d2)), {});
});

test('message de relance : parle de la réservation au studio (client sans autre impayé)', async () => {
  const { L, appState } = load();
  await L.reconcile([order()]);
  const c = appState.clients[0];
  const t = L.relanceText(c, 'Bonjour,\nil reste 14000 DA à régler pour vos dernières campagnes.');
  assert.match(t, /pour votre réservation au studio \(STU-2026-000001\)/);
  // client qui a aussi une vente impayée : message d'origine conservé
  appState.transactions.push({ id: 't1', clientId: c.id, paid: false, status: 'active' });
  assert.match(L.relanceText(c, 'pour vos dernières campagnes'), /campagnes/);
});

test('téléphones', () => {
  const { L } = load();
  assert.equal(L.phoneKey('+213 555 12 34 56'), '555123456');
  assert.equal(L.phoneKey('0555123456'), '555123456');
  assert.equal(L.phoneKey('00213555123456'), '555123456');
  assert.equal(L.phoneKey('555123456'), '555123456');
  assert.equal(L.phoneKey('12345'), '');
  assert.equal(L.phoneKey(''), '');
});

test('fusion de doublons : les liens suivent la fiche gardée', async () => {
  const { L, db } = load();
  await L.reconcile([order()]);
  assert.equal(L.moveClient('client_stu_555123456', 'client_keep'), 1);
  assert.equal(L.linkOf('ord1').clientId, 'client_keep');
  await new Promise((r) => setImmediate(r));
  assert.equal(db.data.studioSiteLinks.sso_ord1.clientId, 'client_keep');
});
