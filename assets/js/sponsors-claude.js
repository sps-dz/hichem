// =====================================================================
//  SPONSORS ET PAIEMENTS — raccourci vers l'application Claude
//   L'interface (Alertes, Sponsors, Clients, Paiements, Pixels) tourne dans
//   Claude, avec les connecteurs Meta et TikTok du compte Claude : aucun token
//   dans le CRM. Cet onglet ne fait qu'ouvrir la page. Réservé à l'admin.
// =====================================================================
(function () {
  'use strict';
  if (!window.Ext || window.SponsorsClaude) return;
  var X = Ext;
  var URL_APP = 'https://claude.ai/artifact/FBdnuGC2xpQE13cdv2gAEJ';

  function render(c) {
    if (!X.isAdmin()) { c.innerHTML = '<p class="text-center py-8 text-gray-500">Accès réservé à l’admin</p>'; return; }
    c.innerHTML =
      '<div class="max-w-xl mx-auto text-center py-8">' +
        '<div class="text-5xl mb-4"><i class="fas fa-bell"></i></div>' +
        '<h2 class="text-2xl font-bold mb-2">Sponsors et paiements</h2>' +
        '<p class="text-gray-500 mb-6">Alertes, sponsors, clients, paiements et pixels Meta / TikTok.<br>' +
        'La page s’ouvre dans Claude (connectez-vous à votre compte Claude).</p>' +
        '<a href="' + URL_APP + '" target="_blank" rel="noopener noreferrer" ' +
          'class="inline-block px-6 py-4 rounded-2xl font-bold text-lg bg-indigo-600 text-white">' +
          '<i class="fas fa-up-right-from-square mr-2"></i>Ouvrir Sponsors et paiements</a>' +
      '</div>';
  }

  X.registerTab('sponsorsclaude', { render: render, nav: { group: 'gestion', groupLabel: 'Gestion', groupIcon: 'fa-briefcase', label: 'Sponsors et paiements', icon: 'fa-bell' } });
  window.SponsorsClaude = { url: URL_APP };
})();
