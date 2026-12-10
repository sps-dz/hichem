// =====================================================================
//  CLAUDE CHAT — petit serveur Cloudflare Worker
//
//  Le site et le CRM n'appellent jamais Anthropic directement : la clé API
//  reste ici, dans les secrets du Worker (le dépôt GitHub est public).
//
//  POST /chat  { mode: "visitor" | "team", messages: [{role, content}], context?: string }
//   • visitor : visiteurs du site. Modèle Haiku 5.5, base de connaissances publique
//               (knowledge.js), limite de messages par adresse IP.
//   • team    : admin et équipe du CRM. Modèle Opus 5.5, avec un résumé des données
//               du CRM envoyé par le navigateur (« context »).
//               Accès : jeton Firebase d'un email admin (ADMIN_EMAILS) OU code équipe (TEAM_CODE).
//  Réponse : flux SSE  data: {"t":"texte"} … data: {"done":true}  (ou {"error":"…"}).
// =====================================================================
import Anthropic from "@anthropic-ai/sdk";
import { VISITOR_KNOWLEDGE } from "./knowledge.js";

const VISITOR_MODEL = "claude-haiku-5-5";
const TEAM_MODEL = "claude-opus-5-5";
const MAX_MSG_CHARS = 4000;        // longueur max d'un message
const MAX_TURNS = 30;              // messages max dans l'historique envoyé
const MAX_CONTEXT_CHARS = 150000;  // résumé CRM max (~40 000 jetons)

const TEAM_PROMPT = `Tu es l'assistant interne du CRM « Hichem Sponsor » (agence de marketing digital en Algérie : sponsoring Facebook/Instagram/TikTok, shooting produit, vidéo, montage, location de studio).
Tu réponds à l'administrateur ou à un membre de l'équipe, en français par défaut (ou dans la langue de la question : arabe, darija, anglais).

Règles :
- Appuie-toi UNIQUEMENT sur les données du CRM fournies ci-dessous (instantané pris à l'ouverture du chat). Si une information n'y est pas, dis-le clairement au lieu d'inventer.
- Montants en DA (dinars) sauf mention $ / USDT. Donne des chiffres précis et montre tes calculs quand tu additionnes ou compares.
- Sois concis et concret : listes courtes, tableaux simples si utile, puis une recommandation actionnable.
- Tu ne peux rien modifier dans le CRM : indique à l'utilisateur dans quel onglet faire l'action.
- Ne donne pas de conseil d'investissement personnel ; reste sur la gestion de l'agence.
- Les données des clients sont confidentielles : ne propose jamais de les envoyer à des tiers.`;

