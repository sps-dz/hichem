// Tests de nos-comptes.js : données fictives, Firestore simulé, aucun accès au vrai projet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const SRC = fs.readFileSync(new URL('../../assets/js/nos-comptes.js', import.meta.url), 'utf8');

function crm() {
  const data = {};
  const db = { collection: (c) => ({ doc: (id) => ({ set: async (d) => { (data[c] = data[c] || {})[id] = d; } }) }) };
  const appState = { products: [], usdtExpenses: [], usdPurchases: [{ id: 'u1', date: '2026-12-01', rate: 232 }], globalConfig: { rates: { buy: 240 } }, session: null };
  let n = 0;
  const X = { esc: (s) => String(s ?? ''), js: (s) => String(s), fmt: (v) => v + ' DA', usd: (v) => v + ' $', fmtDate: (d) => d, today: () => '2026-12-27', isYmd: (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || ''),
    addDays: (y, k) => new Date(Date.parse(y + 'T00:00:00Z') + k * 864e5).toISOString().slice(0, 10), uid: (p) => p + '_' + (++n), actor: () => 'Fictif', log() {}, toast() {} };
  const window = { Ext: X };
  const ctx = { window, Ext: X, appState, getDb: () => db, auth: { currentUser: { uid: 'u1' } }, document: { addEventListener() {}, getElementById: () => null } };
  window.auth = ctx.auth;
  vm.createContext(ctx); vm.runInContext(SRC, ctx);
  return { NC: window.NosComptes, appState, data };
}

test('lancer un sponsor sur notre compte : charge = dollars × taux d\'achat, sans vente ni dette', async () => {
  const { NC, appState, data } = crm();
  const a = await NC.addAccount('Compte Fictif', '@fictif');
  const e = await NC.launch(a.id, '12,5', '2026-12-27');
  assert.deepEqual([e.amount, e.buyRate, e.costDzd, e.category, e.note, e.uid], [12.5, 240, 3000, 'Pub pour nous', 'Pub pour nous — Compte Fictif', 'u1']);
  assert.equal(data.usdtExpenses[e.id].costDzd, 3000);
  assert.deepEqual(Object.keys(data).sort(), ['products', 'usdtExpenses']);
  assert.equal(appState.usdtExpenses.length, 1);
});

test('employé : réglages illisibles → dernier achat de dollars ; il ne voit pas les DA', async () => {
  const { NC, appState } = crm();
  appState.session = { type: 'employee' }; appState.globalConfig = null;
  const a = await NC.addAccount('Compte Fictif');
  assert.equal((await NC.launch(a.id, 10, '2026-12-27')).costDzd, 2320);
  assert.doesNotMatch(NC.html(), /2320|DA</);
  appState.usdPurchases = [];
  await assert.rejects(NC.launch(a.id, 10, '2026-12-27'), /Taux d'achat inconnu/);
});

test('refus et annulation', async () => {
  const { NC, appState, data } = crm();
  const a = await NC.addAccount('Compte Fictif');
  await assert.rejects(NC.addAccount('compte fictif'), /existe/);
  for (const [usd, date] of [[0, '2026-12-27'], [-3, '2026-12-27'], [5, '2026-12-28'], [5, '2026-02-30']]) await assert.rejects(NC.launch(a.id, usd, date));
  appState.globalConfig.ext = { closures: { '2026-11': { locked: true } } };
  await assert.rejects(NC.launch(a.id, 5, '2026-11-30'), /clôturé/);
  const e = await NC.launch(a.id, 5, '2026-12-20');
  await NC.cancel(e.id);
  assert.equal(data.usdtExpenses[e.id]._deleted, true);
  assert.equal(NC.spends(a.id).length, 0);
});
