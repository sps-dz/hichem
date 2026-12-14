#!/usr/bin/env node
// =====================================================================
//  tools/crm-donnees.mjs — lecture SEULE des chiffres du CRM pour les agents
//
//  Usage (aucune installation, Node 18+) :
//    node tools/crm-donnees.mjs resume                 → bilan du mois en cours
//    node tools/crm-donnees.mjs resume --mois 2026-11  → bilan d'un mois
//    node tools/crm-donnees.mjs resume --depuis 2026-10-01 --jusqua 2026-12-31
//    node tools/crm-donnees.mjs exporter --mois 2026-11 → fichier JSON détaillé dans donnees/
//    ... --fichier sauvegarde.json   → utilise une sauvegarde du CRM au lieu de Firestore
//    ... --frais                     → ignore le cache du jour et relit Firestore
//    ... --max 4000                  → plafond de lectures Firestore pour ce lancement
//
//  Règles :
//    • Lecture seule : ce script n'écrit JAMAIS dans Firestore.
//    • Quota gratuit = 50 000 lectures/jour partagées avec le CRM : période limitée
//      (1 mois par défaut), plafond de lectures, cache du jour dans donnees/.
//    • donnees/ est ignoré par git : les vrais chiffres ne doivent jamais être publiés.
//    • Les réglages admin (fiches RH, congés, absences justifiées, nouveau départ
//      comptable, soldes d'ouverture) sont dans users/{uid}, inaccessible sans le
//      compte admin : pour eux, il faut une sauvegarde du CRM (--fichier).
// =====================================================================
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, 'donnees');
const CACHE_DIR = path.join(OUT_DIR, 'cache');

// Collections avec une date 'AAAA-MM-JJ' (lues seulement sur la période)
const DATED = ['transactions', 'payments', 'expenses', 'usdPurchases', 'usdtExpenses', 'employeePayments', 'todoTransactions'];
// Petites collections lues en entier
const FULL = ['clients', 'employees'];
const SECRET_KEY = /pass|salt|hash|pin|token|secret|apikey/i;

// ---------- arguments ----------
const args = process.argv.slice(2);
const cmd = args[0] && !args[0].startsWith('--') ? args[0] : 'resume';
function opt(name, def) {
  const i = args.indexOf('--' + name);
  if (i < 0) return def;
  const v = args[i + 1];
  return v && !v.startsWith('--') ? v : true;
}
const pad = (n) => String(n).padStart(2, '0');
const today = new Date();
const todayStr = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
function monthRange(m) {
  if (!/^\d{4}-\d{2}$/.test(m)) fail(`--mois attend AAAA-MM (reçu : ${m})`);
  const [y, mo] = m.split('-').map(Number);
  const last = new Date(y, mo, 0).getDate();
  return [`${m}-01`, `${m}-${pad(last)}`];
}
let from, to;
if (opt('depuis') || opt('jusqua')) {
  from = opt('depuis', '2000-01-01'); to = opt('jusqua', todayStr);
} else {
  [from, to] = monthRange(opt('mois', todayStr.slice(0, 7)));
}
for (const d of [from, to]) if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) fail(`date invalide : ${d} (format AAAA-MM-JJ)`);
const MAX_READS = Number(opt('max', 5000));
const FRESH = !!opt('frais', false);
const FILE = opt('fichier', null);

function fail(msg) { console.error('ERREUR : ' + msg); process.exit(1); }

