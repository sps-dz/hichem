// =====================================================================
//  QUICK-CLIENT.JS — « Ajout rapide » : coller les infos d'un client → fiche créée + transcription.
//  100 % dans le navigateur (téléphone ou PC) : aucune API, aucun service payant.
//  • Analyse du texte par règles (téléphone, @instagram, ville, nom) — rien n'est envoyé ailleurs.
//  • La fiche est un client ordinaire (appState.clients) : synchronisée par autoSave comme les autres.
//  • Le texte collé est conservé comme TRANSCRIPTION dans les infos du client (clientMeta.transcripts).
// =====================================================================
(function () {
  'use strict';
  var Q = window.QuickClient = { _test: {} };

  // ------------------------------------------------------------------ analyse du texte (pur, testable)
  function phoneKey(s) {
    var d = String(s || '').replace(/[^\d+]/g, '').replace(/^00/, '+');
    d = d.replace(/^\+?213/, '0');
    d = d.replace(/\D/g, '');
    if (d.length === 9) d = '0' + d;
    return /^0[5-7]\d{8}$/.test(d) ? d : '';
  }
  function parse(text) {
    var raw = String(text || ''), out = { name: '', phone: '', instagram: '', facebook: '', city: '', notes: '' };
    var left = [];
    raw.split(/\r?\n/).forEach(function (line0) {
      var line = line0.trim(); if (!line) return;
      var m = line.match(/^(nom|name|client)\s*[:=\-]\s*(.+)$/i);
      if (m) { out.name = out.name || m[2].trim(); return; }
      m = line.match(/^(t[ée]l[ée]?phone|tel|t[ée]l|phone|whatsapp|wa|mobile)\s*[:=\-]?\s*(.+)$/i);
      if (m) { out.phone = out.phone || phoneKey(m[2]) ; if (out.phone) return; }
      m = line.match(/^(insta(?:gram)?|ig|utilisateur|username|user|page)\s*[:=\-]?\s*@?(.+)$/i);
      if (m) { out.instagram = out.instagram || m[2].trim().replace(/^@+/, '').replace(/^https?:\/\/(www\.)?instagram\.com\//i, '').replace(/[\/?].*$/, ''); return; }
      m = line.match(/^(facebook|fb)\s*[:=\-]?\s*(.+)$/i);
      if (m) { out.facebook = out.facebook || m[2].trim().replace(/^@+/, ''); return; }
      m = line.match(/^(ville|city|wilaya)\s*[:=\-]?\s*(.+)$/i);
      if (m) { out.city = out.city || m[2].trim(); return; }
      left.push(line);
    });
    var rest = [];
    left.forEach(function (line) {
      var ph = line.match(/(?:\+|00)?\d[\d\s.\-]{7,}\d/);
      if (!out.phone && ph && phoneKey(ph[0])) { out.phone = phoneKey(ph[0]); line = line.replace(ph[0], '').trim(); }
      var ig = line.match(/(?:^|\s)@([A-Za-z0-9._]{2,30})/) || line.match(/instagram\.com\/([A-Za-z0-9._]{2,30})/i);
      if (!out.instagram && ig) { out.instagram = ig[1]; line = line.replace(ig[0], '').trim(); }
      if (line) rest.push(line);
    });
    if (!out.name && rest.length) out.name = rest.shift().replace(/^[-•*\s]+/, '');
    out.notes = rest.join(' · ');
    return out;
  }
  Q.parse = parse; Q._test.phoneKey = phoneKey;

  // ------------------------------------------------------------------ création
  function findDup(p) {
    var cl = (window.appState && appState.clients) || [], nm = String(p.name || '').toLowerCase().trim(), ig = String(p.instagram || '').toLowerCase();
    return cl.find(function (c) {
      if (p.phone && phoneKey(c.phone || c.contact) === p.phone) return true;
      if (ig && String(c.instagram || '').replace(/^@/, '').toLowerCase() === ig) return true;
      return nm && String(c.name || '').toLowerCase().trim() === nm;
    }) || null;
  }
  function addTranscript(X, id, text) {
    var t = String(text || '').trim(); if (!t) return;
    var m = X.meta(id), list = (m.transcripts || []).slice();
    list.unshift({ at: Date.now(), by: X.actor(), text: t.slice(0, 6000) });
    X.setMeta(id, { transcripts: list.slice(0, 30) });
  }
  Q.create = function (text, opts) {
    var X = window.Ext; opts = opts || {};
    if (!X) return { error: 'Module indisponible' };
    var p = Object.assign(parse(text), opts.override || {});
    if (!p.name) return { error: 'Nom introuvable : écrivez-le sur la première ligne ou « Nom : … »' };
    var dup = findDup(p);
    if (dup && !opts.force) return { duplicate: dup, parsed: p };
    var id, c;
    if (dup) { id = dup.id; c = dup; }
    else {
      id = X.uid('client');
      c = { id: id, name: p.name, phone: p.phone, contact: p.phone || p.instagram || '', instagram: p.instagram, city: p.city, notes: p.notes,
        totalSpent: 0, unpaid: 0, transactionsCount: 0, createdAt: Date.now(), updatedAt: Date.now(),
        social: { instagram: p.instagram ? [p.instagram] : [], facebook: p.facebook ? [p.facebook] : [] } };
      if (!appState.clients) appState.clients = [];
      appState.clients.push(c);
    }
    addTranscript(X, id, text);
    X.log(dup ? 'Transcription ajoutée au client' : 'Client ajouté (ajout rapide)', c.name);
    X.save();
    return { client: c, parsed: p, existed: !!dup };
  };

  // ------------------------------------------------------------------ interface
  function el(id) { return document.getElementById(id); }
  Q.card = function () {
    var X = window.Ext; if (!X) return '';
    var body = '<p class="text-xs text-gray-500 mb-2">Collez tout ce que vous avez : nom, @utilisateur, téléphone, ville, notes… La fiche est créée et le texte est gardé comme transcription.</p>' +
      '<textarea id="qc-text" rows="5" class="' + X.input + ' w-full" placeholder="Ex :\nSami Benali\n0555 12 34 56\n@sami.shop\nOran — veut sponsoriser une page mode"></textarea>' +
      '<div id="qc-result" class="text-sm mt-2"></div><div class="mt-2">' + X.btn('Créer la fiche client', 'quickClientCreate()', null, 'fa-user-plus') + '</div>';
    return X.card('Ajout rapide (coller les infos)', 'fa-wand-magic-sparkles', body);
  };
  window.quickClientCreate = function (force) {
    var X = window.Ext, t = el('qc-text'), r = el('qc-result'); if (!t || !r) return;
    var res = Q.create(t.value, { force: force === true });
    if (res.error) { r.innerHTML = '<span class="text-red-600">' + X.esc(res.error) + '</span>'; return; }
    if (res.duplicate) {
      r.innerHTML = '<span class="text-amber-600">« ' + X.esc(res.duplicate.name) + ' » existe déjà.</span> ' +
        X.btn('Ajouter seulement la transcription à sa fiche', 'quickClientCreate(true)', 'bg-amber-500 text-white', 'fa-paperclip'); return;
    }
    X.toast(res.existed ? 'Transcription ajoutée' : 'Client créé : ' + res.client.name, 'success');
    X.rerender();
  };
  Q.transcriptsHtml = function (id) {
    var X = window.Ext; if (!X) return '';
    var l = X.meta(id).transcripts || []; if (!l.length) return '';
    return '<div><h4 class="font-bold text-gray-800 dark:text-white mb-1">Transcriptions</h4>' + l.map(function (t) {
      return '<div class="p-3 mb-2 rounded-xl bg-gray-50 dark:bg-gray-900 text-sm"><div class="text-[10px] text-gray-400 mb-1">' + new Date(t.at).toLocaleString('fr-FR') + (t.by ? ' · ' + X.esc(typeof t.by === 'string' ? t.by : (t.by.name || '')) : '') + '</div><div style="white-space:pre-wrap">' + X.esc(t.text) + '</div></div>';
    }).join('') + '</div>';
  };
})();
