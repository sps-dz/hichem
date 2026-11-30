// Charge les VRAIS scripts du CRM (dans l'ordre d'index.html), avec le vrai SDK Firestore (compat),
// branché sur l'émulateur local et les vraies règles firestore.rules. Données inventées, aucun accès en ligne.
// Seuls le DOM, IndexedDB et la coupure réseau sont simulés.
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { webcrypto } from "node:crypto";
import vm from "node:vm";

const ROOT = new URL("../../", import.meta.url);
const req = createRequire(new URL("studio/tests/rules/package.json", ROOT));
const rut = req("@firebase/rules-unit-testing");
req("firebase/firestore").setLogLevel("silent");

export const text = (f) => readFileSync(new URL(f, ROOT), "utf8");
const html = text("index.html");
export const scripts = [...html.matchAll(/<script src="(assets\/js\/[^"?]+)/g)].map((m) => m[1]);
export const rules = text("firestore.rules");
// L'adresse admin est lue dans les règles : rien n'est recopié ici.
const ADMIN = rules.match(/isAuthenticatedAdmin\(\)\s*\{[\s\S]*?'([^']+@[^']+)'/)[1];
export const clone = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
const sources = scripts.map((f) => new vm.Script(text(f), { filename: f }));

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function until(fn, label = "condition", ms = 8000) {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error("délai dépassé : " + label);
    await sleep(20);
  }
}

export async function makeEnv() {
  return rut.initializeTestEnvironment({ projectId: "demo-crm", firestore: { host: "127.0.0.1", port: 8080, rules } });
}
export async function admin(env, fn) {
  let out;
  await env.withSecurityRulesDisabled(async (c) => { out = await fn(c.firestore()); });
  return out;
}
export const read = (env, path) => admin(env, async (db) => { const s = await db.doc(path).get(); return s.exists ? s.data() : undefined; });
export const list = (env, col) => admin(env, async (db) => (await db.collection(col).get()).docs.map((d) => d.data()));
export const write = (env, path, data) => admin(env, (db) => db.doc(path).set(data));

export async function seed(env, { ext = {}, docs = {} } = {}) {
  await env.clearFirestore();
  const base = {
    "users/U1": { data: {
      globalConfig: { rates: { buy: 250, sell: 340 }, redotpay: { rate: 248 }, ccp: { number: "TEST" }, ext: { studioBookings: [], productShoots: [], legacyBuyRate: 250, ...ext } },
      settings: { storageMode: "cloud", autoSaveEnabled: true }, manualBalances: { liquide: 1000000, baridimob: 500000, usdt: 2000 },
    } },
    "clients/C1": { id: "C1", name: "Client Test", unpaid: 10000, totalSpent: 10000, debtStartDate: "2026-01-05" },
    "transactions/T1": { id: "T1", clientId: "C1", clientName: "Client Test", offerName: "O", priceDzd: 10000, amount: 20, buyRate: 250, paid: false, status: "active", date: "2026-01-05", createdAt: Date.UTC(2026, 0, 5, 10) },
    ...docs,
  };
  for (const [path, d] of Object.entries(base)) await write(env, path, path.startsWith("users/") ? d : { uid: "U1", updatedAt: 1, ...d });
}

/** localStorage complet (length, key) ; partagé entre deux « ouvertures » pour simuler le même appareil. */
export class Store {
  m = new Map(); full = false;
  get length() { return this.m.size; }
  key(i) { return [...this.m.keys()][i] ?? null; }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) { if (this.full && k.startsWith("hsSyncOp:")) throw new Error("QuotaExceededError"); this.m.set(k, String(v)); }
  removeItem(k) { this.m.delete(k); }
  get ops() { return [...this.m.keys()].filter((k) => k.startsWith("hsSyncOp:")).length; }
}

const failure = (code) => Object.assign(new Error(code), { code });