// ---------- Firestore REST (lecture anonyme, autorisée par les règles) ----------
let reads = 0;
function firebaseConfig() {
  const src = fs.readFileSync(path.join(ROOT, 'assets/js/firebase-init.js'), 'utf8');
  const apiKey = (src.match(/apiKey:\s*["']([^"']+)/) || [])[1];
  const projectId = (src.match(/projectId:\s*["']([^"']+)/) || [])[1];
  if (!apiKey || !projectId) fail('configuration Firebase introuvable dans assets/js/firebase-init.js');
  return { apiKey, projectId };
}
function decode(v) {
  if (!v || typeof v !== 'object') return null;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('booleanValue' in v) return v.booleanValue;
  if ('nullValue' in v) return null;
  if ('timestampValue' in v) return v.timestampValue;
  if ('referenceValue' in v) return v.referenceValue;
  if ('geoPointValue' in v) return v.geoPointValue;
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(decode);
  if ('mapValue' in v) return decodeFields(v.mapValue.fields || {});
  return null;
}
function decodeFields(f) { const o = {}; for (const k in f) o[k] = decode(f[k]); return o; }

async function runQuery(cfg, col, dated) {
  const remaining = MAX_READS - reads;
  if (remaining <= 0) fail(`plafond de ${MAX_READS} lectures atteint (option --max pour l'augmenter, quota 50 000/jour partagé avec le CRM)`);
  const q = { from: [{ collectionId: col }], limit: remaining + 1 };
  if (dated) {
    q.where = { compositeFilter: { op: 'AND', filters: [
      { fieldFilter: { field: { fieldPath: 'date' }, op: 'GREATER_THAN_OR_EQUAL', value: { stringValue: from } } },
      { fieldFilter: { field: { fieldPath: 'date' }, op: 'LESS_THAN_OR_EQUAL', value: { stringValue: to } } },
    ] } };
  }
  const url = `${process.env.CRM_FIRESTORE_BASE || 'https://firestore.googleapis.com'}/v1/projects/${cfg.projectId}/databases/(default)/documents:runQuery?key=${cfg.apiKey}`;
  let res;
  try {
    res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ structuredQuery: q }) });
  } catch (e) {
    fail(`Firestore injoignable (${e.cause?.code || e.message}). Session cloud : autorisez l'accès réseau à firestore.googleapis.com, ou utilisez --fichier avec une sauvegarde du CRM.`);
  }
  const body = await res.json().catch(() => null);
  if (res.status === 429 || (body && JSON.stringify(body).includes('RESOURCE_EXHAUSTED'))) fail('quota Firestore du jour épuisé (50 000 lectures). Réessayez demain ou utilisez --fichier.');
  if (!res.ok || !Array.isArray(body)) fail(`Firestore a refusé la lecture de « ${col} » (HTTP ${res.status}) : ${JSON.stringify(body).slice(0, 300)}`);
  const docs = body.filter((r) => r.document).map((r) => ({ id: r.document.name.split('/').pop(), ...decodeFields(r.document.fields || {}) }));
  reads += Math.max(1, docs.length);
  if (docs.length > remaining) fail(`« ${col} » dépasse le plafond de ${MAX_READS} lectures : réduisez la période ou augmentez --max.`);
  return docs;
}

async function loadCol(cfg, col, dated) {
  const key = dated ? `${col}_${from}_${to}` : col;
  const file = path.join(CACHE_DIR, key + '.json');
  if (!FRESH && fs.existsSync(file)) {
    const c = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (c.day === todayStr) return c.docs;
  }
  const docs = await runQuery(cfg, col, dated);
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ day: todayStr, docs }));
  return docs;
}

function clean(docs, uid) {
  return docs.filter((d) => !d._deleted && (!uid || !d.uid || d.uid === uid)).map((d) => {
    const o = {};
    for (const k in d) if (!SECRET_KEY.test(k) && k !== '_syncAt') o[k] = d[k];
    return o;
  });
}
function majorityUid(docs) {
  const n = {};
  for (const d of docs) if (d.uid) n[d.uid] = (n[d.uid] || 0) + 1;
  return Object.keys(n).sort((a, b) => n[b] - n[a])[0] || null;
}

