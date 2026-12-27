// Tests de open-sponsor.js : changement du taux d'un sponsor ouvert et lignes « Ouvert » de l'Historique.
// Lancer : node --test tests/crm/*.test.mjs
// Données fictives ; Firestore simulé en mémoire (transactions comprises), aucun accès au vrai projet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SRC = fs.readFileSync(path.join(ROOT, 'assets/js/open-sponsor.js'), 'utf8');
const clone = (o) => JSON.parse(JSON.stringify(o));

function fakeDb() {
  const data = {};
  const col = (c) => (data[c] = data[c] || {});
  const snap = (c, id) => ({ exists: !!col(c)[id], data: () => clone(col(c)[id]) });
  const ref = (c, id) => ({
    c, id,
    get: async () => snap(c, id),
    set: async (d) => { col(c)[id] = clone(d); },
    update: async (d) => { Object.assign(col(c)[id], clone(d)); },
    delete: async () => { delete col(c)[id]; },
  });
  return {
    data,
    collection: (c) => ({
      doc: (id) => ref(c, id),
      where: (f, op, v) => ({
        get: async () => ({ docs: Object.values(col(c)).filter((d) => d[f] === v).map((d) => ({ data: () => clone(d) })) }),
        onSnapshot: () => () => {},
      }),
    }),
    runTransaction: async (fn) => {
      const writes = [];
      const out = await fn({
        get: async (r) => snap(r.c, r.id),
        set: (r, d) => writes.push(() => { col(r.c)[r.id] = clone(d); }),
        update: (r, d) => writes.push(() => { Object.assign(col(r.c)[r.id], clone(d)); }),
      });
      writes.forEach((w) => w());
      return out;
    },
  };
}

// CRM minimal : un client fictif, horloge réglable.
function crm({ ledger = false } = {}) {
  const db = fakeDb();
  const appState = { clients: [{ id: 'c1', name: 'Client Fictif', unpaid: 0 }], transactions: [], payments: [], adAccounts: [], openSponsors: [], openSponsorDays: [], session: { type: 'admin' } };
  db.data.clients = { c1: clone(appState.clients[0]) };
  const addDays = (ymd, n) => new Date(Date.parse(ymd + 'T00:00:00Z') + n * 864e5).toISOString().slice(0, 10);
  const X = {
    esc: (s) => String(s ?? ''), js: (s) => String(s), fmt: (n) => Math.round(n) + ' DA', usd: (n) => n + ' $', fmtDate: (d) => d, fmtTs: (t) => String(t),
    today: () => '2026-12-10', addDays, daysBetween: (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5), isYmd: (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || ''),
    find: (l, id) => (l || []).find((x) => x && x.id === id), uid: (p) => p + '_1', actor: () => 'Admin', log() {}, save() {}, toast() {}, rerender() {}, wrap() {}, registerTab() {}, map: () => ({}),
  };
  const win = { Ext: X, ExtStore: { map: () => ({}) }, auth: { currentUser: { uid: 'u1' } }, addEventListener() {}, getBuyRate: () => 230 };
  if (ledger) win.FinanceCore = {
    active: () => true, inLedger: () => true,
    expectedUnpaid: (cid) => { const d = {}; win.OpenSponsor.addDebtDeltas(d, () => true); (appState.transactions).forEach((t) => { d[t.clientId] = (d[t.clientId] || 0) + t.priceDzd; }); return d[cid] || 0; },
  };
  const ctx = { window: win, appState, document: { getElementById: () => null, createElement: () => ({}), head: { appendChild() {} }, addEventListener() {}, querySelector: () => null }, getDb: () => db, getBuyRate: win.getBuyRate, console, setTimeout, clearTimeout, confirm: () => true };
  Object.assign(ctx, { Ext: X, ExtStore: win.ExtStore, auth: win.auth });
  if (ledger) ctx.FinanceCore = win.FinanceCore;
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);
  const OS = win.OpenSponsor;
  OS.ready = true;
  return { OS, db, appState, win };
}