/** Vrai Firestore, avec coupures réseau simulées et objets convertis (le SDK refuse ceux d'un autre contexte vm). */
function wrapDb(real, net) {
  const query = (q) => ({
    onSnapshot(opts, next, error) {
      const deliver = (snap) => { if (net.paused) net.waiting.push(() => next(snap)); else next(snap); };
      const path = q.path || net.lastCol;
      if (net.cacheFirst) next({ exists: false, data: () => undefined, docs: [], metadata: { fromCache: true } });
      if (net.offlineStart) return () => {};
      let stop = () => {};
      const open = () => { stop = q.onSnapshot(opts, deliver, error); };
      if (net.gate) net.gate(path, open); else open();
      return () => stop();
    },
  });
  return {
    collection(name) {
      const col = real.collection(name);
      return {
        doc: (id) => Object.assign(query(col.doc(id)), { real: col.doc(id) }),
        where: (...a) => { const q = col.where(...a); return { onSnapshot: (...x) => { net.lastCol = name; return query(q).onSnapshot(...x); } }; },
      };
    },
    async runTransaction(fn) {
      net.attempts++;
      if (net.offline) throw failure("unavailable");
      const out = await real.runTransaction((tx) => fn({
        get: (r) => tx.get(r.real),
        set: (r, d) => { net.writes.push(r.real.path); tx.set(r.real, clone(d)); },
        delete: (r) => { net.writes.push("suppr " + r.real.path); tx.delete(r.real); },
      }));
      if (net.loseAck) { net.loseAck = false; throw failure("unavailable"); }
      return out;
    },
  };
}

function makeDom() {
  const els = {};
  const el = (id) => {
    const e = {
      id, value: "", checked: false, textContent: "", innerHTML: "", disabled: false, style: {}, dataset: {}, className: "", options: [], children: [], files: [],
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      appendChild(c) { if (c?.id) els[c.id] = c; return c; }, insertBefore(c) { if (c?.id) els[c.id] = c; return c; }, removeChild() {}, remove() { delete els[this.id]; },
      setAttribute() {}, getAttribute: () => null, addEventListener() {}, removeEventListener() {}, querySelector: () => null, querySelectorAll: () => [],
      closest: () => el("zz"), contains: () => false, focus() {}, click() {}, checkValidity: () => true, reportValidity() {}, scrollIntoView() {}, getContext: () => ({}), insertAdjacentHTML() {},
      firstChild: null,
    };
    Object.defineProperty(e, "parentNode", { get() { return (e._p ??= el("")); } });
    return e;
  };
  return { els, el };
}

function fakeIndexedDB(m) {
  const ask = (fn) => {
    const r = {};
    r.result = fn();
    return r;
  };
  return {
    open() {
      const r = { result: { objectStoreNames: { contains: () => true }, transaction() {
        const t = { objectStore: () => ({
          getAll: () => ask(() => [...m.values()].map(clone)), get: (id) => ask(() => clone(m.get(id))),
          put: (rec) => ask(() => { m.set(rec.id, clone(rec)); return rec.id; }), delete: (id) => ask(() => { m.delete(id); }),
        }) };
        setImmediate(() => t.oncomplete?.());
        return t;
      } } };
      setImmediate(() => r.onsuccess?.());
      return r;
    },
  };
}