async function loadAll() {
  const data = {};
  let source;
  if (FILE) {
    const raw = JSON.parse(fs.readFileSync(path.resolve(String(FILE)), 'utf8'));
    for (const col of [...FULL, ...DATED]) {
      const arr = Array.isArray(raw[col]) ? raw[col] : [];
      data[col] = clean(DATED.includes(col) ? arr.filter((d) => d.date >= from && d.date <= to) : arr, null);
    }
    data._ext = raw.globalConfig?.ext || null;
    source = `sauvegarde ${path.basename(String(FILE))}`;
  } else {
    const cfg = firebaseConfig();
    const rawClients = await loadCol(cfg, 'clients', false);
    const uid = process.env.CRM_UID || opt('uid', null) || majorityUid(rawClients);
    data.clients = clean(rawClients, uid);
    data.employees = clean(await loadCol(cfg, 'employees', false), uid);
    for (const col of DATED) data[col] = clean(await loadCol(cfg, col, true), uid);
    data._ext = null;
    source = `Firestore en direct (lecture seule) — ${reads} lecture(s) ce lancement${reads === 0 ? ' (cache du jour)' : ''}`;
  }
  return { data, source };
}

// ---------- calculs ----------
const num = (v) => (typeof v === 'number' && isFinite(v) ? v : Number(v) || 0);
const da = (n) => Math.round(n).toLocaleString('fr-FR').replace(/ | /g, ' ') + ' DA';
const usd = (n) => (Math.round(n * 100) / 100).toLocaleString('fr-FR').replace(/ | /g, ' ') + ' $';
function sumBy(arr, keyFn, valFn) {
  const o = {};
  for (const x of arr) { const k = keyFn(x) || '(non précisé)'; o[k] = (o[k] || 0) + valFn(x); }
  return Object.entries(o).sort((a, b) => b[1] - a[1]);
}

function summarize(data) {
  // priceDzd = prix de vente ; totalDzd = coût (dollars × taux d'achat) ; ids « tx-emp- » = tâches internes
  const all = data.transactions.filter((t) => !/^tx-emp-/.test(String(t.id || '')));
  const tx = all.filter((t) => t.status !== 'problem');
  const problems = all.length - tx.length;
  const sales = tx.reduce((s, t) => s + num(t.priceDzd), 0);
  const cost = tx.reduce((s, t) => s + num(t.totalDzd), 0);
  const profit = tx.reduce((s, t) => s + num(t.profit), 0);
  const dollars = tx.reduce((s, t) => s + num(t.amount), 0);
  const unpaidTx = tx.filter((t) => !t.paid);
  const pays = data.payments; // comme FinanceCore : tout paiement enregistré compte
  const exp = data.expenses;
  const buys = data.usdPurchases;
  const bought = buys.reduce((s, b) => s + num(b.amount), 0);
  const boughtDzd = buys.reduce((s, b) => s + num(b.totalDzd || num(b.amount) * num(b.rate)), 0);
  const paidSal = data.employeePayments.filter((p) => p.paid);
  const salaries = paidSal.reduce((s, p) => s + num(p.amount), 0);
  const debtors = data.clients.filter((c) => num(c.unpaid) > 0).sort((a, b) => num(b.unpaid) - num(a.unpaid));
  const advances = data.clients.filter((c) => num(c.unpaid) < 0);
  return { tx, problems, sales, cost, profit, paidSal, dollars, unpaidTx, pays, exp, buys, bought, boughtDzd, salaries, debtors, advances };
}

