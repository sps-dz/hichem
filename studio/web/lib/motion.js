// Apparitions au défilement : chaque section monte et se dévoile quand elle
// arrive à l'écran (titre qui se découvre, puis le texte, puis les cartes
// une à une). Rien n'est caché sans ce script, ni avec « animations réduites ».

const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
const GRIDS = ".v-needs, .gar, .faq, .v-cars, .sp-modes";

/** Numéro de chaque carte d'une grille, pour qu'elles apparaissent l'une après l'autre. */
function stagger(section) {
  section.querySelectorAll(GRIDS).forEach((grid) => {
    [...grid.children].forEach((c, i) => c.style.setProperty("--i", String(Math.min(i, 8))));
  });
}

export function motion() {
  if (reduce || !("IntersectionObserver" in window)) return;
  document.documentElement.classList.add("mo");
  const io = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      stagger(e.target);
      e.target.classList.add("in");
      io.unobserve(e.target);
    }
  }, { rootMargin: "0px 0px -10% 0px", threshold: 0.04 });
  document.querySelectorAll(".v-sect, .v-booktitle, .v-foot").forEach((el) => { el.classList.add("rv"); io.observe(el); });
  // Cartes ajoutées plus tard (catalogue chargé après coup) : numérotées elles aussi.
  new MutationObserver((list) => {
    for (const m of list) {
      if (!m.target.matches?.(GRIDS)) continue;
      const s = m.target.closest(".rv.in");
      if (s) stagger(s);
    }
  }).observe(document.body, { childList: true, subtree: true });
}
