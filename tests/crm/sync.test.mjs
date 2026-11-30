// Tests de la synchronisation du CRM : chaque cas reproduit une perte de données de l'audit.
// Lancement (émulateur Firestore sur le port 8080) : node --test --test-concurrency=1 tests/crm/
import { after, afterEach, before, test } from "node:test";
import assert from "node:assert/strict";
import { Store, clone, list, makeEnv, openApp, read, scripts, seed, sleep, until, write } from "./harness.mjs";

let env;
const opened = [];
async function open(opts) { const a = await openApp(env, opts); opened.push(a); return a; }
before(async () => { env = await makeEnv(); });
afterEach(() => { opened.splice(0).forEach((a) => a.close()); });
after(async () => { await env?.clearFirestore(); await env?.cleanup(); });

const ext = async () => (await read(env, "users/U1")).data.globalConfig.ext;
const amounts = async () => (await list(env, "payments")).map((p) => p.amount).sort((a, b) => a - b);
const bookingFields = { stuName: "Client Test", stuPhone: "", stuDate: "2030-01-10", stuStart: "10:00", stuDur: "2", stuKind: "photo", stuPrice: "30000", stuPaid: "12000", stuPaidAcc: "liquide", stuNote: "" };

// ---------------------------------------------------------------- fusion (sans base de données)

test("sync-core.js est chargé juste avant data-service.js", () => {
  const i = scripts.indexOf("assets/js/data-service.js");
  assert.equal(scripts[i - 1], "assets/js/sync-core.js");
});

test("fusion : 3 000 cas aléatoires", async () => {
  await seed(env);
  const { diff, apply, eq } = (await open()).w.CrmSync._pure;
  let s = 42;
  const rnd = (n) => { s = (s * 1103515245 + 12345) % 2147483648; return Math.floor((s / 2147483648) * n); };
  const value = (d) => {
    const k = rnd(d > 2 ? 4 : 6);
    if (k === 0) return rnd(5);
    if (k === 1) return "t" + rnd(4);
    if (k === 2) return rnd(2) === 1;
    if (k === 3) return null;
    if (k === 4) return Object.fromEntries(Array.from({ length: rnd(4) }, () => ["k" + rnd(5), value(d + 1)]));
    return [...new Set(Array.from({ length: rnd(4) }, () => rnd(6)))].map((id) => ({ id: "i" + id, v: value(d + 1) }));
  };
  const norm = (v) => Array.isArray(v) ? v.map(norm).sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1)) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, norm(x)])) : v;
  for (let i = 0; i < 3000; i++) {
    const b = { r: value(0), x: value(0) }, l = { r: value(0), x: value(0) };
    const p = clone(diff(b, l));
    assert.ok(eq(norm(apply(p, clone(b))), norm(l)), `cas ${i} : ${JSON.stringify({ b, l, p })}`);
    // un changement local et un changement distant sur des champs différents : les deux restent
    const merged = apply(clone(diff(b, { ...b, r: l.r })), clone({ ...b, x: l.x }));
    assert.ok(eq(norm(merged), norm({ r: l.r, x: l.x })), `cas ${i} (deux appareils)`);
  }
});

// ---------------------------------------------------------------- hors ligne (CRM-1)

test("hors ligne puis onglet fermé : le paiement est gardé et envoyé à la réouverture", async () => {
  await seed(env);
  const a = await open();
  a.net.offline = true;
  a.pay(4000);
  await sleep(50);
  assert.equal(a.sync.pending, 1);
  assert.equal(a.S.sync.pendingCloudSave, true);
  assert.equal(a.store.ops, 1, "gardé sur l'appareil");
  assert.deepEqual(await amounts(), []);
  a.close();
  const b = await open({ store: a.store });
  await b.sent();
  assert.deepEqual(await amounts(), [4000]);
  assert.equal((await read(env, "clients/C1")).unpaid, 6000);
  assert.equal(b.debt(), 6000);
  assert.equal(a.store.ops, 0);
});

test("deux appareils encaissent en même temps : les deux paiements et la bonne dette", async () => {
  for (const [x, y, due] of [[4000, 1000, 5000], [1000, 1000, 8000]]) {
    await seed(env);
    const a = await open(), b = await open();
    a.net.offline = true; a.net.paused = true;
    a.pay(x);
    b.pay(y); await b.sent();
    await a.online();
    assert.deepEqual(await amounts(), [x, y].sort((m, n) => m - n));
    assert.equal((await read(env, "clients/C1")).unpaid, due);
    await until(() => a.debt() === due && b.debt() === due, "dette identique sur les deux appareils");
    opened.splice(0).forEach((z) => z.close());
  }
});

