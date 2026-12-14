// =====================================================================
//  EMAILS META → CRM (Google Apps Script, gratuit, tourne dans le compte Gmail)
//
//  Toutes les 15 minutes : lit les NOUVEAUX emails de Meta (pub approuvée,
//  pub refusée, reçu de paiement, échec de paiement, compte restreint),
//  en extrait les informations par des règles fixes (AUCUNE IA, aucun token)
//  et écrit UN document par email dans la collection Firestore `metaEvents`.
//
//  Coût Firestore : 1 écriture par email Meta utile, 0 lecture.
//  Idempotent : l'identifiant du document = identifiant Gmail du message,
//  un même email n'est jamais écrit deux fois.
//
//  Installation : voir README.md dans ce dossier.
// =====================================================================

var CONFIG = {
  PROJECT_ID: 'sponsor-test-20c6b',          // projet Firebase du CRM (PAS sponsorhichem)
  COLLECTION: 'metaEvents',
  QUERY: 'from:(facebookmail.com OR facebook.com) newer_than:2d',
  MAX_THREADS: 40,
  TEXT_MAX: 160,                              // longueur max d'un texte de pub conservé
  KEEP_IDS: 400                               // nb d'identifiants déjà traités gardés en mémoire
};

// ------------------------------------------------------------------ point d'entrée (déclencheur)
function syncMetaEmails() {
  var props = PropertiesService.getScriptProperties();
  var seen = JSON.parse(props.getProperty('seenIds') || '[]');
  var seenSet = {};
  seen.forEach(function (id) { seenSet[id] = true; });
  var written = 0, skipped = 0, errors = [];

  var threads = GmailApp.search(CONFIG.QUERY, 0, CONFIG.MAX_THREADS);
  threads.forEach(function (th) {
    th.getMessages().forEach(function (m) {
      var id = m.getId();
      if (seenSet[id]) return;
      var ev = parseMetaEmail({
        id: id,
        subject: m.getSubject() || '',
        from: m.getFrom() || '',
        dateMs: m.getDate().getTime(),
        html: m.getBody() || '',
        text: m.getPlainBody() || ''
      });
      if (!ev) { seenSet[id] = true; seen.push(id); skipped++; return; }   // email Meta sans intérêt
      try {
        var res = writeEvent(ev);
        if (res === 'ok' || res === 'exists') { seenSet[id] = true; seen.push(id); if (res === 'ok') written++; }
      } catch (e) { errors.push(String(e)); }
    });
  });

  if (seen.length > CONFIG.KEEP_IDS) seen = seen.slice(seen.length - CONFIG.KEEP_IDS);
  props.setProperty('seenIds', JSON.stringify(seen));
  props.setProperty('lastRun', new Date().toISOString());
  console.log('Emails Meta : ' + written + ' écrit(s), ' + skipped + ' ignoré(s), ' + errors.length + ' erreur(s)');
  if (errors.length) console.error(errors.join('\n'));
}

// ------------------------------------------------------------------ installation du déclencheur (à lancer une fois)
function installTrigger() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'syncMetaEmails') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('syncMetaEmails').timeBased().everyMinutes(15).create();
  console.log('Déclencheur installé : toutes les 15 minutes.');
}

// ------------------------------------------------------------------ test sans écrire (à lancer pour vérifier)
function testSansEcrire() {
  var threads = GmailApp.search('from:(facebookmail.com OR facebook.com) newer_than:7d', 0, 15);
  threads.forEach(function (th) {
    var m = th.getMessages()[0];
    var ev = parseMetaEmail({ id: m.getId(), subject: m.getSubject(), from: m.getFrom(), dateMs: m.getDate().getTime(), html: m.getBody(), text: m.getPlainBody() });
    console.log((ev ? ev.type : 'ignoré') + ' | ' + m.getSubject() + (ev ? ' | ' + JSON.stringify(ev).slice(0, 400) : ''));
  });
}

// =====================================================================
//  ANALYSE (fonctions pures, testées hors Google dans tests/crm/meta-mail.test.mjs)
// =====================================================================
function htmlToText(html) {
  return String(html || '')
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|td|li|h\d|table)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;|&#x27;/g, "'")
    .replace(/&#(\d+);/g, function (_, n) { return String.fromCharCode(Number(n)); })
    .replace(/[ \t ]+/g, ' ')
    .replace(/\s*\n\s*/g, '\n')
    .trim();
}

function b64decode(s) {
  s = String(s).replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  if (typeof Utilities !== 'undefined') return Utilities.newBlob(Utilities.base64Decode(s)).getDataAsString();
  return Buffer.from(s, 'base64').toString('utf8');            // tests Node
}