const days = (db) => Object.values(db.data.openSponsorDays || {}).sort((a, b) => a.date.localeCompare(b.date));
const debt = (db) => db.data.clients.c1.unpaid;

// Sponsor fictif à 10 $/jour, taux 250, du 07/12 : au 10/12, trois jours consommés (07, 08, 09) = 7 500 DA.
async function launched(opts) {
  const c = crm(opts);
  await c.OS.create({ clientId: 'c1', budgetUsd: 10, rate: 250, startDate: '2026-12-07', platform: 'meta' });
  assert.equal(days(c.db).length, 3);
  return c;
}

test('globalité : les jours consommés et la dette sont recalculés, les paiements restent', async () => {
  const { OS, db, appState } = await launched();
  appState.payments.push({ id: 'p1', clientId: 'c1', amount: 2000 });
  db.data.clients.c1.unpaid = appState.clients[0].unpaid = 5500;                 // 7 500 − 2 000 payés
  const plan = await OS.previewRate('os_1', 260, 'all');
  assert.deepEqual([plan.dzdBefore, plan.dzdAfter, plan.debtBefore, plan.debtAfter, plan.paid], [7500, 7800, 5500, 5800, 2000]);
  assert.equal(debt(db), 5500, "l'aperçu n'écrit rien");
  await OS.changeRate('os_1', 260, 'all', plan);
  assert.deepEqual(days(db).map((d) => [d.rate, d.dzd, d.debtApplied]), [[260, 2600, 2600], [260, 2600, 2600], [260, 2600, 2600]]);
  assert.equal(debt(db), 5800);
  assert.equal(db.data.openSponsors.os_1.rate, 260);
  assert.deepEqual(appState.payments, [{ id: 'p1', clientId: 'c1', amount: 2000 }]);
});

test('jours à venir : le consommé garde l\'ancien taux, la dette ne bouge pas', async () => {
  const { OS, db } = await launched();
  const plan = await OS.previewRate('os_1', 260, 'future');
  assert.deepEqual([plan.from, plan.dzdBefore, plan.dzdAfter, plan.debtAfter, plan.dailyBefore, plan.dailyAfter], ['2026-12-11', 7500, 7500, 7500, 2500, 2600]);
  await OS.changeRate('os_1', 260, 'future', plan);
  assert.equal(debt(db), 7500);
  OS._test.today = '2026-12-13';                                                  // lignes du 10, 11 et 12
  await OS.run();
  assert.deepEqual(days(db).map((d) => d.rate), [250, 250, 250, 250, 260, 260]);
  assert.equal(debt(db), 4 * 2500 + 2 * 2600);
});

test('une dépense confirmée après coup garde le taux de sa ligne', async () => {
  const { OS, db } = await launched();
  await OS.changeRate('os_1', 260, 'future');
  await OS.confirmDay('osd_os_1_20261207', '8');
  assert.equal(days(db)[0].dzd, 2000);
});

test('clôture après un changement « à venir » : montant total = somme des lignes, taux moyen', async () => {
  const { OS, db } = await launched();
  await OS.changeRate('os_1', 260, 'future');
  OS._test.today = '2026-12-13'; await OS.run();
  await OS.stop('os_1', '2026-12-12');
  OS._test.today = '2026-12-20'; await OS.run();
  const tx = db.data.transactions['tx-os-os_1'];
  assert.deepEqual([tx.priceDzd, tx.amount, tx.openRate, tx.openRateMixed], [15200, 60, 253.33, true]);
  assert.equal(debt(db), 15200);
  assert.equal(days(db).length, 0);
});

test('clôture sans mélange de taux : openRate est le taux réellement facturé', async () => {
  const { OS, db } = await launched();
  await OS.stop('os_1', '2026-12-09');
  await OS.changeRate('os_1', 270, 'all');
  OS._test.today = '2026-12-17'; await OS.run();
  const tx = db.data.transactions['tx-os-os_1'];
  assert.deepEqual([tx.priceDzd, tx.openRate, tx.openRateMixed], [8100, 270, false]);
});