/** Ouvre le CRM comme dans un navigateur. who : "admin", ou l'identifiant d'un employé. */
export async function openApp(env, { who = "admin", store = new Store(), now = null, net = {}, wait = true, backups = new Map() } = {}) {
  net = Object.assign({ offline: false, loseAck: false, paused: false, waiting: [], writes: [], attempts: 0 }, net);
  const isAdmin = who === "admin";
  const ctxEnv = isAdmin ? env.authenticatedContext("U1", { email: ADMIN }) : env.unauthenticatedContext();
  const db = wrapDb(ctxEnv.firestore(), net);
  const dom = makeDom(), toasts = [], confirms = [], handlers = {};
  const user = isAdmin ? { uid: "U1", email: ADMIN, isAnonymous: false } : null;
  const authObj = { currentUser: user, setPersistence: async () => {}, onAuthStateChanged: () => () => {}, signOut: async () => {} };
  const answer = { value: true };
  class FakeDate extends Date {
    constructor(...a) { if (!a.length && now !== null) super(now); else super(...a); }
    static now() { return now ?? Date.now(); }
  }
  const blocked = (n) => function () { throw new Error("réseau interdit dans les tests : " + n); };
  const document = {
    readyState: "loading", getElementById: (id) => dom.els[id] || null, createElement: () => dom.el(""), createTextNode: () => ({}), querySelector: () => null, querySelectorAll: () => [],
    addEventListener() {}, removeEventListener() {}, dispatchEvent() {}, write() {}, body: dom.el("body"), head: dom.el("head"), documentElement: dom.el("html"), cookie: "",
  };
  const g = {
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} }, document, localStorage: store, sessionStorage: new Store(),
    firebase: { apps: [], initializeApp() { this.apps.push(1); }, auth: Object.assign(() => authObj, { Auth: { Persistence: { LOCAL: "l" } } }), firestore: () => Object.assign(db, { settings() {}, enablePersistence: async () => {} }), storage: () => ({}) },
    navigator: { language: "fr", userAgent: "node", get onLine() { return !net.offline; } },
    location: { hostname: "exemple.test", href: "https://exemple.test/", search: "", hash: "", protocol: "https:", origin: "https://exemple.test", pathname: "/", reload() {} },
    setTimeout: () => 1, clearTimeout() {}, setInterval: () => 1, clearInterval() {}, requestAnimationFrame: () => 0,
    fetch: blocked("fetch"), XMLHttpRequest: blocked("XHR"), WebSocket: blocked("WebSocket"), Date: FakeDate, crypto: webcrypto, TextEncoder, URL, URLSearchParams, Blob,
    getComputedStyle: () => ({ display: "block" }), confirm: (m) => { confirms.push(m); return answer.value; }, prompt: () => "motif", alert() {},
    CustomEvent: class {}, Event: class {}, MutationObserver: class { observe() {} }, Chart: class { destroy() {} }, Sortable: { create() {} }, open() {},
    matchMedia: () => ({ matches: false, addEventListener() {}, addListener() {} }),
    addEventListener: (n, f) => (handlers[n] ??= []).push(f), removeEventListener() {}, dispatchEvent() {}, innerWidth: 1200, scrollTo() {}, history: { replaceState() {}, pushState() {} },
    FileReader: class { readAsText(f) { this.onload({ target: { result: f.text } }); } },
    indexedDB: fakeIndexedDB(backups),
  };
  g.window = g; g.self = g;
  const ctx = vm.createContext(g);
  for (const s of sources) s.runInContext(ctx);
  g.showToast = (m, t) => toasts.push((t || "info") + ": " + m);
  if (!isAdmin) { g.appState.adminUid = "U1"; g.appState.session = { type: "employee", employeeId: who, name: "Employé Test", permissions: {} }; }
  const app = {
    w: g, net, store, toasts, confirms, answer, handlers, backups, dom,
    get S() { return g.appState; },
    get sync() { return g.CrmSync.info(); },
    fields(o) { for (const [k, v] of Object.entries(o)) dom.els[k] = Object.assign(dom.els[k] || dom.el(k), typeof v === "boolean" ? { checked: v } : { value: String(v) }); },
    pay(amount) { app.fields({ paymentClientId: "C1", paymentAmount: amount, paymentMethod: "Cash", paymentNote: "" }); g.addPayment(); },
    debt: () => g.appState.clients.find((c) => c.id === "C1")?.unpaid,
    async load() { await g.loadFromCloud(); if (wait) await until(() => app.sync.ready, "données chargées"); },
    /** Attend que tout soit envoyé (ou refusé). */
    async sent() { await g.CrmSync.flush(); await until(() => app.sync.pending === 0, "envoi"); await sleep(60); },
    async online() { net.offline = false; net.paused = false; net.waiting.splice(0).forEach((f) => f()); await app.sent(); },
    close() { g.CrmSync.stop(); },
  };
  await app.load();
  return app;
}