// Les liens Meta cachent la vraie adresse (encodée en base64 dans le paramètre b=).
// On y trouve le compte pub (act=), les publicités (selected_ad_ids=) et les ensembles (adgroup_id=).
function extractIds(html) {
  var out = { account: null, adIds: [] }, seen = {};
  var re = /[?&;]b=([A-Za-z0-9%_\-]+)/g, m;               // « &amp;b= » dans le HTML
  while ((m = re.exec(String(html || '')))) {
    var dec;
    try { dec = b64decode(decodeURIComponent(m[1])); } catch (e) { continue; }
    var a = dec.match(/[?&]act=(\d{6,})/);
    if (a && !out.account) out.account = a[1];
    var sel = dec.match(/selected_ad_ids=([\d%C,]+)/);
    var ids = [];
    if (sel) ids = decodeURIComponent(sel[1]).split(',');
    var g = dec.match(/adgroup_id=(\d{6,})/);
    if (g) ids.push(g[1]);
    ids.forEach(function (id) { id = String(id).trim(); if (/^\d{6,}$/.test(id) && !seen[id]) { seen[id] = true; out.adIds.push(id); } });
  }
  return out;
}

function num(s) { return Number(String(s || '').replace(/\s/g, '').replace(',', '.')) || 0; }
function cut(s, n) { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; }

function classify(subject, text) {
  var s = String(subject || ''), t = String(text || '');
  if (/whatsapp/i.test(s)) return null;                                                     // modèles WhatsApp : hors sujet
  if (/re[çc]u pour les publicit[ée]s|receipt for your (meta )?ads/i.test(s)) return 'receipt';
  if (/(acc[eè]s aux publicit[ée]s|compte publicitaire).{0,30}(restreint|d[ée]sactiv|suspendu)|ad account.{0,30}(restricted|disabled)|ads? access.{0,20}restricted/i.test(s)) return 'restricted';
  if (/(paiement|payment).{0,40}(échou|echou|refus|failed|declined|impossible)|n.avons pas pu (traiter|débiter|debiter)|couldn.t process your payment|solde (impayé|d[ûu])/i.test(s + ' ' + t.slice(0, 400))) return 'payment_failed';
  if (/(n.a pas été approuvée|n.ont pas été approuvées|a été refusée|ont été refusées|rejet[ée]e?s?|wasn.t approved|weren.t approved|not approved|rejected)/i.test(s)) return 'rejected';
  if (/(a été approuvée|ont été approuvées|is approved|are approved|was approved|were approved)/i.test(s)) return 'approved';
  return null;
}

// Publicités (approuvées ou refusées) : chaque carte du mail contient le NOM de la pub
// (bloc limité à une ligne : max-height 20px) puis son TEXTE (max-height 40px).
// Le nom de la pub est celui que vous saisissez dans Meta : c'est lui qui sert à retrouver le client.
function parseAds(html, text) {
  var h = String(html || ''), out = [];
  var re = /max-height:\s*20px;[^>]*>([\s\S]*?)<\/div>(?:[\s\S]{0,400}?max-height:\s*40px;[^>]*>([\s\S]*?)<\/div>)?/gi, m;
  while ((m = re.exec(h)) && out.length < 20) {
    var name = cut(htmlToText(m[1]), 80);
    if (!name) continue;
    out.push({ name: name, text: cut(htmlToText(m[2] || ''), CONFIG.TEXT_MAX) });
  }
  if (out.length) return out;
  return adTexts(text).map(function (t) { return { name: cut(t, 80), text: '' }; });   // repli si Meta change sa mise en page
}

// Repli : lignes situées entre le résumé et le pied de page.
function adTexts(text) {
  var t = String(text || '');
  var start = t.search(/(en cours de diffusion|planifi[ée]es?|currently running|not running|ne sera pas diffus|refus[ée]es?|rejet[ée]es?)[^\n]*\n/i);
  var end = t.search(/Cet e-mail a été envoyé|This (e-)?mail was sent|Pages d.aide Meta|Meta Business Help/i);
  if (start < 0) return [];
  var body = t.slice(start, end > start ? end : undefined).split('\n').slice(1);
  var out = [];
  body.forEach(function (line) {
    line = line.replace(/^\|?\s*(\[\s*\]\([^)]*\))?\s*\|?\s*\|?\s*/, '').replace(/\s*\|\s*$/, '').trim();
    if (line.length < 3 || /^(Afficher|View|Voir|Gérer|Manage)\b/i.test(line)) return;
    if (/^\W+$/.test(line)) return;
    out.push(cut(line, CONFIG.TEXT_MAX));
  });
  return out.slice(0, 20);
}

