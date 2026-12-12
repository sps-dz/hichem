import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SRC = fs.readFileSync(path.join(ROOT, 'assets/js/quick-client.js'), 'utf8');
function load() {
  const meta = {}, logs = [];
  const win = { appState: { clients: [] } };
  const X = { uid: (p) => p + '_1', actor: () => 'test', log: (a) => logs.push(a), save() {}, meta: (id) => meta[id] || {},
    setMeta: (id, p) => { meta[id] = Object.assign(meta[id] || {}, p); } };
  win.Ext = X;
  const ctx = vm.createContext({ window: win, appState: win.appState, document: {} });
  vm.runInContext(SRC, ctx);
  return { Q: win.QuickClient, win, meta };
}
test('analyse nom / tel / instagram / ville', () => {
  const { Q } = load();
  const p = Q.parse('Sami Benali\n+213 555 12 34 56\n@sami.shop\nVille: Oran\nveut sponsoriser une page mode');
  assert.equal(p.name, 'Sami Benali'); assert.equal(p.phone, '0555123456');
  assert.equal(p.instagram, 'sami.shop'); assert.equal(p.city, 'Oran'); assert.match(p.notes, /page mode/);
});
test('champs étiquetés', () => {
  const { Q } = load();
  const p = Q.parse('Nom: Lina\nTél: 0661 00 11 22\nInstagram: @lina_style');
  assert.deepEqual([p.name, p.phone, p.instagram], ['Lina', '0661001122', 'lina_style']);
});
test('création + transcription + doublon', () => {
  const { Q, win, meta } = load();
  const r = Q.create('Sami\n0555123456');
  assert.equal(win.appState.clients.length, 1);
  assert.equal(meta[r.client.id].transcripts.length, 1);
  const d = Q.create('Sami Autre\n00213555123456');
  assert.ok(d.duplicate); assert.equal(win.appState.clients.length, 1);
  Q.create('Sami Autre\n00213555123456', { force: true });
  assert.equal(win.appState.clients.length, 1); assert.equal(meta[r.client.id].transcripts.length, 2);
});
test('nom manquant', () => { assert.ok(load().Q.create('   ').error); });
