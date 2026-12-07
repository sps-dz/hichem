// Offres sponsoring (publicité Meta) : estimation des vues selon l'objectif, la durée et le budget.
// La commande se fait sur WhatsApp ; rien n'est enregistré par le site.
//
// Grille de l'affiche « TEST / VENTE » : [budget total en DA, vues min, vues max].
// Pour changer les prix ou les estimations, modifier ces lignes.
export const PLANS = {
  test: {
    minDaily: 1000, // DA par jour (3 jours = 3 000 DA)
    grid: [[3000, 13000, 26000], [5000, 20000, 46000], [7000, 28000, 70000], [10000, 42000, 100000]],
  },
  vente: {
    minDaily: 2000,
    grid: [[6000, 40000, 70000], [10000, 60000, 110000], [14000, 90000, 160000], [20000, 145000, 240000]],
  },
};
export const DAYS = { min: 3, max: 30, presets: [3, 5, 7, 10] };
export const MAX_BUDGET = 600000; // DA
export const DEFAULT_USD_RATE = 350; // DA pour 1 $

/**
 * Vues estimées pour un budget total : interpolation entre les lignes de la grille ;
 * en dessous de la première ou au-delà de la dernière, au même nombre de vues par dinar.
 */
export function estimateViews(planId, budget) {
  const g = PLANS[planId].grid;
  const at = (row, b) => [row[1] * b / row[0], row[2] * b / row[0]];
  let lo, hi;
  if (budget <= g[0][0]) [lo, hi] = at(g[0], budget);
  else if (budget >= g[g.length - 1][0]) [lo, hi] = at(g[g.length - 1], budget);
  else {
    const i = g.findIndex((r) => r[0] >= budget);
    const [a, b] = [g[i - 1], g[i]];
    const k = (budget - a[0]) / (b[0] - a[0]);
    lo = a[1] + k * (b[1] - a[1]);
    hi = a[2] + k * (b[2] - a[2]);
  }
  return { min: roundViews(lo), max: roundViews(hi) };
}

/** Arrondi lisible : au millier au-dessus de 10 000, à la centaine en dessous. */
function roundViews(n) {
  const step = n >= 10000 ? 1000 : 100;
  return Math.round(n / step) * step;
}

/** 42000 → « 42K », 1250000 → « 1,25M » (chiffres seulement, sans la langue). */
export function shortViews(n) {
  if (n >= 1e6) return (Math.round(n / 1e4) / 100).toString().replace(".", ",") + "M";
  if (n >= 1000) return Math.round(n / 1000) + "K";
  return String(n);
}

/** Budget minimum pour une durée donnée. */
export const minBudget = (planId, days) => PLANS[planId].minDaily * days;

/** Budget saisi (en DA ou en $) → DA entiers, borné entre le minimum et le maximum. */
export function clampBudget(planId, days, da) {
  return Math.min(MAX_BUDGET, Math.max(minBudget(planId, days), Math.round(da)));
}