function printSummary(data, source) {
  const s = summarize(data);
  const L = [];
  L.push(`# Chiffres du CRM du ${from} au ${to}`);
  L.push(`Source : ${source}`);
  L.push('Chiffres recalculés à partir des lignes brutes : ils peuvent différer un peu des écrans');
  L.push('« Ma finance » / Comptabilité (nouveau départ comptable, soldes d\'ouverture non appliqués ici).');
  L.push('');
  L.push('## Ventes (sponsoring)');
  L.push(`- Ventes : ${s.tx.length} (+ ${s.problems} en « problème », exclues)`);
  L.push(`- Chiffre d'affaires : ${da(s.sales)}`);
  L.push(`- Dollars vendus : ${usd(s.dollars)}${s.dollars ? ` — prix moyen ${da(s.sales / s.dollars)} par $` : ''}`);
  L.push(`- Coût des dollars vendus : ${da(s.cost)}`);
  L.push(`- Bénéfice enregistré sur les ventes : ${da(s.profit)}${s.dollars ? ` — marge moyenne ${da(s.profit / s.dollars)} par $ (minimum décidé : 40 DA)` : ''}`);
  L.push(`- Ventes non payées sur la période : ${s.unpaidTx.length} (${da(s.unpaidTx.reduce((a, t) => a + num(t.priceDzd), 0))})`);
  L.push('');
  L.push('## Encaissements clients');
  L.push(`- Paiements : ${s.pays.length} pour ${da(s.pays.reduce((a, p) => a + num(p.amount), 0))}`);
  for (const [k, v] of sumBy(s.pays, (p) => p.account || p.method, (p) => num(p.amount))) L.push(`  - ${k} : ${da(v)}`);
  L.push('');
  L.push('## Dépenses');
  L.push(`- Frais : ${s.exp.length} pour ${da(s.exp.reduce((a, e) => a + num(e.amount), 0))}`);
  for (const [k, v] of sumBy(s.exp, (e) => e.category, (e) => num(e.amount)).slice(0, 10)) L.push(`  - ${k} : ${da(v)}`);
  L.push(`- Achats de dollars : ${s.buys.length} — ${usd(s.bought)} pour ${da(s.boughtDzd)}${s.bought ? ` (taux moyen ${da(s.boughtDzd / s.bought)} par $)` : ''}`);
  L.push(`- Dépenses USDT : ${data.usdtExpenses.length} — ${usd(data.usdtExpenses.reduce((a, e) => a + num(e.amount), 0))}`);
  L.push(`- Paie versée (salaires, primes, avances, frais) : ${s.paidSal.length} — ${da(s.salaries)}`);
  L.push('');
  L.push('## Clients (situation actuelle, toutes dates)');
  L.push(`- Clients : ${data.clients.length} — employés : ${data.employees.length}`);
  L.push(`- Clients qui doivent de l'argent : ${s.debtors.length} pour ${da(s.debtors.reduce((a, c) => a + num(c.unpaid), 0))}`);
  for (const c of s.debtors.slice(0, 10)) L.push(`  - ${c.name || c.id} : ${da(num(c.unpaid))}`);
  L.push(`- Clients avec une avance : ${s.advances.length} pour ${da(-s.advances.reduce((a, c) => a + num(c.unpaid), 0))}`);
  L.push('');
  if (!data._ext) L.push('Non disponible en direct : fiches RH, congés, absences justifiées, nouveau départ comptable et soldes d\'ouverture (réglages admin). Pour eux : sauvegarde du CRM + --fichier.');
  else L.push(`Réglages admin présents dans la sauvegarde : ${Object.keys(data._ext).join(', ') || 'aucun'}.`);
  L.push('Données personnelles : à garder dans cette conversation. Ne jamais les copier dans .claude/memoire ni dans un commit.');
  console.log(L.join('\n'));
}

// ---------- main ----------
const { data, source } = await loadAll();
if (cmd === 'resume') {
  printSummary(data, source);
} else if (cmd === 'exporter') {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const file = path.join(OUT_DIR, `crm_${from}_${to}.json`);
  fs.writeFileSync(file, JSON.stringify({ periode: { from, to }, source, ...data }, null, 1));
  console.log(`Export écrit : ${path.relative(ROOT, file)} (${source}). Dossier ignoré par git.`);
} else {
  fail(`commande inconnue « ${cmd} » (resume ou exporter)`);
}