test("réponse du serveur perdue : l'opération n'est pas appliquée deux fois", async () => {
  await seed(env);
  const a = await open();
  a.net.loseAck = true; a.net.paused = true;
  a.pay(4000);
  await until(async () => (await amounts()).length === 1, "écriture sur le serveur");
  await sleep(50);
  assert.equal(a.sync.pending, 1, "toujours considéré en attente");
  // un autre appareil encaisse entre-temps
  const b = await open(); b.pay(1000); await b.sent();
  a.close();
  const c = await open({ store: a.store });
  await c.sent();
  assert.deepEqual(await amounts(), [1000, 4000]);
  assert.equal((await read(env, "clients/C1")).unpaid, 5000);
  assert.equal(c.debt(), 5000);
});

test("plusieurs saisies hors ligne : toutes gardées, dans l'ordre, avec la version du serveur", async () => {
  await seed(env);
  const a = await open();
  a.net.offline = true; a.net.paused = true;
  a.pay(1000); a.pay(2000); a.pay(3000);
  await write(env, "clients/C1", { ...(await read(env, "clients/C1")), phone: "0500000000" });
  assert.equal(a.debt(), 4000);
  await a.online();
  assert.deepEqual(await amounts(), [1000, 2000, 3000]);
  const c = await read(env, "clients/C1");
  assert.equal(c.unpaid, 4000); assert.equal(c.phone, "0500000000");
});

test("mémoire du navigateur pleine : l'utilisateur est prévenu avant de fermer", async () => {
  await seed(env);
  const a = await open();
  a.store.full = true; a.net.offline = true;
  a.pay(4000);
  await sleep(50);
  assert.equal(a.sync.notStored, true);
  assert.ok(a.toasts.some((t) => /Mémoire du navigateur pleine/.test(t)));
  let warned = false;
  a.handlers.beforeunload.forEach((f) => f({ preventDefault() { warned = true; } }));
  assert.ok(warned);
  await a.online();
  assert.deepEqual(await amounts(), [4000]);
});

test("un clic = une seule opération, même avec plusieurs sauvegardes ; les clics suivants restent séparés", async () => {
  await seed(env);
  const a = await open();
  a.net.offline = true;
  a.pay(1000); await sleep(20); a.pay(2000); await sleep(20);
  assert.equal(a.store.ops, 2);
  const op = JSON.parse(a.store.getItem(Array.from({ length: a.store.length }, (_, i) => a.store.key(i)).find((k) => k.startsWith("hsSyncOp:"))));
  assert.deepEqual(op.changes.map((c) => c.col).sort(), ["clients", "payments", "users"]);
  // suppression puis seconde sauvegarde dans la même action : la suppression n'est pas oubliée
  const id = a.S.payments[0].id;
  a.S.payments = a.S.payments.filter((p) => p.id !== id);
  a.S.sync.pendingDeletions.push({ col: "payments", id });
  a.w.autoSave(); a.S.clients[0].phone = "0500000000"; a.w.autoSave();
  await a.online();
  assert.equal((await amounts()).length, 1);
  assert.equal((await read(env, "clients/C1")).phone, "0500000000");
});

test("saisies faites pendant un envoi : aucune n'est perdue", async () => {
  await seed(env);
  const a = await open();
  for (let i = 1; i <= 15; i++) { a.pay(100 * i); if (i % 3) await sleep(i); else await Promise.resolve(); }
  await a.sent();
  assert.deepEqual(await amounts(), Array.from({ length: 15 }, (_, i) => 100 * (i + 1)));
  assert.equal((await read(env, "clients/C1")).unpaid, 10000 - 12000);
  assert.equal(a.store.ops, 0);
});

// ---------------------------------------------------------------- appareil en retard (CRM-3)

test("un appareil en retard n'efface pas un rendez-vous studio ni son versement", async () => {
  await seed(env);
  const a = await open(), b = await open();
  b.net.offline = true; b.net.paused = true;
  b.S.clients[0].phone = "0500000000"; b.w.logActivity("Téléphone modifié", ""); b.w.autoSave();
  a.fields(bookingFields); a.w.stuSave(); await a.sent();
  assert.equal((await ext()).studioBookings.length, 1);
  await b.online();
  assert.equal((await ext()).studioBookings.length, 1);
  assert.equal((await read(env, "clients/C1")).phone, "0500000000");
  await until(() => b.S.globalConfig.ext.studioBookings.length === 1, "rendez-vous reçu");
  for (const x of [a, b]) { x.w.recalculateFinanceBalances(); assert.equal(x.S.balances.liquide, 1012000); }
});