// Reçu : montant total, compte, et détail par campagne.
function parseReceipt(subject, text) {
  var t = String(text || '').replace(/\s+/g, ' ');
  var acc = (String(subject).match(/compte\s*:\s*(\d{6,})|account ID\s*:?\s*(\d{6,})/i) || []);
  var total = (t.match(/Montant (factur[ée]|total)\s*:\s*([\d\s.,]+)\s*\$\s*US/i) || t.match(/Amount billed\s*:?\s*\$?([\d.,]+)/i) || []);
  var campaigns = [], re = /Campagne\s*:\s*(.+?)\s*R[ée]sultats\s*:\s*([\d\s.,]+)\s*\(([^)]*)\)\s*Montant\s*:\s*([\d\s.,]+)\s*\$\s*US/gi, m;
  while ((m = re.exec(t))) campaigns.push({ name: cut(m[1], 80), results: num(m[2]), resultType: cut(m[3], 30), usd: num(m[4]) });
  var tx = (t.match(/Num[ée]ro de transaction\s*:\s*([\d\-]+)/i) || []);
  var ref = (t.match(/Num[ée]ro de r[ée]f[ée]rence\s*:\s*([A-Z0-9]+)/i) || []);
  var period = (t.match(/P[ée]riode\s*:\s*(.+?)\s*Type de produit/i) || []);
  var tot = total.length ? num(total[2] !== undefined ? total[2] : total[1]) : 0;
  return { account: acc[1] || acc[2] || null, totalUsd: tot, campaigns: campaigns, transactionId: tx[1] || null, reference: ref[1] || null, period: period[1] ? cut(period[1], 60) : null };
}

function parseMetaEmail(msg) {
  var text = msg.text && msg.text.length > 40 ? msg.text : htmlToText(msg.html);
  var type = classify(msg.subject, text);
  if (!type) return null;
  var ev = {
    type: type,
    gmailId: String(msg.id),
    subject: cut(msg.subject, 160),
    createdAt: Number(msg.dateMs) || Date.now(),
    date: new Date(Number(msg.dateMs) || Date.now()).toISOString().slice(0, 10),
    handled: false
  };
  var ids = extractIds(msg.html || '');
  if (ids.account) ev.account = ids.account;
  if (type === 'approved' || type === 'rejected') {
    ev.adIds = ids.adIds.slice(0, 30);
    ev.ads = parseAds(msg.html, htmlToText(msg.html) || text);
  } else if (type === 'receipt') {
    var r = parseReceipt(msg.subject, text);
    ev.account = r.account || ev.account || null;
    ev.totalUsd = r.totalUsd;
    ev.campaigns = r.campaigns;
    ev.transactionId = r.transactionId;
    ev.reference = r.reference;
    ev.period = r.period;
  } else {
    ev.summary = cut(text.replace(/^Meta for Business\s*/i, ''), 240);
  }
  return ev;
}

// =====================================================================
//  ÉCRITURE FIRESTORE (REST, avec le compte Google du script : aucune clé à stocker)
// =====================================================================
function toValue(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(toValue) } };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (typeof v === 'object') { var f = {}; Object.keys(v).forEach(function (k) { f[k] = toValue(v[k]); }); return { mapValue: { fields: f } }; }
  return { stringValue: String(v) };
}

function writeEvent(ev) {
  var docId = 'gm_' + ev.gmailId;
  var url = 'https://firestore.googleapis.com/v1/projects/' + CONFIG.PROJECT_ID + '/databases/(default)/documents/' + CONFIG.COLLECTION + '?documentId=' + encodeURIComponent(docId);
  var fields = {};
  Object.keys(ev).forEach(function (k) { fields[k] = toValue(ev[k]); });
  var res = UrlFetchApp.fetch(url, {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() },
    payload: JSON.stringify({ fields: fields }),
    muteHttpExceptions: true
  });
  var code = res.getResponseCode();
  if (code === 200) return 'ok';
  if (code === 409) return 'exists';                                   // déjà écrit : rien à faire
  throw new Error('Firestore ' + code + ' : ' + res.getContentText().slice(0, 300));
}

if (typeof module !== 'undefined') module.exports = { parseMetaEmail: parseMetaEmail, classify: classify, extractIds: extractIds, parseReceipt: parseReceipt, parseAds: parseAds, adTexts: adTexts, htmlToText: htmlToText, toValue: toValue };
