// Tests du lien Emails Meta → CRM : analyse des emails (tools/gmail-meta/Code.gs)
// et rattachement aux clients / tâches (assets/js/meta-mail.js).
// Données 100 % fictives (même structure que les vrais emails Meta).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
const j = (x) => JSON.parse(JSON.stringify(x));   // objets créés dans le bac à sable vm
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function loadGs() {
  const mod = { exports: {} };
  const ctx = vm.createContext({ module: mod, Buffer, console });
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'tools/gmail-meta/Code.gs'), 'utf8'), ctx);
  return mod.exports;
}
function loadCrm(state) {
  const win = { appState: state };
  win.Ext = { esc: (s) => String(s), js: (s) => String(s), registerTab() {}, toast() {}, log() {}, save() {}, actor: () => 'test',
    fmtDate: (s) => s, month: () => '2026-12' };
  const ctx = vm.createContext({ window: win, Ext: win.Ext, appState: state, document: { addEventListener() {}, getElementById: () => null }, localStorage: { getItem: () => null, setItem() {} }, console });
  ctx.window.addEventListener = () => {};
  vm.runInContext(fs.readFileSync(path.join(ROOT, 'assets/js/meta-mail.js'), 'utf8'), ctx);
  return win.MetaMail._test;
}

const b64 = (s) => encodeURIComponent(Buffer.from(s).toString('base64'));
function approvalHtml(ads, subject = 'Vos publicités ont été approuvées') {
  const main = b64('/adsmanager/manage/ads?act=111222333444555&nav_source=email_ad_review&selected_ad_ids=900000001%2C900000002');
  const cards = ads.map((a, i) =>
    `<a href="https://business.facebook.com/aymt/offsite/?c=1&amp;p=review_decision_ad&amp;b=${b64('https://www.facebook.com/ads/manage/delegate/adgroup/?adgroup_id=90000000' + (i + 1) + '&referrer=email_ad_review')}">img</a>` +
    `<div style="font-size: 17px; color: #050505; overflow: hidden; max-height: 20px; word-break: break-all">${a[0]}</div><div style="padding-bottom: 2px"></div>` +
    `<div style="font-size: 15px; color: #65676B; max-height: 40px; word-break: break-all">${a[1]}</div>`).join('');
  return `<html><body><td class="tp_headline">${subject}</td><a href="https://business.facebook.com/aymt/offsite/?c=1&amp;p=CTA_MAIN&amp;b=${main}">Afficher</a>` +
    `<b>Approuvées</b><div>Ces ${ads.length} publicités sont planifiées ou en cours de diffusion</div>${cards}` +
    `<td>Cet e-mail a été envoyé à quelqu'un@example.com</td></body></html>`;
}
const RECEIPT_TEXT = `Bonjour,\n\nCeci n’est pas une facture\n\nRécapitulatif du paiementMontant facturé : 10,06 $US (USD) Période : 10 déc. 2026, 00:00 - 12 déc. 2026, 19:22 Type de produit : Meta publicités Motif de la facturation : Aucune raison disponible. Moyen de paiement : Visa ···· 0000 Numéro de référence : ABC123XYZ\n\nCampagne: Lina ShopRésultats: 4416 (Impressions) Montant: 2,55 $USCampagne: Atelier NoorRésultats: 5411 (Impressions) Montant: 5,43 $USCampagne: inconnu xyzRésultats: 1837 (Impressions) Montant: 2,08 $US\n\nTAX: TOTAL: 10,06 $US (USD)\n\nNuméro de transaction : 111-222\n`;

test('classification des sujets Meta', () => {
  const G = loadGs();
  assert.equal(G.classify('Votre publicité a été approuvée', ''), 'approved');
  assert.equal(G.classify('Vos publicités ont été approuvées', ''), 'approved');
  assert.equal(G.classify('Votre publicité n’a pas été approuvée', ''), 'rejected');
  assert.equal(G.classify("Your ad wasn't approved", ''), 'rejected');
  assert.equal(G.classify('Votre reçu pour les publicités Meta (Identifiant du compte : 123456789)', ''), 'receipt');
  assert.equal(G.classify('Votre accès aux publicités a été restreint', ''), 'restricted');
  assert.equal(G.classify('Le paiement de vos publicités a échoué', ''), 'payment_failed');
  assert.equal(G.classify('Votre modèle de message WhatsApp a été rejeté', ''), null);
  assert.equal(G.classify('On vous invite à gérer la Page de X', ''), null);
});