test("deux versements sur le même rendez-vous, depuis deux appareils : les deux restent", async () => {
  await seed(env);
  const a = await open(), b = await open();
  a.fields(bookingFields); a.w.stuSave(); await a.sent();
  await until(() => b.S.globalConfig.ext.studioBookings.length === 1, "rendez-vous reçu");
  const add = (x, amount, ts) => { x.S.globalConfig.ext.studioBookings[0].payments.push({ date: "2030-01-10", amount, account: "liquide", ts }); x.w.autoSave(); };
  b.net.offline = true; b.net.paused = true;
  add(b, 5000, 2); add(a, 3000, 1); await a.sent(); await b.online();
  assert.deepEqual((await ext()).studioBookings[0].payments.map((p) => p.amount).sort((m, n) => m - n), [3000, 5000, 12000]);
});

test("un client supprimé ailleurs n'est pas recréé, mais le paiement saisi reste", async () => {
  await seed(env, { docs: { "clients/C2": { id: "C2", name: "Sans opération", unpaid: 0 } } });
  const a = await open(), b = await open();
  b.net.offline = true; b.net.paused = true;
  b.pay(4000);
  b.S.clients.find((c) => c.id === "C2").phone = "0500000000"; b.w.autoSave();
  a.w.deleteClient("C2"); await a.sent();
  assert.equal(await read(env, "clients/C2"), undefined);
  await b.online();
  assert.equal(await read(env, "clients/C2"), undefined);
  assert.deepEqual(await amounts(), [4000]);
});

// ---------------------------------------------------------------- chargement (CRM-4, CRM-8)

test("avant le chargement complet : aucune écriture, réglages intacts, message clair", async () => {
  const before = { studioBookings: [{ id: "R1", clientName: "X", payments: [{ amount: 20000, account: "liquide" }] }] };
  await seed(env, { ext: before });
  const gates = [];
  const a = await open({ wait: false, net: { cacheFirst: true, gate: (p, go) => (p === "users/U1" || p === "transactions" ? gates.push(go) : go()) } });
  await until(() => a.S.clients.length === 1, "clients reçus");
  a.fields({ clientName: "Nouveau", clientPhone: "", clientContact: "" });
  a.w.addClient();                                            // bouton bloqué
  a.S.clients.push({ id: "PIRATE", name: "Saisie trop tôt" });
  a.w.autoSave();                                             // et le filet de sécurité
  await sleep(100);
  assert.deepEqual(a.net.writes, []);
  assert.equal(a.store.ops, 0);
  assert.ok(a.toasts.some((t) => /pas encore chargées/.test(t)), a.toasts.join(" | "));
  assert.ok(!a.S.clients.some((c) => c.id === "PIRATE"), "la saisie non enregistrée n'est plus affichée");
  gates.forEach((go) => go());
  await until(() => a.sync.ready, "chargement terminé");
  await sleep(100);
  assert.deepEqual(a.net.writes, [], "aucune écriture automatique à l'ouverture");
  a.pay(1000); await a.sent();
  const d = (await read(env, "users/U1")).data;
  assert.deepEqual(d.globalConfig.rates, { buy: 250, sell: 340 });
  assert.equal(d.globalConfig.ccp.number, "TEST");
  assert.deepEqual(d.manualBalances, { liquide: 1000000, baridimob: 500000, usdt: 2000 });
  assert.equal(d.globalConfig.ext.studioBookings.length, 1);
  assert.equal((await list(env, "offers")).length, 0, "aucune offre par défaut créée");
});

test("ouverture hors ligne : consultation seulement", async () => {
  await seed(env);
  const a = await open({ wait: false, net: { cacheFirst: true, offlineStart: true, offline: true } });
  a.pay(4000);
  await sleep(50);
  assert.equal(a.sync.ready, false);
  assert.equal(a.store.ops, 0);
  assert.equal(a.S.payments.length, 0);
});

test("compte neuf (confirmé par le serveur) : la première action enregistre les réglages", async () => {
  await env.clearFirestore();
  const a = await open();
  a.S.clients.push({ id: "N1", name: "Premier" }); a.w.autoSave(); await a.sent();
  assert.equal((await read(env, "clients/N1")).uid, "U1");
  assert.ok((await read(env, "users/U1")).data.globalConfig.rates);
});

