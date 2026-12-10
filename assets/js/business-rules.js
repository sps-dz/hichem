// =====================================================================
//  RÈGLES DE GESTION (décisions de Hichem du 10/12/2026)
//
//  1. Marge minimale sur le dollar : 40 DA par $ (prix de vente ÷ dollars dépensés − taux d'achat).
//     • Formulaire « Nouvelle tâche » : avertissement en direct (admin seulement, les coûts restent cachés aux employés).
//     • Cloche : ventes du mois et sponsors ouverts actifs sous la marge (admin seulement).
//  2. Plafond de dette des sponsors ouverts (7 jours de budget) : alerte dans la cloche (calcul dans open-sponsor.js).
//  3. Confirmation des paiements : l'admin et les employés qui ont l'accès « Paiements » seulement.
//     Les autres employés ne peuvent plus cocher « payé » (tâche, nouvelle vente, modification d'une vente).
//     ⚠ Protection au niveau de l'application, comme le reste des permissions du CRM.
// =====================================================================
(function () {
  'use strict';
  if (!window.Ext) return;
  var X = Ext;
  var MIN_MARGIN = 40;   // DA par dollar

  function num(v) { var n = Number(v); return isFinite(n) ? n : 0; }
  function session() { return (window.appState && appState.session) || null; }
  function isEmployee() { var s = session(); return !!(s && s.type === 'employee'); }

  // ------------------------------------------------------------------ 3. qui peut confirmer un paiement
  function canConfirmPayment() {
    if (!isEmployee()) return X.isAdmin();
    var p = session().permissions || {};
    return p.paiements === true && p.readonly !== true;
  }
  var _lastToast = 0;
  function refuse() {
    if (Date.now() - _lastToast > 1500) { X.toast('Seuls l\'admin et les employés ayant l\'accès « Paiements » peuvent confirmer un paiement.', 'warning'); _lastToast = Date.now(); }
    return false;
  }
  window.canConfirmPayment = canConfirmPayment;

  // Cocher / décocher « payé » sur une tâche : la case revient à son état après le refus.
  X.wrap('toggleTodoPayment', function () { if (!canConfirmPayment()) { refuse(); X.rerender(); return false; } });
  X.wrap('confirmPaidAccount', function () {
    if (!canConfirmPayment()) { var m = document.getElementById('paidAccountModal'); if (m) m.remove(); refuse(); X.rerender(); return false; }
  });
  // Nouvelle tâche déjà payée.
  X.wrap('handleNewTodoSubmit', function () {
    var paid = document.getElementById('todoPaid');
    if (paid && paid.checked && !canConfirmPayment()) return refuse();
  });
  // Modification d'une vente : on ne peut pas changer « payé ».
  X.wrap('saveEditTransaction', function () {
    if (canConfirmPayment()) return;
    var id = (document.getElementById('editTxId') || {}).value, t = X.find(appState.transactions, id), el = document.getElementById('editTxPaid');
    if (t && el && !!el.checked !== !!t.paid) { el.checked = !!t.paid; return refuse(); }
  });
  function lockPaidBoxes() {
    if (canConfirmPayment()) return;
    ['todoPaid', 'editTxPaid'].forEach(function (id) {
      var el = document.getElementById(id); if (!el || el.disabled) return;
      el.disabled = true;
      el.title = 'Réservé à l\'admin et aux employés ayant l\'accès « Paiements »';
      var lab = el.closest('label'); if (lab) { lab.classList.add('opacity-60'); lab.title = el.title; }
    });
  }

  // ------------------------------------------------------------------ 1. marge sur le dollar
  // Taux d'achat actuel : dernier achat USD enregistré, sinon le taux par défaut des réglages.
  function buyRateNow() {
    var last = (appState.usdPurchases || []).filter(function (p) { return p && num(p.rate) > 0; })
      .sort(function (a, b) { return String(b.date || '').localeCompare(String(a.date || '')) || num(b.createdAt) - num(a.createdAt); })[0];
    return last ? num(last.rate) : num(appState.settings && appState.settings.defaultBuyRate);
  }
  function marginOf(priceDzd, usd, buyRate) {
    priceDzd = num(priceDzd); usd = num(usd); buyRate = num(buyRate);
    if (!(priceDzd > 0 && usd > 0 && buyRate > 0)) return null;
    return Math.round((priceDzd / usd - buyRate) * 100) / 100;
  }
  window.BusinessRules = { MIN_MARGIN: MIN_MARGIN, buyRateNow: buyRateNow, marginOf: marginOf, canConfirmPayment: canConfirmPayment };

  function val(id) { var el = document.getElementById(id); return el ? el.value : ''; }
  function formMargin() {
    var buy = buyRateNow(); if (!buy) return null;
    var open = document.querySelector('input[name="osMode"][value="open"]');
    if (open && open.checked) { var r = num(val('osRate')); return r > 0 ? { m: Math.round((r - buy) * 100) / 100, sell: r, buy: buy, open: true } : null; }
    var offerId = val('todoOfferId'), usd;
    if (offerId === '__custom__') usd = num(val('todoCustomUsd'));
    else { var o = X.find(appState.offers, offerId); usd = o ? num(o.costPerUnit) : 0; }
    var m = marginOf(val('todoPrice'), usd, buy);
    return m === null ? null : { m: m, sell: Math.round(num(val('todoPrice')) / usd * 100) / 100, buy: buy };
  }
  function updateFormWarning() {
    var price = document.getElementById('todoPrice'); if (!price) return;
    var box = document.getElementById('marginWarn');
    if (isEmployee() || !X.isAdmin()) { if (box) box.remove(); return; }
    var r = formMargin(), show = r && r.m < MIN_MARGIN;
    if (!show) { if (box) box.remove(); return; }
    if (!box) {
      box = document.createElement('div'); box.id = 'marginWarn'; box.setAttribute('role', 'status');
      box.className = 'mt-2 p-3 rounded-xl bg-amber-50 border border-amber-300 text-amber-800 text-xs font-bold';
      var anchor = price.parentNode; anchor.appendChild(box);
    }
    box.innerHTML = '<i class="fas fa-triangle-exclamation mr-1"></i>Marge de ' + X.nf(r.m) + ' DA par dollar (vente ' + r.sell + ' − achat ' + r.buy + ' DA/$) : en dessous du minimum de ' + MIN_MARGIN + ' DA/$.' + (r.open ? ' Augmentez le taux du sponsor ouvert.' : ' Vérifiez le prix.');
  }
  function bindForm() {
    var form = document.getElementById('newTodoForm');
    if (!form) return;
    if (form._marginBound) return;
    form._marginBound = true;
    form.addEventListener('input', updateFormWarning);
    form.addEventListener('change', updateFormWarning);
    updateFormWarning();
  }
  X.wrap('updateTodoPrice', null, function () { updateFormWarning(); });

  // ------------------------------------------------------------------ cloche : alertes
  var _prev = window.GuardsAlerts;
  window.GuardsAlerts = function (add, admin) {
    if (typeof _prev === 'function') { try { _prev(add, admin); } catch (e) {} }
    try {
      if (window.OpenSponsor && OpenSponsor.overCap && (admin || (typeof hasTabAccess === 'function' && hasTabAccess('opensponsors')))) {
        var over = OpenSponsor.overCap();
        if (over.length) add('danger', 'fa-infinity', over.length + ' sponsor(s) ouvert(s) au plafond de dette (' + OpenSponsor.CAP_DAYS + ' jours de budget)', over.map(function (s) { var c = X.find(appState.clients, s.clientId); return (c && c.name) || s.clientName || ''; }).slice(0, 3).join(', '), 'opensponsors', over.length);
      }
      if (!admin) return;
      var buy = buyRateNow(), month = X.month(), low = [];
      (appState.transactions || []).concat(appState.todoTransactions || []).forEach(function (t) {
        if (!t || String(t.date || '').slice(0, 7) !== month || t.status === 'problem') return;
        var m = marginOf(t.priceDzd, t.amount, num(t.buyRate) || buy);
        if (m !== null && m < MIN_MARGIN) low.push(t);
      });
      if (low.length) add('warn', 'fa-dollar-sign', low.length + ' vente(s) du mois sous ' + MIN_MARGIN + ' DA de marge par dollar', low.map(function (t) { return t.clientName || ''; }).slice(0, 3).join(', '), 'history', low.length);
      if (buy && window.appState && Array.isArray(appState.openSponsors)) {
        var os = appState.openSponsors.filter(function (s) { return s && s.status === 'active' && num(s.rate) > 0 && num(s.rate) - buy < MIN_MARGIN; });
        if (os.length) add('warn', 'fa-dollar-sign', os.length + ' sponsor(s) ouvert(s) facturé(s) sous ' + MIN_MARGIN + ' DA de marge par dollar', 'Taux d\'achat actuel : ' + buy + ' DA/$', 'opensponsors', os.length);
      }
    } catch (e) { console.warn('[Règles] alertes', e); }
  };

  // ------------------------------------------------------------------ branchement sur l'affichage
  function onRender() { lockPaidBoxes(); bindForm(); }
  document.addEventListener('ext:rendered', onRender);
  X.wrap('editTransaction', null, function () { setTimeout(lockPaidBoxes, 0); });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', onRender); else onRender();
})();