test('mode « Nouveau départ » : la dette suit les lignes sans écrire sur la fiche client', async () => {
  const { OS, db } = await launched({ ledger: true });
  const plan = await OS.previewRate('os_1', 240, 'all');
  assert.deepEqual([plan.debtBefore, plan.debtAfter], [7500, 7200]);
  await OS.changeRate('os_1', 240, 'all', plan);
  assert.equal(debt(db), 0);
  assert.deepEqual(days(db).map((d) => [d.dzd, d.debtApplied]), [[2400, 0], [2400, 0], [2400, 0]]);
});

test('refus : taux impossible, sponsor arrêté en « à venir », sponsor clôturé, aperçu périmé', async () => {
  const { OS, db } = await launched();
  await assert.rejects(OS.changeRate('os_1', 25, 'all'), /Taux/);
  await assert.rejects(OS.changeRate('os_1', 250, 'all'), /identique/);
  await assert.rejects(OS.changeRate('os_1', 260, 'autre'), /Choisissez/);
  const plan = await OS.previewRate('os_1', 260, 'all');
  await OS.confirmDay('osd_os_1_20261207', '8');
  await assert.rejects(OS.changeRate('os_1', 260, 'all', plan), /aperçu/);
  assert.equal(db.data.openSponsors.os_1.rate, 250);
  await OS.stop('os_1', '2026-12-09');
  await assert.rejects(OS.changeRate('os_1', 260, 'future'), /arrêté/);
  OS._test.today = '2026-12-17'; await OS.run();
  await assert.rejects(OS.changeRate('os_1', 260, 'all'), /clôturé/);
});

test('Historique : les sponsors ouverts apparaissent une fois, sans entrer dans les ventes', async () => {
  const { OS, appState } = await launched();
  const rows = OS.historyRows();
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].status, rows[0].priceDzd, rows[0].amount, rows[0].clientName], ['ouvert', 7500, 30, 'Client Fictif']);
  assert.equal(appState.transactions.length, 0, 'aucune vente ajoutée : totaux inchangés');
  const html = OS.historyRowHtml(rows[0]);
  assert.match(html, /Ouvert/);
  assert.doesNotMatch(html, /editTransaction|deleteTransaction|generateInvoicePdf/);
  await OS.stop('os_1', '2026-12-09');
  assert.equal(OS.historyRows().length, 1, 'arrêté mais pas encore clôturé : toujours affiché');
  OS._test.today = '2026-12-17'; await OS.run();
  assert.equal(appState.transactions.length, 1);
  assert.equal(OS.historyRows().length, 0, 'clôturé : seule la vente récapitulative reste');
});

test('employé : il peut changer le taux, comme l\'admin', async () => {
  const { OS, db, appState } = await launched();
  appState.session = { type: 'employee', employeeId: 'emp_fictif', name: 'Employé Fictif' };
  await OS.changeRate('os_1', 260, 'all', await OS.previewRate('os_1', 260, 'all'));
  assert.equal(debt(db), 7800);
  await OS.changeRate('os_1', 270, 'future', await OS.previewRate('os_1', 270, 'future'));
  assert.equal(db.data.openSponsors.os_1.rate, 270);
  assert.equal(debt(db), 7800);
});

test('compte à nous : sponsor ouvert jusqu\'à la clôture, sans dette ni prix, marqué « à nous »', async () => {
  const c = crm();
  c.win.NosComptes = { isOwn: (id) => id === 'c1', buyRate: () => 240 };
  await c.OS.create({ clientId: 'c1', budgetUsd: 10, startDate: '2026-12-07', platform: 'meta' });
  assert.deepEqual(days(c.db).map((d) => [d.usd, d.dzd, d.debtApplied]), [[10, 0, 0], [10, 0, 0], [10, 0, 0]]);
  await c.OS.stop('os_1', '2026-12-09');
  c.OS._test.today = '2026-12-20';
  await c.OS.run();
  const tx = c.db.data.transactions['tx-os-os_1'];
  assert.deepEqual([tx.priceDzd, tx.amount, tx.buyRate, tx.ownAccount, tx.paid], [0, 30, 240, true, false]);
  assert.equal(debt(c.db), 0);
});