test("l'ancienneté d'une dette ne repart pas à zéro, quel que soit l'ordre d'arrivée", async () => {
  const start = Date.UTC(2026, 0, 2, 9);
  const ledgerStart = { date: "2026-01-02", at: start, atDay: "2026-01-02", opening: { liquide: 0, baridimob: 0, usdt: 0 }, clientOpening: { ZZ: 1 } };
  for (const last of ["transactions", "clients", "users/U1"]) {
    await seed(env, { ext: { ledgerStart } });
    let go;
    const a = await open({ wait: false, now: Date.UTC(2026, 2, 15, 9), net: { cacheFirst: true, gate: (p, f) => (p === last ? (go = f) : f()) } });
    await sleep(300);
    a.w.recalculateFinanceBalances(); a.w.showTab("reminders");
    go();
    await until(() => a.sync.ready, "chargement");
    a.w.recalculateFinanceBalances();
    assert.equal(a.debt(), 10000, last);
    assert.equal(a.S.clients[0].debtStartDate, "2026-01-05", last);
    a.close();
  }
});

// ---------------------------------------------------------------- suppressions dans les réglages (CRM-5)

test("les réglages supprimés ne reviennent pas", async () => {
  await seed(env, { docs: { "employees/E1": { id: "E1", name: "Emp Test", salary: 40000, active: true }, "clients/C2": { id: "C2", name: "Autre", unpaid: 7000 } } });
  const a = await open();
  for (const m of ["2026-01", "2026-02"]) { a.S.ui = { payroll: { month: m } }; a.w.payrollLockMonth(); await a.sent(); }
  assert.deepEqual(Object.keys((await ext()).payrollLocks).sort(), ["2026-01", "2026-02"]);
  a.S.ui = { payroll: { month: "2026-01" } }; a.w.payrollUnlockMonth(); await a.sent();
  assert.deepEqual(Object.keys((await ext()).payrollLocks), ["2026-02"]);

  a.w.accBudgetSet("Loyer", "5000"); a.w.accBudgetSet("Pub", "3000"); await a.sent();
  a.w.accBudgetSet("Loyer", ""); await a.sent();
  assert.deepEqual((await ext()).budgets, { Pub: 3000 });

  a.fields({ "pr-min0": 10, "pr-bonus0": 99000, "pr-min1": "", "pr-bonus1": "", "pr-min2": "", "pr-bonus2": "", "pr-min3": "", "pr-bonus3": "", "pr-lo": 50, "pr-hi": 80, "pr-lead": "" });
  a.w.primeSetMode("lead"); a.w.primeSaveSettings(); await a.sent();
  a.w.primeResetSettings(); await a.sent();
  assert.equal((await ext()).primeRules.scale, undefined);

  a.w.BackupCore = null; a.fields({ fcDate: a.w.Ext.today() }); a.w.fcStart(); await a.sent();
  a.fields({ fcOp_C1: "0" }); a.w.fcSetOpening("C1"); await a.sent();
  const b = await open();
  assert.equal(b.S.payrollLocks, undefined);
  assert.deepEqual(Object.keys(b.S.globalConfig.ext.payrollLocks), ["2026-02"]);
  b.w.recalculateFinanceBalances();
  assert.equal(b.debt(), 0);
  assert.equal(b.S.clients.find((c) => c.id === "C2").unpaid, 7000);
});

// ---------------------------------------------------------------- restaurations (CRM-5, CRM-6)

test("« Remplacer tout » annule vraiment un nouveau départ", async () => {
  await seed(env);
  const a = await open();
  a.fields({ fcDate: a.w.Ext.today() }); a.w.fcStart();
  await until(() => a.w.FinanceCore.active(), "nouveau départ"); await a.sent();
  const snap = [...a.backups.values()][0];
  a.w.backupRestoreAll(snap.id);
  await until(() => a.toasts.some((t) => /Restauration complète/.test(t)), "restauration"); await a.sent();
  const b = await open();
  b.w.recalculateFinanceBalances();
  assert.equal(b.w.FinanceCore.active(), false);
  assert.equal(b.S.balances.liquide, 1000000);
  assert.equal(b.debt(), 10000);
});