test('pub approuvée : noms des pubs, identifiants et compte', () => {
  const G = loadGs();
  const ev = G.parseMetaEmail({ id: 'm1', subject: 'Vos publicités ont été approuvées', dateMs: Date.UTC(2026, 11, 12, 17), html: approvalHtml([['LINA SHOP promo', 'Livraison 58 wilayas'], ['atelier_noor22', '#handmade']]), text: '' });
  assert.equal(ev.type, 'approved');
  assert.equal(ev.date, '2026-12-12');
  assert.equal(ev.account, '111222333444555');
  assert.deepEqual(j(Array.from(ev.adIds)), ['900000001', '900000002']);
  assert.deepEqual(j(ev.ads.map((a) => a.name)), ['LINA SHOP promo', 'atelier_noor22']);
  assert.equal(ev.ads[0].text, 'Livraison 58 wilayas');
  assert.equal(ev.handled, false);
});

test('reçu : total, compte et détail par campagne', () => {
  const G = loadGs();
  const ev = G.parseMetaEmail({ id: 'm2', subject: 'Votre reçu pour les publicités Meta (Identifiant du compte : 987654321012)', dateMs: Date.UTC(2026, 11, 12), html: '', text: RECEIPT_TEXT });
  assert.equal(ev.type, 'receipt');
  assert.equal(ev.account, '987654321012');
  assert.equal(ev.totalUsd, 10.06);
  assert.deepEqual(j(ev.campaigns.map((c) => [c.name, c.usd, c.results])), [['Lina Shop', 2.55, 4416], ['Atelier Noor', 5.43, 5411], ['inconnu xyz', 2.08, 1837]]);
  assert.equal(ev.reference, 'ABC123XYZ');
});

test('emails Meta sans intérêt ignorés', () => {
  const G = loadGs();
  assert.equal(G.parseMetaEmail({ id: 'm3', subject: 'On vous invite à gérer la Page de X', dateMs: 0, html: '<p>x</p>', text: '' }), null);
});

test('conversion au format Firestore REST', () => {
  const G = loadGs();
  assert.deepEqual(JSON.parse(JSON.stringify(G.toValue({ a: 1, b: 2.5, c: 'x', d: [true], e: null }))), { mapValue: { fields: { a: { integerValue: '1' }, b: { doubleValue: 2.5 }, c: { stringValue: 'x' }, d: { arrayValue: { values: [{ booleanValue: true }] } }, e: { nullValue: null } } } });
});

const STATE = () => ({
  clients: [{ id: 'c1', name: 'Lina Shop', readableId: 'CL-0012' }, { id: 'c2', name: 'Atelier Noor' }, { id: 'c3', name: 'Lina' }, { id: 'c4', name: 'Kahina Paris' }],
  todoTransactions: [
    { id: 't1', clientId: 'c1', status: 'pending' },
    { id: 't2', clientId: 'c2', status: 'pending' }, { id: 't3', clientId: 'c2', status: 'pending' },
    { id: 't4', clientId: 'c4', status: 'in_progress' }
  ]
});

test('rattachement client : mots entiers, nom collé, code client', () => {
  const T = loadCrm(STATE());
  const s = STATE();
  assert.equal(T.matchClient('LINA SHOP promo hiver', s.clients).client.id, 'c1');
  assert.equal(T.matchClient('LINA SHOP promo hiver', s.clients).sure, true);
  assert.equal(T.matchClient('atelier_noor22 #handmade', s.clients).client.id, 'c2');
  assert.equal(T.matchClient('promo CL0012 décembre', s.clients).score, 100);
  assert.equal(T.matchClient('Lina promo', s.clients).client.id, 'c3');
  assert.equal(T.matchClient('V GRIS jogging KahinaParis', s.clients).client.id, 'c4');
  assert.equal(T.matchClient('PHOTOS jogging hiver', s.clients).client, null);
});

test('automatique seulement si client sûr ET une seule tâche en attente', () => {
  const s = STATE();
  const T = loadCrm(s);
  const ev = { type: 'approved', handled: false, ads: [{ name: 'LINA SHOP promo', text: '' }, { name: 'atelier noor', text: '' }, { name: 'Kahina Paris', text: '' }] };
  const plan = T.autoPlan(ev, s);
  assert.deepEqual(j(plan.map((p) => p.todoId)), ['t1']);         // c2 a deux tâches, c4 n'en a pas en attente
  assert.deepEqual(j(T.autoPlan({ ...ev, handled: true }, s)), []);
  assert.deepEqual(j(T.autoPlan({ ...ev, type: 'rejected' }, s)), []);   // un refus n'est jamais appliqué seul
});

test('dépense Meta réelle par client depuis les reçus', () => {
  const s = STATE();
  const T = loadCrm(s);
  const G = loadGs();
  const ev = G.parseMetaEmail({ id: 'm2', subject: 'Votre reçu pour les publicités Meta (Identifiant du compte : 987654321012)', dateMs: Date.UTC(2026, 11, 12), html: '', text: RECEIPT_TEXT });
  const sp = T.spendByClient([ev], s, '2026-12');
  assert.equal(sp.byClient.c1, 2.55);
  assert.equal(sp.byClient.c2, 5.43);
  assert.equal(sp.unmatched, 2.08);
  assert.deepEqual(j(T.spendByClient([ev], s, '2026-11').byClient), {});
});
