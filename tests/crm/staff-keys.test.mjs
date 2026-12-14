// Tests des clés employés (assets/js/staff-keys.js) avec un faux Firebase.
// Vérifie surtout que RIEN n'est cassé : la connexion principale n'est jamais touchée
// et aucune erreur ne remonte vers la connexion employé.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SRC = fs.readFileSync(path.join(ROOT, 'assets/js/staff-keys.js'), 'utf8');

function fakeFirebase(opts = {}) {
  const users = new Map(opts.users || []);           // email -> password
  const docs = new Map(opts.docs || []);             // uid -> data
  const log = [];
  const mainAuth = { currentUser: { uid: 'admin-uid' }, touched: false };
  let current = null, persistence = null;
  const secondaryAuth = {
    async setPersistence(p) { persistence = p; },
    async signInWithEmailAndPassword(e, p) {
      log.push('signIn');
      if (opts.offline) throw Object.assign(new Error('net'), { code: 'auth/network-request-failed' });
      if (!users.has(e) || users.get(e) !== p) throw Object.assign(new Error('x'), { code: 'auth/invalid-credential' });
      current = { uid: 'uid-' + e }; return { user: current };
    },
    async createUserWithEmailAndPassword(e, p) {
      log.push('create');
      if (users.has(e)) throw Object.assign(new Error('x'), { code: 'auth/email-already-in-use' });
      users.set(e, p); current = { uid: 'uid-' + e }; return { user: current };
    },
    async signOut() { log.push('signOut'); current = null; }
  };
  const app = {
    name: 'staffKeys', auth: () => secondaryAuth,
    firestore: () => ({ collection: (c) => ({ doc: (id) => ({
      async get() { log.push('get'); return { exists: docs.has(id) }; },
      async set(d) { log.push('set'); docs.set(id, d); }
    }) }) })
  };
  const apps = [{ name: '[DEFAULT]' }];
  const firebase = {
    apps, auth: { Auth: { Persistence: { NONE: 'none' } } },
    initializeApp(cfg, name) { log.push('init:' + name); apps.push(app); return app; }
  };
  return { firebase, users, docs, log, mainAuth, get persistence() { return persistence; } };
}
function load(fb) {
  const store = {};
  const win = {};
  const ctx = vm.createContext({ window: win, firebase: fb.firebase, firebaseConfig: { projectId: 'p' }, auth: fb.mainAuth,
    localStorage: { getItem: (k) => store[k] || null, setItem: (k, v) => { store[k] = v; } },
    TextEncoder, crypto: webcrypto, console: { warn() {}, log() {} } });
  win.firebase = fb.firebase;
  vm.runInContext(SRC, ctx);
  return { SK: win.StaffKeys, store };
}
const EMP = { id: 'emp_A1', login: 'ali', name: 'Ali' };

test('nouvel employé : compte créé, enregistré non validé, déconnecté ensuite', async () => {
  const fb = fakeFirebase(); const { SK, store } = load(fb);
  const r = await SK.ensure(EMP, 'secret');
  assert.equal(r.ok, true); assert.equal(r.created, true); assert.equal(r.registered, true);
  const d = [...fb.docs.values()][0];
  assert.equal(d.employeeId, 'emp_A1'); assert.equal(d.approved, false);
  assert.equal(fb.persistence, 'none');                         // jamais gardé connecté
  assert.equal(fb.log.at(-1), 'signOut');
  assert.ok(Object.keys(store).some((k) => k.startsWith('staffKey:')));
  assert.equal(fb.mainAuth.currentUser.uid, 'admin-uid');       // connexion principale intacte
});

test('mot de passe Firebase dérivé : pas le vrai, stable, long', async () => {
  const fb = fakeFirebase(); const { SK } = load(fb);
  await SK.ensure(EMP, 'secret');
  const pwd = [...fb.users.values()][0];
  assert.notEqual(pwd, 'secret'); assert.equal(pwd.length, 64);
  assert.equal(pwd, await SK._test.derivePassword('emp_A1', 'secret'));
  assert.equal(SK._test.emailOf('Emp A/1'), 'emp-empa1@staff.sponsor-crm.app');
});

test('deuxième fois sur le même appareil : aucun appel Firebase', async () => {
  const fb = fakeFirebase(); const { SK } = load(fb);
  await SK.ensure(EMP, 'secret'); const n = fb.log.length;
  const r = await SK.ensure(EMP, 'secret');
  assert.equal(r.step, 'deja-fait'); assert.equal(fb.log.length, n);
});

test('employé déjà enregistré sur un autre appareil : connexion, pas de nouvelle écriture', async () => {
  const fb0 = fakeFirebase(); const { SK: S0 } = load(fb0); await S0.ensure(EMP, 'secret');
  const fb = fakeFirebase({ users: fb0.users, docs: fb0.docs }); const { SK } = load(fb);
  const r = await SK.ensure(EMP, 'secret');
  assert.equal(r.ok, true); assert.ok(!r.created); assert.ok(!r.registered);
  assert.ok(!fb.log.includes('set'));
});

test('mot de passe employé changé : signalé, rien ne casse', async () => {
  const fb0 = fakeFirebase(); const { SK: S0 } = load(fb0); await S0.ensure(EMP, 'ancien');
  const fb = fakeFirebase({ users: fb0.users }); const { SK } = load(fb);
  const r = await SK.ensure(EMP, 'nouveau');
  assert.equal(r.ok, false); assert.equal(r.step, 'mot-de-passe-change');
  assert.equal(fb.log.at(-1), 'signOut');
});

test('hors ligne / erreur : aucune exception, réessai plus tard', async () => {
  const fb = fakeFirebase({ offline: true }); const { SK, store } = load(fb);
  const r = await SK.ensure(EMP, 'secret');
  assert.equal(r.ok, false); assert.equal(r.step, 'erreur');
  assert.equal(Object.keys(store).length, 0);                  // pas marqué fait → réessai
  assert.equal(fb.mainAuth.currentUser.uid, 'admin-uid');
});

test('données manquantes ou pas de Firebase : ignoré sans erreur', async () => {
  const fb = fakeFirebase(); const { SK } = load(fb);
  assert.equal((await SK.ensure(null, 'x')).step, 'skip');
  assert.equal((await SK.ensure(EMP, '')).step, 'skip');
});