test("« Récupérer les supprimés » ne double pas la dette et compte les paiements faits depuis", async () => {
  await seed(env);
  const a = await open();
  const rec = await a.w.BackupCore.createSnapshot("manual", "m");
  a.pay(4000); await a.sent();
  // L'écran refuse de supprimer un client qui a un paiement : on reproduit une suppression venue d'un autre appareil.
  for (const [col, id] of [["transactions", "T1"], ["clients", "C1"]]) {
    a.S[col] = a.S[col].filter((d) => d.id !== id);
    a.S.sync.pendingDeletions.push({ col, id });
  }
  a.w.autoSave(); await a.sent();
  assert.equal(a.S.clients.length, 0);
  a.w.backupRecoverMissing(rec.id);
  await until(() => a.toasts.some((t) => /récupéré/.test(t)), "récupération"); await a.sent();
  assert.equal((await read(env, "clients/C1")).unpaid, 6000);
  assert.ok(await read(env, "transactions/T1"));
});

test("import d'un fichier : confirmation, sauvegarde de sécurité, vrai remplacement", async () => {
  await seed(env);
  const a = await open();
  const file = { text: JSON.stringify(clone({ clients: a.S.clients, transactions: a.S.transactions, payments: a.S.payments, globalConfig: a.S.globalConfig, manualBalances: a.S.manualBalances, settings: a.S.settings })) };
  a.pay(4000); await a.sent();
  const imp = () => a.w.importLocalBackup({ target: { files: [file], value: "x" } });

  a.answer.value = false; imp(); await sleep(100);
  assert.match(a.confirms.at(-1), /1 élément\(s\) actuel\(s\).*SUPPRIMÉS/s);
  assert.deepEqual(await amounts(), [4000], "refus : rien ne change");

  a.answer.value = true;
  const idb = a.w.BackupCore.createSnapshot;
  a.w.BackupCore.createSnapshot = () => Promise.reject(new Error("bloqué"));
  imp(); await sleep(100);
  assert.deepEqual(await amounts(), [4000], "sans sauvegarde de sécurité : rien ne change");
  a.w.BackupCore.createSnapshot = idb;

  imp();
  await until(() => a.toasts.some((t) => /restaurée avec succès/.test(t)), "import"); await a.sent();
  assert.deepEqual(await amounts(), []);
  assert.equal((await read(env, "clients/C1")).unpaid, 10000);
  assert.ok([...a.backups.values()].some((r) => r.kind === "pre-restore"));
});

// ---------------------------------------------------------------- employés, avec les vraies règles (CRM-2)

test("employé : son paiement est enregistré, les réglages ne sont ni lus ni modifiés", async () => {
  await seed(env);
  const before = await read(env, "users/U1");
  const e = await open({ who: "E1" });
  e.pay(4000); await e.sent();
  assert.deepEqual(await amounts(), [4000]);
  assert.equal((await read(env, "clients/C1")).unpaid, 6000);
  assert.deepEqual(await read(env, "users/U1"), before);
  assert.equal(e.sync.blocked, 0);
  // un changement de réglage est annulé et signalé, jamais présenté comme enregistré
  e.fields(bookingFields); e.w.stuSave(); await sleep(50);
  assert.ok(e.toasts.some((t) => /error: Non enregistré.*réglages/.test(t)), e.toasts.join(" | "));
  assert.equal((e.S.globalConfig.ext?.studioBookings || []).length, 0);
  // une action qui touche une fiche ET un réglage interdit est annulée en entier, même en deux sauvegardes
  e.S.payments.push({ id: "MOITIE", clientId: "C1", amount: 1, method: "Cash", date: "2026-01-06" });
  e.w.autoSave();
  e.S.globalConfig.rates.buy = 999;
  e.w.autoSave();
  await e.sent();
  assert.deepEqual(await amounts(), [4000]);
  assert.equal(e.store.ops, 0);
  assert.ok(!e.S.payments.some((p) => p.id === "MOITIE"));
  assert.notEqual(e.S.globalConfig.rates.buy, 999);
  e.pay(500); await e.sent();                                 // la suite fonctionne normalement
  assert.deepEqual(await amounts(), [500, 4000]);
});

