// Tests de « Nos comptes » : données fictives, aucun accès au vrai projet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const read = (f) => fs.readFileSync(new URL('../../assets/js/' + f, import.meta.url), 'utf8');

function crm() {
  const appState = { clients: [{ id: 'c1', name: 'Client Fictif' }], transactions: [], usdPurchases: [{ id: 'u1', date: '2026-12-01', rate: 232 }], expenses: [], globalConfig: { rates: { buy: 240 } }, session: null };
  let n = 0;
  const X = { esc: (s) => String(s ?? ''), js: String, fmt: (v) => v + ' DA', usd: (v) => v + ' $', fmtDate: String, today: () => '2026-12-27', uid: (p) => p + '_' + (++n), save() {}, log() {}, toast() {}, txRate: (t) => t.buyRate || 240 };
  const window = { Ext: X };
  const ctx = { window, Ext: X, appState, document: { addEventListener() {}, getElementById: () => null }, getTransactionBuyRate: X.txRate, getLegacyBuyRate: () => 240 };
  vm.createContext(ctx);
  vm.runInContext(read('nos-comptes.js'), ctx);
  ctx.isOwnSale = window.isOwnSale;
  vm.runInContext(read('calculations.js'), ctx);
  return { NC: window.NosComptes, window, appState };
}
const RANGE = ['2026-12-01', '2026-12-31'];

test('sponsor sur notre compte : même bénéfice net qu\'un coût, classé en charge, sans vente', () => {
  const { NC, window, appState } = crm();
  const a = NC.addAccount('Compte Fictif', '@fictif');
  assert.ok(NC.isOwn(a.id));
  assert.ok(!NC.isOwn('c1'));
  appState.transactions = [
    { id: 't1', clientId: 'c1', date: '2026-12-10', priceDzd: 3000, amount: 10, buyRate: 240 },
    { id: 't2', clientId: a.id, date: '2026-12-11', priceDzd: 0, amount: 5, buyRate: 240, ownAccount: true },
  ];
  const p = window.getProfitSummaryYmd(...RANGE);
  assert.deepEqual([p.revenue, p.cost, p.usdtExpensesDzd, p.netProfit, p.txCount], [3000, 2400, 1200, -600, 1]);
  assert.equal(NC.history()[0].dzd, 1200);
  appState.transactions.push({ id: 't0', clientId: a.id, date: '2026-11-05', priceDzd: 0, amount: 2, buyRate: 240, ownAccount: true },
    { id: 't9', clientId: 'c1', date: '2026-11-06', priceDzd: 2000, amount: 8, buyRate: 240 },
    { id: 't8', clientId: 'c1', date: '2026-11-29', priceDzd: 9999, amount: 1, buyRate: 240 });   // après le 27 : hors comparaison
  appState.openSponsors = [{ id: 's1', clientId: a.id, ownAccount: true, status: 'active', buyRate: 240 }];
  appState.openSponsorDays = [{ sponsorId: 's1', date: '2026-12-26', usd: 1 }];
  const r = NC.roi('2026-12-27');
  assert.deepEqual([r.now.dzd, r.now.ventes, r.prev.dzd, r.prev.ventes], [1440, 3000, 480, 2000]);
  assert.match(NC.html(), /Retour sur investissement/);
  appState.session = { type: 'employee' };
  assert.doesNotMatch(NC.html(), /1200|DA</);
});

test('nom déjà utilisé refusé ; taux d\'achat illisible → dernier achat de dollars', () => {
  const { NC, appState } = crm();
  assert.throws(() => NC.addAccount('client fictif'), /existe/);
  appState.globalConfig = null;
  assert.equal(NC.buyRate(), 232);
});