export default {
  async fetch(req, env, ctx) {
    const origin = req.headers.get("Origin") || "";
    const allowed = String(env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
    const okOrigin = allowed.includes(origin);
    const cors = okOrigin ? {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Team-Code",
      "Access-Control-Max-Age": "86400",
      "Vary": "Origin",
    } : { "Vary": "Origin" };

    if (req.method === "OPTIONS") return new Response(null, { status: okOrigin ? 204 : 403, headers: cors });
    const url = new URL(req.url);
    if (req.method === "GET" && url.pathname === "/") return json({ ok: true, service: "claude-chat" }, 200, cors);
    if (req.method !== "POST" || url.pathname !== "/chat") return json({ error: "Introuvable" }, 404, cors);
    if (!okOrigin) return json({ error: "Origine non autorisée" }, 403, cors);
    if (!env.ANTHROPIC_API_KEY) return json({ error: "Clé API non configurée sur le serveur" }, 500, cors);

    let body;
    try { body = await req.json(); } catch { return json({ error: "Requête invalide" }, 400, cors); }
    const messages = cleanMessages(body && body.messages);
    if (!messages) return json({ error: "Messages invalides" }, 400, cors);
    const mode = body.mode === "team" ? "team" : "visitor";
    const ip = req.headers.get("CF-Connecting-IP") || "inconnu";

    let params;
    if (mode === "visitor") {
      if (env.VISITOR_LIMITER) {
        const { success } = await env.VISITOR_LIMITER.limit({ key: "v:" + ip });
        if (!success) return json({ error: "Trop de messages. Réessayez dans une minute, ou écrivez-nous sur WhatsApp." }, 429, cors);
      }
      params = {
        model: VISITOR_MODEL,
        max_tokens: 2000,
        output_config: { effort: "low" },
        system: [{ type: "text", text: VISITOR_KNOWLEDGE, cache_control: { type: "ephemeral" } }],
        messages,
      };
    } else {
      const who = await checkTeam(req, env);
      if (!who) return json({ error: "Accès refusé : reconnectez-vous en admin ou saisissez le code équipe." }, 401, cors);
      if (env.TEAM_LIMITER) {
        const { success } = await env.TEAM_LIMITER.limit({ key: "t:" + who.id });
        if (!success) return json({ error: "Trop de questions d'affilée. Patientez une minute." }, 429, cors);
      }
      const context = String(body.context || "").slice(0, MAX_CONTEXT_CHARS);
      const role = who.role === "admin" ? "l'ADMINISTRATEUR (accès complet)" : "un MEMBRE DE L'ÉQUIPE (accès limité à ses onglets)";
      params = {
        model: TEAM_MODEL,
        max_tokens: 16000,
        thinking: { type: "adaptive" },
        output_config: { effort: "medium" },
        system: [
          { type: "text", text: TEAM_PROMPT },
          // Le résumé CRM reste identique pendant toute la conversation : mis en cache d'un message à l'autre.
          { type: "text", text: "Utilisateur : " + role + ".\n\n=== DONNÉES DU CRM ===\n" + (context || "(aucune donnée fournie)"), cache_control: { type: "ephemeral" } },
        ],
        messages,
      };
    }

    const client = new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 2 });
    const { readable, writable } = new TransformStream();
    const writer = writable.getWriter();
    const enc = new TextEncoder();
    const send = (o) => writer.write(enc.encode("data: " + JSON.stringify(o) + "\n\n"));

    const job = (async () => {
      try {
        // Opus 5.5 : en cas de refus par un filtre de sécurité, l'API relance automatiquement
        // la même demande sur un modèle de repli (fallbacks « default »).
        const stream = mode === "team"
          ? client.beta.messages.stream({ ...params, betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" })
          : client.messages.stream(params);
        for await (const ev of stream) {
          if (ev.type === "content_block_delta" && ev.delta.type === "text_delta") await send({ t: ev.delta.text });
        }
        const fin = await stream.finalMessage();
        if (fin.stop_reason === "refusal") await send({ error: "Je ne peux pas répondre à cette demande." });
        else if (fin.stop_reason === "max_tokens") await send({ t: "\n\n[Réponse coupée : trop longue. Posez une question plus précise.]" });
        await send({ done: true });
      } catch (e) {
        await send({ error: errorText(e) });
      } finally {
        try { await writer.close(); } catch {}
      }
    })();
    ctx.waitUntil(job);

    return new Response(readable, {
      headers: { ...cors, "Content-Type": "text/event-stream; charset=utf-8", "Cache-Control": "no-cache, no-transform" },
    });
  },
};

// Historique : alternance user/assistant, texte seulement, longueurs bornées, commence et finit par « user ».
function cleanMessages(list) {
  if (!Array.isArray(list) || !list.length) return null;
  const out = [];
  for (const m of list.slice(-MAX_TURNS)) {
    if (!m || (m.role !== "user" && m.role !== "assistant")) return null;
    const text = String(m.content == null ? "" : m.content).trim().slice(0, MAX_MSG_CHARS);
    if (!text) continue;
    if (out.length && out[out.length - 1].role === m.role) out[out.length - 1].content += "\n\n" + text;
    else out.push({ role: m.role, content: text });
  }
  while (out.length && out[0].role !== "user") out.shift();
  if (!out.length || out[out.length - 1].role !== "user") return null;
  return out;
}

// Accès équipe : 1) jeton Firebase d'un compte admin (vérifié auprès de Google), 2) sinon code équipe.
async function checkTeam(req, env) {
  const authz = req.headers.get("Authorization") || "";
  const token = authz.startsWith("Bearer ") ? authz.slice(7).trim() : "";
  if (token && env.FIREBASE_API_KEY) {
    try {
      const r = await fetch("https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=" + encodeURIComponent(env.FIREBASE_API_KEY), {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ idToken: token }),
      });
      if (r.ok) {
        const data = await r.json();
        const email = String((data.users && data.users[0] && data.users[0].email) || "").toLowerCase();
        const admins = String(env.ADMIN_EMAILS || "").toLowerCase().split(",").map((s) => s.trim()).filter(Boolean);
        if (email && admins.includes(email)) return { role: "admin", id: email };
      }
    } catch {}
  }
  const code = req.headers.get("X-Team-Code") || "";
  if (env.TEAM_CODE && code && await sameSecret(code, env.TEAM_CODE)) {
    return { role: "employee", id: "team:" + (req.headers.get("CF-Connecting-IP") || "?") };
  }
  return null;
}

// Comparaison en temps constant (on compare les empreintes SHA-256).
async function sameSecret(a, b) {
  const h = async (s) => new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  const [x, y] = await Promise.all([h(a), h(b)]);
  let d = 0; for (let i = 0; i < x.length; i++) d |= x[i] ^ y[i];
  return d === 0;
}

function errorText(e) {
  if (e instanceof Anthropic.RateLimitError) return "Le service est très sollicité. Réessayez dans quelques secondes.";
  if (e instanceof Anthropic.AuthenticationError) return "Clé API invalide côté serveur (à vérifier par l'admin).";
  if (e instanceof Anthropic.BadRequestError) return "Demande refusée par le service (" + (e.message || "400") + ").";
  if (e instanceof Anthropic.APIError) return "Erreur du service (" + (e.status || "?") + "). Réessayez.";
  return "Connexion interrompue. Réessayez.";
}

function json(obj, status, headers) {
  return new Response(JSON.stringify(obj), { status, headers: { ...headers, "Content-Type": "application/json; charset=utf-8" } });
}
