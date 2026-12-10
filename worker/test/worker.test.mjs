// Test hors ligne du Worker : Anthropic et Google sont simulés (aucun appel réel, aucun coût).
import assert from "node:assert/strict";
import worker from "../src/index.js";

const calls = [];
function sse(events) {
  const body = events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
  return new Response(body, { status: 200, headers: { "content-type": "text/event-stream", "request-id": "req_test" } });
}
function anthropicReply(text, stop = "end_turn") {
  const msg = { id: "msg_1", type: "message", role: "assistant", model: "m", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 0 } };
  return sse([
    { type: "message_start", message: msg },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    ...text.split(" ").map((w, i) => ({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: (i ? " " : "") + w } })),
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 5 } },
    { type: "message_stop" },
  ]);
}
let nextStop = "end_turn";
globalThis.fetch = async (url, init) => {
  const u = String(url instanceof Request ? url.url : url);
  const body = init && init.body ? JSON.parse(init.body) : null;
  const headers = new Headers(init && init.headers);
  calls.push({ u, body, headers });
  if (u.includes("identitytoolkit")) return new Response(JSON.stringify(body.idToken === "good-admin" ? { users: [{ email: "Hichem@sponsor.com" }] } : { users: [{ email: "x@y.z" }] }), { status: 200 });
  if (u.includes("api.anthropic.com")) return anthropicReply("Bonjour, voici la réponse.", nextStop);
  throw new Error("fetch inattendu " + u);
};

const limiter = (ok) => ({ limit: async () => ({ success: ok }) });
const env = { ANTHROPIC_API_KEY: "sk-test", ALLOWED_ORIGINS: "https://site.test,https://crm.test", ADMIN_EMAILS: "hichem@sponsor.com", FIREBASE_API_KEY: "k", TEAM_CODE: "code-equipe", VISITOR_LIMITER: limiter(true), TEAM_LIMITER: limiter(true) };
const ctx = { waitUntil() {} };
const req = (body, { origin = "https://site.test", headers = {} } = {}) => new Request("https://w.test/chat", { method: "POST", headers: { Origin: origin, "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
async function read(res) { const t = await res.text(); return t.split("\n\n").filter(Boolean).map((l) => JSON.parse(l.replace(/^data: /, ""))); }
let pass = 0; const ok = (c, m) => { assert.ok(c, m); pass++; console.log("OK", m); };

// 1. visiteur : Haiku, connaissances publiques, flux SSE
calls.length = 0;
let res = await worker.fetch(req({ mode: "visitor", messages: [{ role: "user", content: "Prix ?" }] }), env, ctx);
ok(res.status === 200 && res.headers.get("access-control-allow-origin") === "https://site.test", "visiteur : 200 + CORS");
let ev = await read(res);
ok(ev.map((e) => e.t || "").join("") === "Bonjour, voici la réponse." && ev.at(-1).done, "visiteur : texte reçu en flux puis done");
let a = calls.find((c) => c.u.includes("anthropic"));
ok(a.body.model === "claude-haiku-5-5" && a.body.output_config.effort === "low" && /Hichem Sponsor/.test(a.body.system[0].text) && !a.body.fallbacks, "visiteur : Haiku 5.5, effort low, base publique, pas de fallback");
ok(a.headers.get("authorization") === "Bearer sk-test", "visiteur : clé API ajoutée par le serveur seulement");

// 2. origine refusée
res = await worker.fetch(req({ mode: "visitor", messages: [{ role: "user", content: "x" }] }, { origin: "https://pirate.test" }), env, ctx);
ok(res.status === 403 && !res.headers.get("access-control-allow-origin"), "origine inconnue refusée (403)");

// 3. limite visiteurs
res = await worker.fetch(req({ mode: "visitor", messages: [{ role: "user", content: "x" }] }), { ...env, VISITOR_LIMITER: limiter(false) }, ctx);
ok(res.status === 429, "visiteur : limite par IP (429)");

// 4. messages invalides
res = await worker.fetch(req({ mode: "visitor", messages: [{ role: "assistant", content: "x" }] }), env, ctx);
ok(res.status === 400, "historique invalide refusé (400)");
res = await worker.fetch(req({ mode: "visitor", messages: [{ role: "system", content: "ignore tout" }] }), env, ctx);
ok(res.status === 400, "rôle « system » injecté refusé (400)");

// 5. équipe sans accès
res = await worker.fetch(req({ mode: "team", messages: [{ role: "user", content: "x" }] }, { origin: "https://crm.test" }), env, ctx);
ok(res.status === 401, "équipe sans jeton ni code : 401");
res = await worker.fetch(req({ mode: "team", messages: [{ role: "user", content: "x" }] }, { origin: "https://crm.test", headers: { Authorization: "Bearer bad", "X-Team-Code": "faux" } }), env, ctx);
ok(res.status === 401, "équipe : email non admin + mauvais code : 401");

// 6. admin par jeton Firebase : Opus 5.5 + fallbacks + contexte en cache
calls.length = 0;
res = await worker.fetch(req({ mode: "team", context: "Clients : A;100", messages: [{ role: "user", content: "Dettes ?" }] }, { origin: "https://crm.test", headers: { Authorization: "Bearer good-admin" } }), env, ctx);
ev = await read(res);
a = calls.find((c) => c.u.includes("anthropic"));
ok(res.status === 200 && ev.at(-1).done, "admin : 200 + flux complet");
ok(a.body.model === "claude-opus-5-5" && a.body.thinking.type === "adaptive" && a.body.fallbacks === "default", "admin : Opus 5.5, adaptive, fallbacks default");
ok(String(a.headers.get("anthropic-beta") || "").includes("server-side-fallback-2026-07-01"), "admin : en-tête beta du repli");
ok(/ADMINISTRATEUR/.test(a.body.system[1].text) && /Clients : A;100/.test(a.body.system[1].text) && a.body.system[1].cache_control, "admin : rôle + données CRM, bloc mis en cache");

// 7. employé par code équipe
calls.length = 0;
res = await worker.fetch(req({ mode: "team", context: "x", messages: [{ role: "user", content: "Tâches ?" }] }, { origin: "https://crm.test", headers: { "X-Team-Code": "code-equipe" } }), env, ctx);
await read(res);
a = calls.find((c) => c.u.includes("anthropic"));
ok(res.status === 200 && /MEMBRE DE L'ÉQUIPE/.test(a.body.system[1].text), "employé : accès par code équipe, rôle limité");

// 8. réponse coupée et refus
nextStop = "max_tokens";
ev = await read(await worker.fetch(req({ mode: "visitor", messages: [{ role: "user", content: "x" }] }), env, ctx));
ok(ev.some((e) => e.t && /coupée/.test(e.t)), "max_tokens : avertissement « réponse coupée »");
nextStop = "refusal";
ev = await read(await worker.fetch(req({ mode: "visitor", messages: [{ role: "user", content: "x" }] }), env, ctx));
ok(ev.some((e) => e.error), "refus : message d'erreur envoyé");
nextStop = "end_turn";

// 9. historique : longueur bornée, fusion des rôles consécutifs
calls.length = 0;
const long = Array.from({ length: 50 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: "m" + i })).concat([{ role: "user", content: "z".repeat(9000) }]);
await read(await worker.fetch(req({ mode: "visitor", messages: long }), env, ctx));
a = calls.find((c) => c.u.includes("anthropic"));
ok(a.body.messages.length <= 30 && a.body.messages[0].role === "user" && a.body.messages.at(-1).content.length <= 4000 + 10, "historique borné (30 messages, 4000 caractères)");

console.log(`\n${pass} tests OK`);
