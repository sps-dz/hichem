// Meta Pixel des pages client (index, suivi). Chargé seulement si l'équipe a saisi
// l'identifiant du pixel dans Équipe → Coordonnées. Sans pixel, track() ne fait rien.
//
// Entonnoir suivi (objectif : la réservation) :
//   PageView → ViewContent (service ouvert) → AddToCart (ajouté à la demande)
//   → InitiateCheckout (commence à remplir ses coordonnées)
//   → Schedule + Lead (demande de réservation envoyée : l'événement à optimiser)
//   → Purchase (page de suivi ouverte une fois la réservation confirmée par l'équipe)
//   + Contact (clic WhatsApp), et des événements personnalisés pour l'analyse.

export function loadPixel(id) {
  if (!/^\d{5,20}$/.test(String(id || "")) || window.fbq) return false;
  /* eslint-disable */
  !function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version="2.0";n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,"script","https://connect.facebook.net/en_US/fbevents.js");
  /* eslint-enable */
  window.fbq("init", String(id));
  window.fbq("track", "PageView");
  return true;
}

/**
 * Envoie un événement. `custom` : événement personnalisé (trackCustom).
 * `eventID` : identifiant unique (code de la demande) pour éviter les doublons.
 */
export function track(event, params = {}, { custom = false, eventID } = {}) {
  try {
    if (!window.fbq) return;
    const args = [custom ? "trackCustom" : "track", event, params];
    if (eventID) args.push({ eventID: String(eventID) });
    window.fbq(...args);
  } catch { /* la pub ne doit jamais bloquer le site */ }
}

/** Une seule fois par navigateur pour une clé donnée (ex. achat d'une demande). */
export function once(key) {
  try {
    const k = "px-" + key;
    if (localStorage.getItem(k)) return false;
    localStorage.setItem(k, "1");
    return true;
  } catch { return true; }
}
