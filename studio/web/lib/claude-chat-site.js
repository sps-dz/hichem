// =====================================================================
//  CLAUDE CHAT — assistant des visiteurs du site (offres, prix, FAQ).
//  Le serveur (dossier worker/ du dépôt) garde la clé Anthropic ; ses connaissances
//  publiques sont dans worker/src/knowledge.js. Après le déploiement du serveur,
//  coller son adresse ci-dessous : tant qu'elle est vide, la bulle n'apparaît pas.
// =====================================================================
(function () {
  'use strict';
  var CHAT_URL = '';   // ex. 'https://hichem-claude-chat.<compte>.workers.dev/chat'
  if (!CHAT_URL) return;

  var T = {
    fr: { button: 'Une question ?', title: 'Assistant Hichem Sponsor', subtitle: 'Réponse immédiate, 24 h/24',
      welcome: 'Bonjour 👋 Je réponds à vos questions sur nos **offres de sponsoring**, le **shooting**, la **vidéo** et la **location du studio**.\n\nPour commander, l\'équipe vous répond aussi sur WhatsApp.',
      placeholder: 'Écrivez votre question…', note: 'Assistant IA (Claude) : pour une confirmation, écrivez-nous sur WhatsApp.',
      send: 'Envoyer', reset: 'Nouvelle conversation', close: 'Fermer', inputLabel: 'Votre message', errEmpty: 'Réponse vide. Réessayez.', errNet: 'Connexion impossible. Réessayez ou écrivez-nous sur WhatsApp.',
      suggestions: ['Combien coûte un sponsoring Facebook ?', 'Quelle différence entre Test et Vente ?', 'Comment se passe le paiement ?'] },
    ar: { button: 'عندك سؤال؟', title: 'مساعد Hichem Sponsor', subtitle: 'رد فوري 24/24',
      welcome: 'مرحبًا 👋 أجيب على أسئلتك حول **عروض السبونسور**، **التصوير**، **الفيديو** و**كراء الاستوديو**.\n\nللطلب، يرد عليك الفريق أيضًا على واتساب.',
      placeholder: 'اكتب سؤالك…', note: 'مساعد ذكاء اصطناعي (Claude): للتأكيد راسلنا على واتساب.',
      send: 'إرسال', reset: 'محادثة جديدة', close: 'إغلاق', inputLabel: 'رسالتك', errEmpty: 'لا يوجد رد. حاول مرة أخرى.', errNet: 'تعذر الاتصال. حاول مرة أخرى أو راسلنا على واتساب.',
      suggestions: ['شحال يكلف سبونسور فيسبوك؟', 'ما الفرق بين Test و Vente؟', 'كيف يتم الدفع؟'] },
    en: { button: 'Questions?', title: 'Hichem Sponsor assistant', subtitle: 'Instant answers, 24/7',
      welcome: 'Hello 👋 I can answer your questions about our **sponsored ads**, **product shoots**, **video** and **studio rental**.\n\nTo order, the team also answers on WhatsApp.',
      placeholder: 'Type your question…', note: 'AI assistant (Claude): message us on WhatsApp to confirm.',
      send: 'Send', reset: 'New conversation', close: 'Close', inputLabel: 'Your message', errEmpty: 'Empty answer. Please try again.', errNet: 'Connection failed. Try again or message us on WhatsApp.',
      suggestions: ['How much is a Facebook sponsored ad?', 'Test vs Sales: what is the difference?', 'How do I pay?'] },
  };

  function start() {
    if (!window.ClaudeChat) return;
    var lang = String(document.documentElement.lang || 'fr').slice(0, 2), t = T[lang] || T.fr;
    // Sur mobile, la bulle se place au-dessus de la barre fixe « WhatsApp / Réserver ».
    var st = document.createElement('style');
    st.textContent = '@media (max-width:760px){body.has-mbar .cc-btn,body:has(.m-bar.show) .cc-btn{bottom:calc(84px + env(safe-area-inset-bottom,0px))}}';
    document.head.appendChild(st);
    ClaudeChat.mount({
      url: CHAT_URL, mode: 'visitor', accent: '#1877F2',
      button: t.button, title: t.title, subtitle: t.subtitle, welcome: t.welcome,
      placeholder: t.placeholder, note: t.note, suggestions: t.suggestions,
      send: t.send, reset: t.reset, close: t.close, inputLabel: t.inputLabel, errEmpty: t.errEmpty, errNet: t.errNet,
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})();