test("employé qui valide une tâche payée : comptée une seule fois pour tout le monde", async () => {
  await seed(env, { docs: { "todoTransactions/D1": { id: "D1", clientId: "C1", clientName: "Client Test", offerName: "O", priceDzd: 8000, amount: 10, buyRate: 250, paid: true, paidAccount: "liquide", status: "in_progress", date: "2026-02-01", createdAt: Date.UTC(2026, 1, 1, 10) } } });
  const e = await open({ who: "E1" });
  e.w.changeTodoStatus("D1", "done", "in_progress"); await e.sent();
  assert.equal(e.sync.blocked, 0);
  assert.ok((await read(env, "todoTransactions/D1")).movedTo, "marquée « déplacée », pas supprimée : les règles le réservent à l'admin");
  const a = await open();
  a.w.recalculateFinanceBalances();
  assert.equal(a.S.todoTransactions.length, 0);
  assert.equal(a.S.transactions.filter((t) => t.priceDzd === 8000).length, 1);
  assert.equal(a.S.balances.liquide, 1008000);
});

test("suppression refusée à un employé : signalée, gardée, jamais envoyée par l'admin", async () => {
  await seed(env, { docs: { "payments/P1": { id: "P1", clientId: "C1", clientName: "Client Test", amount: 500, method: "Cash", date: "2026-01-06", createdAt: 5 } } });
  const store = new Store();
  const e = await open({ who: "E1", store });
  e.w.deletePayment("P1");
  await until(() => e.sync.blocked === 1, "refus");
  assert.ok(e.toasts.some((t) => /refusée par le serveur/.test(t)));
  assert.equal((await read(env, "clients/C1")).unpaid, 10000, "tout ou rien : la dette n'a pas bougé non plus");
  // ses autres saisies partent quand même si elles ne touchent pas les mêmes fiches
  e.S.expenses.push({ id: "X1", label: "Test", amount: 100, date: "2026-01-06" }); e.w.autoSave(); await e.sent();
  assert.ok(await read(env, "expenses/X1"));
  e.close();

  const a = await open({ store });                            // l'admin se connecte sur le même appareil
  a.pay(1000); await a.sent();
  assert.ok(await read(env, "payments/P1"), "l'admin n'a pas supprimé à la place de l'employé");
  a.close();

  const again = await open({ who: "E1", store });
  await until(() => again.sync.blocked === 1, "toujours refusé");
  assert.ok(again.w.CrmSync.discardBlocked() >= 1);
  assert.ok(again.S.payments.some((p) => p.id === "P1"), "abandon : le paiement réapparaît");
  assert.equal(store.ops, 0);
});

// ---------------------------------------------------------------- divers

test("suppression en attente d'une ancienne version : cachée, puis envoyée", async () => {
  await seed(env, { docs: { "expenses/X9": { id: "X9", label: "Ancien", amount: 1, date: "2026-01-06" } } });
  const store = new Store();
  store.setItem("hichemSponsorSession", JSON.stringify({ pendingDeletions: [{ col: "expenses", id: "X9" }] }));
  const a = await open({ store, wait: false });
  a.w.loadFromLocalStorage(); await a.load(); await until(() => a.sync.ready, "chargement");
  assert.equal(a.S.expenses.length, 0);
  a.w.autoSave(); await a.sent();
  assert.equal(await read(env, "expenses/X9"), undefined);
});

test("sauvegarde manuelle : « réussie » seulement après confirmation du serveur", async () => {
  await seed(env);
  const a = await open();
  a.net.offline = true; a.pay(1000); a.toasts.length = 0;
  a.w.forceCloudSave(); await sleep(100);
  assert.ok(a.toasts.some((t) => /Pas encore envoyé/.test(t)) && !a.toasts.some((t) => /réussie/.test(t)), a.toasts.join(" | "));
  a.net.offline = false; a.w.forceCloudSave();
  await until(() => a.toasts.some((t) => /Sauvegarde Cloud réussie/.test(t)), "confirmation");
  assert.deepEqual(await amounts(), [1000]);
});

test("le marqueur technique n'apparaît ni à l'écran ni dans les sauvegardes", async () => {
  await seed(env);
  const a = await open();
  a.pay(1000); await a.sent();
  assert.ok((await read(env, "clients/C1"))._sync);
  assert.ok(!JSON.stringify(a.w.BackupCore.buildData().data).includes("_sync"));
});

test("mode démo : aucune écriture ni blocage", async () => {
  await seed(env);
  const a = await open();
  a.w.document.getElementById = (id) => a.dom.els[id] || a.dom.el(id);
  a.w.injectDemoData();
  assert.equal(a.w.CrmSync.locked(), false);
  a.w.autoSave(); await sleep(100);
  assert.deepEqual(a.net.writes, []);
  assert.equal(a.store.ops, 0);
});
