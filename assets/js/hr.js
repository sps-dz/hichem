// =====================================================================
//  HR.JS — section RH simple (onglet « RH », menu Gestion)
//  - Dossier de chaque salarié : poste, contrat, embauche, fin de contrat / période d'essai, contacts, notes.
//  - Congés : droits annuels (30 jours par défaut), congés pris dans l'année, solde.
//  - Alertes : fin de CDD ou de période d'essai dans les 30 jours, anniversaire d'embauche, absences du mois.
//  Données dans ExtStore (document de réglages, lisible par l'admin seulement) : 'hrFiles', 'hrLeaves', 'hrCfg'.
//  Rien d'existant n'est modifié : les salariés restent dans la collection employees ; absences et paie
//  gardent leurs écrans (boutons de raccourci ici).
// =====================================================================
(function () {
  'use strict';
  if (!window.Ext || !window.ExtStore) return;
  var X = Ext, E = X.esc, S = ExtStore;

  var CONTRACTS = ['CDI', 'CDD', 'Stage', 'Freelance', 'Essai'];
  var LEAVE_TYPES = { annual: 'Congé annuel', sick: 'Maladie', unpaid: 'Sans solde', other: 'Autre' };
  var ui = { edit: null };

  function isAdmin() { var s = appState.session; return !s || s.type !== 'employee'; }
  function emps() { return (appState.employees || []).filter(function (e) { return e && e.active !== false; }); }
  function empById(id) { return (appState.employees || []).find(function (e) { return e && e.id === id; }); }
  function files() { return S.map('hrFiles'); }
  function fileOf(id) { return files()[id] || {}; }
  function leaves() { return S.list('hrLeaves'); }
  function cfg() { var c = S.get('hrCfg', {}) || {}; return { annualDays: Number(c.annualDays) > 0 ? Number(c.annualDays) : 30 }; }
  function today() { return X.today(); }
  function year() { return today().slice(0, 4); }
  function fmtDate(d) { if (!d) return '—'; var p = String(d).split('-'); return p.length === 3 ? p[2] + '/' + p[1] + '/' + p[0] : d; }
  function inp(id, val, type, ph) { return '<input id="' + id + '" type="' + (type || 'text') + '" value="' + E(val || '') + '" placeholder="' + E(ph || '') + '" class="w-full p-3 border dark:border-gray-700 rounded-xl bg-gray-50 dark:bg-gray-900 dark:text-white text-sm">'; }
  function lab(t, html) { return '<label class="block text-xs font-bold text-gray-500 mb-1">' + E(t) + html + '</label>'; }

  // Jours ouvrés comptés : tous les jours du calendrier entre deux dates (simple et vérifiable).
  function daysBetweenIncl(a, b) { return X.daysBetween(a, b) + 1; }
  function takenThisYear(empId) {
    var y = year();
    return leaves().filter(function (l) { return l.employeeId === empId && l.type === 'annual' && String(l.from).slice(0, 4) === y; })
      .reduce(function (s, l) { return s + (Number(l.days) || 0); }, 0);
  }

  function alerts() {
    var out = [], t = today(), in30 = X.addDays(t, 30);
    emps().forEach(function (e) {
      var f = fileOf(e.id), name = e.name || e.login;
      if (f.endDate && f.endDate >= t && f.endDate <= in30) out.push(['fa-file-signature', 'text-red-600', name + ' : fin de ' + (f.contract || 'contrat') + ' le ' + fmtDate(f.endDate) + ' (' + X.daysBetween(t, f.endDate) + ' j)']);
      if (f.endDate && f.endDate < t) out.push(['fa-triangle-exclamation', 'text-red-600', name + ' : contrat terminé depuis le ' + fmtDate(f.endDate) + ' — renouveler ou mettre à jour']);
      if (f.trialEnd && f.trialEnd >= t && f.trialEnd <= in30) out.push(['fa-hourglass-half', 'text-amber-600', name + ' : fin de période d\'essai le ' + fmtDate(f.trialEnd)]);
      if (f.hireDate && f.hireDate.slice(5) >= t.slice(5) && f.hireDate.slice(5) <= in30.slice(5) && f.hireDate.slice(0, 4) < t.slice(0, 4)) {
        out.push(['fa-cake-candles', 'text-indigo-600', name + ' : ' + (Number(t.slice(0, 4)) - Number(f.hireDate.slice(0, 4))) + ' an(s) d\'ancienneté le ' + fmtDate(t.slice(0, 4) + f.hireDate.slice(4))]);
      }
      var abs = (appState.absences || []).filter(function (a) { return a.employeeId === e.id && String(a.date).slice(0, 7) === t.slice(0, 7); }).length;
      if (abs >= 3) out.push(['fa-user-clock', 'text-amber-600', name + ' : ' + abs + ' absences ce mois']);
    });
    return out;
  }

  function renderList() {
    var c = cfg();
    var rows = emps().map(function (e) {
      var f = fileOf(e.id), taken = takenThisYear(e.id), left = c.annualDays - taken;
      return '<tr class="hover:bg-gray-50 dark:hover:bg-gray-700/40">' +
        '<td class="p-3"><div class="font-bold text-gray-800 dark:text-white">' + E(e.name || e.login) + '</div><div class="text-xs text-gray-500">' + E(e.title || f.position || '') + '</div></td>' +
        '<td class="p-3 text-sm">' + E(f.contract || '—') + (f.endDate ? '<div class="text-xs text-gray-500">fin ' + fmtDate(f.endDate) + '</div>' : '') + '</td>' +
        '<td class="p-3 text-sm">' + fmtDate(f.hireDate) + '</td>' +
        '<td class="p-3 text-sm text-right"><span class="font-bold ' + (left < 0 ? 'text-red-600' : 'text-gray-800 dark:text-white') + '">' + left + ' j</span><div class="text-xs text-gray-500">' + taken + ' pris</div></td>' +
        '<td class="p-3 text-right">' + (isAdmin() ? '<button onclick="hrEdit(\'' + X.js(e.id) + '\')" class="px-3 py-2 rounded-xl text-sm font-bold bg-indigo-50 text-indigo-700 hover:bg-indigo-100"><i class="fas fa-folder-open mr-1"></i>Dossier</button>' : '') + '</td></tr>';
    }).join('');
    return X.table([['Salarié'], ['Contrat'], ['Embauche'], ['Congés ' + year(), 'r'], ['', 'r']], rows, { empty: 'Aucun salarié actif (ajoutez-les dans Équipe)' });
  }

  function renderLeaves() {
    var list = leaves().slice().sort(function (a, b) { return String(b.from).localeCompare(String(a.from)); }).slice(0, 30);
    var rows = list.map(function (l) {
      var e = empById(l.employeeId);
      return '<tr><td class="p-3 text-sm font-bold">' + E(e ? (e.name || e.login) : 'Ancien salarié') + '</td><td class="p-3 text-sm">' + E(LEAVE_TYPES[l.type] || l.type) + '</td><td class="p-3 text-sm">' + fmtDate(l.from) + ' → ' + fmtDate(l.to) + '</td><td class="p-3 text-sm text-right">' + l.days + ' j</td><td class="p-3 text-sm text-gray-500">' + E(l.note || '') + '</td>' +
        '<td class="p-3 text-right">' + (isAdmin() ? '<button onclick="hrLeaveDelete(\'' + X.js(l.id) + '\')" class="text-gray-400 hover:text-red-600" title="Supprimer"><i class="fas fa-trash-alt"></i></button>' : '') + '</td></tr>';
    }).join('');
    var opts = emps().map(function (e) { return '<option value="' + E(e.id) + '">' + E(e.name || e.login) + '</option>'; }).join('');
    var form = isAdmin() ? '<div class="grid grid-cols-2 md:grid-cols-6 gap-2 mb-4">' +
      '<select id="hrLvEmp" class="p-3 border dark:border-gray-700 rounded-xl bg-gray-50 dark:bg-gray-900 dark:text-white text-sm col-span-2"><option value="">Salarié…</option>' + opts + '</select>' +
      '<select id="hrLvType" class="p-3 border dark:border-gray-700 rounded-xl bg-gray-50 dark:bg-gray-900 dark:text-white text-sm">' + Object.keys(LEAVE_TYPES).map(function (k) { return '<option value="' + k + '">' + LEAVE_TYPES[k] + '</option>'; }).join('') + '</select>' +
      '<input id="hrLvFrom" type="date" aria-label="Du" class="p-3 border dark:border-gray-700 rounded-xl bg-gray-50 dark:bg-gray-900 dark:text-white text-sm">' +
      '<input id="hrLvTo" type="date" aria-label="Au" class="p-3 border dark:border-gray-700 rounded-xl bg-gray-50 dark:bg-gray-900 dark:text-white text-sm">' +
      '<button onclick="hrLeaveAdd()" class="p-3 rounded-xl font-bold text-sm bg-indigo-600 text-white">Enregistrer</button>' +
      '<input id="hrLvNote" type="text" maxlength="120" placeholder="Note (optionnel)" class="p-3 border dark:border-gray-700 rounded-xl bg-gray-50 dark:bg-gray-900 dark:text-white text-sm col-span-2 md:col-span-6"></div>' : '';
    return form + X.table([['Salarié'], ['Type'], ['Période'], ['Jours', 'r'], ['Note'], ['', 'r']], rows, { empty: 'Aucun congé enregistré' }) +
      '<p class="text-[11px] text-gray-400 mt-2">Seuls les congés annuels sont déduits du solde (droits : ' + cfg().annualDays + ' jours par an, jours calendaires). Les congés n\'entrent pas dans la paie : pour une retenue, utilisez les absences.</p>';
  }

  function renderEditor() {
    var e = empById(ui.edit); if (!e) { ui.edit = null; return ''; }
    var f = fileOf(e.id);
    return X.card('Dossier de ' + (e.name || e.login), 'fa-folder-open',
      '<div class="grid grid-cols-1 md:grid-cols-3 gap-3">' +
        lab('Poste', inp('hrPos', f.position || e.title || '', 'text', 'ex. Media buyer')) +
        lab('Contrat', '<select id="hrContract" class="w-full p-3 border dark:border-gray-700 rounded-xl bg-gray-50 dark:bg-gray-900 dark:text-white text-sm"><option value="">—</option>' + CONTRACTS.map(function (k) { return '<option' + (f.contract === k ? ' selected' : '') + '>' + k + '</option>'; }).join('') + '</select>') +
        lab('Date d\'embauche', inp('hrHire', f.hireDate, 'date')) +
        lab('Fin de contrat (CDD, stage)', inp('hrEnd', f.endDate, 'date')) +
        lab('Fin de période d\'essai', inp('hrTrial', f.trialEnd, 'date')) +
        lab('Téléphone', inp('hrPhone', f.phone, 'tel')) +
        lab('Contact d\'urgence', inp('hrEmergency', f.emergency, 'text', 'Nom et téléphone')) +
        '<div class="md:col-span-2">' + lab('Notes (entretiens, objectifs, documents reçus…)', '<textarea id="hrNotes" rows="3" class="w-full p-3 border dark:border-gray-700 rounded-xl bg-gray-50 dark:bg-gray-900 dark:text-white text-sm">' + E(f.notes || '') + '</textarea>') + '</div>' +
      '</div>' +
      '<div class="flex flex-wrap gap-2 mt-4">' + X.btn('Enregistrer le dossier', 'hrSave()', '', 'fa-check') + X.btn('Fermer', 'hrEdit(null)', 'bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200', '') + '</div>' +
      '<p class="text-[11px] text-gray-400 mt-2">Le salaire, les identifiants et les droits restent dans Équipe. Ce dossier n\'est visible que par l\'admin.</p>');
  }

  window.hrEdit = function (id) { ui.edit = id; X.rerender(); setTimeout(function () { var el = document.getElementById('hrPos'); if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' }); }, 50); };
  window.hrSave = function () {
    if (!isAdmin()) return X.toast('Accès refusé', 'error');
    var e = empById(ui.edit); if (!e) return;
    var v = function (id) { var el = document.getElementById(id); return el ? String(el.value || '').trim() : ''; };
    var rec = { position: v('hrPos'), contract: v('hrContract'), hireDate: v('hrHire'), endDate: v('hrEnd'), trialEnd: v('hrTrial'), phone: v('hrPhone'), emergency: v('hrEmergency'), notes: v('hrNotes').slice(0, 2000), updatedAt: Date.now() };
    if (rec.endDate && rec.hireDate && rec.endDate < rec.hireDate) return X.toast('La fin de contrat est avant l\'embauche', 'error');
    files()[e.id] = rec;
    X.log('Dossier RH mis à jour', e.name || e.login); X.save(); X.toast('Dossier enregistré', 'success');
    ui.edit = null; X.rerender();
  };
  window.hrLeaveAdd = function () {
    if (!isAdmin()) return X.toast('Accès refusé', 'error');
    var emp = document.getElementById('hrLvEmp').value, type = document.getElementById('hrLvType').value, from = document.getElementById('hrLvFrom').value, to = document.getElementById('hrLvTo').value || from, note = document.getElementById('hrLvNote').value.trim();
    var e = empById(emp);
    if (!e) return X.toast('Choisissez un salarié', 'error');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || to < from) return X.toast('Dates invalides', 'error');
    var days = daysBetweenIncl(from, to);
    if (days > 90) return X.toast('90 jours maximum par congé', 'error');
    var overlap = leaves().some(function (l) { return l.employeeId === emp && !(to < l.from || from > l.to); });
    if (overlap && !confirm('Un congé existe déjà sur ces dates pour ce salarié. Enregistrer quand même ?')) return;
    leaves().push({ id: X.uid('leave'), employeeId: emp, type: type, from: from, to: to, days: days, note: note.slice(0, 120), ts: Date.now(), by: X.actor() });
    X.log('Congé enregistré', (e.name || e.login) + ' — ' + (LEAVE_TYPES[type] || type) + ' du ' + from + ' au ' + to + ' (' + days + ' j)');
    X.save(); X.toast(days + ' jour(s) de congé enregistré(s)', 'success'); X.rerender();
  };
  window.hrLeaveDelete = function (id) {
    if (!isAdmin()) return X.toast('Accès refusé', 'error');
    var arr = leaves(), i = arr.findIndex(function (l) { return l.id === id; }); if (i < 0) return;
    var l = arr[i], e = empById(l.employeeId);
    if (!confirm('Supprimer ce congé (' + (e ? (e.name || e.login) : '') + ', ' + fmtDate(l.from) + ' → ' + fmtDate(l.to) + ') ?')) return;
    arr.splice(i, 1); X.log('Congé supprimé', (e ? (e.name || e.login) : '') + ' — ' + l.from + ' au ' + l.to); X.save(); X.rerender();
  };
  window.hrSetAnnualDays = function () {
    if (!isAdmin()) return X.toast('Accès refusé', 'error');
    var n = Number(document.getElementById('hrAnnual').value);
    if (!(n > 0 && n <= 60)) return X.toast('Entre 1 et 60 jours', 'error');
    S.set('hrCfg', { annualDays: n }, true); X.log('Droits à congé modifiés', n + ' jours par an'); X.save(); X.rerender();
  };

  X.registerTab('rh', {
    nav: { group: 'gestion', groupLabel: 'Gestion', groupIcon: 'fa-briefcase', label: 'RH', icon: 'fa-id-card' },
    render: function (c) {
      var al = alerts(), list = emps();
      var onLeave = leaves().filter(function (l) { return l.from <= today() && l.to >= today(); }).length;
      var cdd = list.filter(function (e) { return /CDD|Stage|Essai/.test(fileOf(e.id).contract || ''); }).length;
      c.innerHTML =
        '<div class="mb-4"><h2 class="text-2xl font-bold text-gray-800 dark:text-white"><i class="fas fa-id-card text-indigo-600 mr-2"></i>Ressources humaines</h2><p class="text-xs text-gray-500 mt-1">Dossiers des salariés, congés et alertes. Salaires et droits : Équipe · Retenues : Paie.</p></div>' +
        '<div class="grid grid-cols-2 md:grid-cols-4 gap-3 mb-6">' +
          X.kpi('Salariés actifs', list.length, '', 'fa-users') + X.kpi('En congé aujourd\'hui', onLeave, '', 'fa-umbrella-beach') +
          X.kpi('Contrats temporaires', cdd, '', 'fa-file-contract') + X.kpi('Alertes', al.length, al.length ? 'text-red-600' : 'text-green-600', 'fa-bell') +
        '</div>' +
        (ui.edit ? renderEditor() : '') +
        X.card('Alertes', 'fa-bell', al.length ? '<div class="space-y-2">' + al.map(function (a) { return '<div class="flex items-center gap-3 p-3 rounded-xl bg-gray-50 dark:bg-gray-900 text-sm"><i class="fas ' + a[0] + ' ' + a[1] + '"></i><span class="dark:text-gray-200">' + E(a[2]) + '</span></div>'; }).join('') + '</div>' : '<p class="text-sm text-gray-500">Rien à signaler 🎉</p>',
          '<div class="flex flex-wrap gap-2">' + X.btn('Absences', 'openAbsenceHistoryModal()', 'bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200', 'fa-user-clock') + (typeof hasTabAccess !== 'function' || hasTabAccess('performance') ? X.btn('Équipe & paie', "showTab('performance')", 'bg-gray-100 dark:bg-gray-700 text-gray-700 dark:text-gray-200', 'fa-money-check-dollar') : '') + '</div>') +
        X.card('Salariés', 'fa-users', renderList()) +
        X.card('Congés', 'fa-umbrella-beach', renderLeaves(), isAdmin() ? '<div class="flex items-center gap-2 text-sm"><span class="text-gray-500">Droits / an</span><input id="hrAnnual" type="number" min="1" max="60" value="' + cfg().annualDays + '" class="w-20 p-2 border dark:border-gray-700 rounded-xl bg-gray-50 dark:bg-gray-900 dark:text-white"><button onclick="hrSetAnnualDays()" class="px-3 py-2 rounded-xl bg-gray-100 dark:bg-gray-700 text-sm font-bold dark:text-gray-200">OK</button></div>' : '');
    }
  });
  if (typeof X.installTabs === 'function' && document.readyState !== 'loading') { try { X.installTabs(); } catch (e) {} }
})();
