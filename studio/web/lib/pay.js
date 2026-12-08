// Moyens de paiement affichés aux clients (fenêtre « Payer »).
// L'équipe les choisit dans Équipe → Coordonnées : icône, nom, numéro ou instructions.
// Enregistrés dans publicSettings/contact.payMethods = [{ icon, name, details }].

const S = (d) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;

/** Icônes dessinées (pas de logos de marque). Clé → [libellé pour l'équipe, SVG]. */
export const PAY_ICONS = {
  mobile: ["Paiement mobile (BaridiMob…)", S('<rect x="6" y="2.5" width="12" height="19" rx="2.5"/><path d="M10.5 18.5h3"/><path d="M9 9.5l2 2 4-4"/>')],
  post: ["CCP / Algérie Poste", S('<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3.5 6l8.5 7 8.5-7"/>')],
  card: ["Carte (CIB, Edahabia…)", S('<rect x="2.5" y="5" width="19" height="14" rx="2.5"/><path d="M2.5 10h19"/><path d="M6 15h4"/>')],
  bank: ["Virement bancaire", S('<path d="M3 9.5L12 4l9 5.5"/><path d="M5 10v7M9.5 10v7M14.5 10v7M19 10v7"/><path d="M3 20h18"/>')],
  cash: ["Espèces (au studio)", S('<rect x="2.5" y="6" width="19" height="12" rx="2"/><circle cx="12" cy="12" r="2.6"/><path d="M6 9.5v5M18 9.5v5"/>')],
  wallet: ["Portefeuille en ligne", S('<path d="M4 7.5h14.5a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6.5A2 2 0 0 1 5 4.5h11"/><circle cx="16.5" cy="13.5" r="1.3"/>')],
  world: ["Paiement international", S('<circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3c2.7 2.6 2.7 15.4 0 18M12 3c-2.7 2.6-2.7 15.4 0 18"/>')],
  crypto: ["Crypto (USDT…)", S('<circle cx="12" cy="12" r="9"/><path d="M8 8.5h8M12 8.5v8"/><path d="M8.5 12c2.3.9 4.7.9 7 0"/>')],
  other: ["Autre", S('<circle cx="12" cy="12" r="9"/><path d="M8 12h.01M12 12h.01M16 12h.01"/>')],
};
export const iconSvg = (id) => (PAY_ICONS[id] || PAY_ICONS.other)[1];
export const MAX_METHODS = 12;

/** Liste à afficher ; reprend les anciens champs BaridiMob / CCP tant que la liste n'existe pas. */
export function payMethods(contact = {}) {
  if (Array.isArray(contact.payMethods)) {
    return contact.payMethods.filter((m) => m && String(m.name || "").trim()).slice(0, MAX_METHODS)
      .map((m) => ({ icon: String(m.icon || "other"), name: String(m.name).slice(0, 60), details: String(m.details || "").slice(0, 300) }));
  }
  return [
    contact.baridimob && { icon: "mobile", name: "BaridiMob", details: contact.baridimob },
    contact.ccp && { icon: "post", name: "CCP", details: contact.ccp },
  ].filter(Boolean);
}

const el = (tag, props = {}, ...kids) => { const e = Object.assign(document.createElement(tag), props); e.append(...kids); return e; };

/**
 * Ouvre la fenêtre de paiement.
 * opts : { contact, t, money, amount?, code?, waHref?(texte) → lien, onProof?() }
 */
export function openPay({ contact, t, money, amount = null, code = "", waHref, onProof }) {
  document.getElementById("payDlg")?.remove();
  const list = payMethods(contact);
  const icon = (id) => { const s = el("span", { className: "pay-ico" }); s.innerHTML = iconSvg(id); return s; };
  const rows = list.length ? list.map((m) => {
    const copy = el("button", { type: "button", className: "pay-copy", textContent: t("payCopy") });
    copy.onclick = async () => {
      try { await navigator.clipboard.writeText(m.details); copy.textContent = t("payCopied"); setTimeout(() => (copy.textContent = t("payCopy")), 1800); } catch { /* copie impossible : le texte reste sélectionnable */ }
    };
    return el("li", { className: "pay-item" }, icon(m.icon),
      el("div", { className: "pay-txt" }, el("b", { textContent: m.name }), ...(m.details ? [el("span", { className: "pay-det", dir: "auto", textContent: m.details })] : [])),
      ...(m.details ? [copy] : []));
  }) : [el("li", { className: "pay-none", textContent: t("payNone") })];

  const proofText = `Bonjour, voici la preuve de mon paiement${code ? ` pour la demande n° ${code}` : ""}${amount ? ` (${String(amount.toLocaleString("fr-FR")).replace(/[\s  ]/g, " ")} DA)` : ""}.`;
  const href = waHref ? waHref(proofText) : "";
  const close = el("button", { type: "button", className: "pay-x", textContent: "×" });
  close.setAttribute("aria-label", t("payClose"));
  const dlg = el("dialog", { id: "payDlg", className: "pay-dlg" },
    el("div", { className: "pay-head" }, el("h2", { textContent: t("payTitle") }), close),
    ...(amount ? [el("p", { className: "pay-amount" }, el("span", { textContent: t("payAmount") }), el("b", { textContent: money(amount) }))] : []),
    el("ul", { className: "pay-list" }, ...rows),
    ...(contact.depositNote ? [el("p", { className: "pay-note", textContent: contact.depositNote })] : []),
    el("p", { className: "pay-hint", textContent: t("payHint") }),
    ...(href ? [el("a", { className: "v-btn wa pay-proof", href, target: "_blank", rel: "noopener", textContent: t("payProof"), onclick: () => onProof?.() })] : []));
  dlg.setAttribute("aria-labelledby", "payDlgTitle");
  dlg.querySelector("h2").id = "payDlgTitle";
  close.onclick = () => dlg.close();
  dlg.addEventListener("click", (e) => { if (e.target === dlg) dlg.close(); }); // clic en dehors
  dlg.addEventListener("close", () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
}
