(function () {
  var LATE_DAYS = (window.APP_CONFIG && window.APP_CONFIG.lateDays) || 7;
  var rows = [], filter = 'all', user = null, unsub = null;
  var photos = { gate: null, item: null, ret: null };
  var $ = function (id) { return document.getElementById(id); };

  var PERMS = {
    security: { log: true, ret: true, edit: false, users: false },
    manager: { log: false, ret: false, edit: false, users: false },
    admin: { log: true, ret: true, edit: true, users: true }
  };
  function can(a) { return !!(user && PERMS[user.role] && PERMS[user.role][a]); }

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function pad(n) { return String(n).padStart(2, '0'); }
  function ymd(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function today() { return ymd(new Date()); }
  function addDays(d, n) { var x = new Date(d + 'T00:00:00'); x.setDate(x.getDate() + n); return ymd(x); }
  function daysBetween(a, b) { return Math.round((new Date(b + 'T00:00:00') - new Date(a + 'T00:00:00')) / 864e5); }
  function fmt(d) {
    if (!d) return '-';
    var p = d.split('-'), m = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    return +p[2] + ' ' + m[+p[1] - 1] + ' ' + p[0];
  }
  function status(r) {
    if (r.kind === 'site') return r.returnedOn ? { k: 'back', t: 'Returned', c: 'p-ok' } : { k: 'site', t: 'No return expected', c: 'p-na' };
    if (r.returnedOn) return { k: 'back', t: 'Returned ' + fmt(r.returnedOn), c: 'p-ok' };
    var due = r.expectedReturn || addDays(r.dateOut, LATE_DAYS);
    if (today() > due) { var o = daysBetween(due, today()); return { k: 'late', t: 'Overdue by ' + o + (o === 1 ? ' day' : ' days'), c: 'p-late' }; }
    var d = daysBetween(r.dateOut, today());
    return { k: 'out', t: 'Out ' + d + (d === 1 ? ' day' : ' days'), c: 'p-out' };
  }

  function hydrate(root) {
    root.querySelectorAll('img[data-pid]').forEach(function (im) {
      var u = API.photoUrl(im.getAttribute('data-pid'));
      im.onerror = function () { im.alt = 'Photo unavailable'; im.classList.add('photo-unavailable'); };
      im.src = u;
      var a = im.closest('a'); if (a) a.href = u;
    });
  }

  function evidenceCard(label, id, record, type, date) {
    if (!id) return '';
    var match = id.match(/\.(jpg|png|webp)$/i);
    var extension = match ? match[1].toLowerCase() : 'jpg';
    var day = (date || record.dateOut || 'record').replace(/[^0-9-]/g, '');
    var filename = 'dalal-' + type + '-' + day + '.' + extension;
    var url = API.photoUrl(id);
    return '<article class="evidence-card">' +
      '<a class="evidence-preview" href="' + esc(url) + '" target="_blank" rel="noopener" aria-label="Open ' + esc(label) + '">' +
      '<img loading="lazy" data-pid="' + esc(id) + '" alt="' + esc(label) + '"></a>' +
      '<div class="evidence-caption"><span>' + esc(label) + '</span>' +
      '<a class="evidence-download" href="' + esc(url) + '" download="' + esc(filename) + '" aria-label="Download ' + esc(label) + '">' +
      'Download image <span aria-hidden="true">↓</span></a></div></article>';
  }

  function recordFact(label, value) {
    return '<div class="record-fact"><span>' + esc(label) + '</span><b>' + esc(value || '-') + '</b></div>';
  }

  function render() {
    var q = $('q').value.trim().toLowerCase();
    var list = rows.slice().sort(function (a, b) { return (b.dateOut || '').localeCompare(a.dateOut || '') || (b.createdAt || 0) - (a.createdAt || 0); });
    var out = rows.filter(function (r) { return r.kind === 'sample' && !r.returnedOn; });
    $('sAll').textContent = rows.length;
    $('sOut').textContent = out.length;
    $('sLate').textContent = out.filter(function (r) { return status(r).k === 'late'; }).length;
    $('sBack').textContent = rows.filter(function (r) { return r.returnedOn; }).length;
    list = list.filter(function (r) {
      var s = status(r).k;
      if (filter === 'out' && !(r.kind === 'sample' && !r.returnedOn)) return false;
      if (filter !== 'all' && filter !== 'out' && s !== filter) return false;
      if (q && [r.item, r.projectName, r.takenBy, r.approvedBy, r.recordedBy, r.loggedBy, r.notes].join(' ').toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
    var g = $('grid');
    if (!list.length) {
      g.innerHTML = '<div class="empty">' + (rows.length ? 'Nothing matches this filter.' : (can('log') ? 'No entries yet. Tap "Log item out" to add the first one.' : 'No entries yet.')) + '</div>';
      return;
    }
    g.innerHTML = list.map(function (r) {
      var s = status(r);
      return '<article class="card' + (s.k === 'late' ? ' overdue' : '') + '" data-id="' + esc(r.id) + '" role="button" tabindex="0" aria-label="View record: ' + esc(r.item || 'item') + '">' +
        '<div class="thumbs"><div>' + (r.itemImg ? '<img loading="lazy" data-pid="' + esc(r.itemImg) + '" alt="Photo of item">' : '') + '<small>Item</small></div>' +
        '<div>' + (r.gateImg ? '<img loading="lazy" data-pid="' + esc(r.gateImg) + '" alt="Gate pass photo">' : '') + '<small>Gate pass</small></div></div>' +
        '<div class="cb"><div><span class="pill ' + s.c + '">' + esc(s.t) + '</span></div><h3>' + esc(r.item || '(no description)') + '</h3>' +
        (r.projectName ? '<div class="meta">Project: <b>' + esc(r.projectName) + '</b></div>' : '') +
        '<div class="meta">Taken by <b>' + esc(r.takenBy) + '</b></div>' +
        '<div class="meta">Gate pass signed / authorized by ' + esc(r.approvedBy) + '</div>' +
        '<div class="meta">Recorded by security: ' + esc(r.recordedBy || r.loggedBy) + '</div>' +
        '<div class="meta">Out ' + fmt(r.dateOut) + '</div></div></article>';
    }).join('');
    hydrate(g);
  }

  function openModal(id) {
    var r = rows.filter(function (x) { return x.id === id; })[0]; if (!r) return;
    var s = status(r);
    var h = '<div class="record-modal-head"><div class="record-title"><span class="eyebrow">MOVEMENT RECORD</span>' +
      '<h2>' + esc(r.item || '(no description)') + '</h2><span class="pill ' + s.c + '">' + esc(s.t) + '</span></div>' +
      '<button id="xClose" class="modal-close">Close <span aria-hidden="true">×</span></button></div>';
    h += '<div class="record-timeline"><section class="record-stage"><div class="stage-heading">' +
      '<span class="stage-number">01</span><div><h3>Item taken out</h3><p>' + fmt(r.dateOut) + ' · ' + (r.kind === 'sample' ? 'Sample' : 'Site material') + '</p></div></div>' +
      '<div class="evidence-grid">' + evidenceCard('Item photo', r.itemImg, r, 'item', r.dateOut) +
      evidenceCard('Gate pass', r.gateImg, r, 'gate-pass', r.dateOut) + '</div>' +
      '<div class="record-facts">' + recordFact('Taken out by', r.takenBy) +
      recordFact('Gate pass signed / authorized by', r.approvedBy) +
      recordFact('Security officer recording this', r.recordedBy) +
      (r.projectName ? recordFact('Project', r.projectName) : '') +
      (r.expectedReturn ? recordFact('Expected back', fmt(r.expectedReturn)) : '') +
      recordFact('Recorder account', r.loggedBy) +
      (r.notes ? recordFact('Notes', r.notes) : '') + '</div></section>';

    h += '<section class="record-stage return-stage' + (r.returnedOn ? ' is-returned' : '') + '">' +
      '<div class="stage-heading"><span class="stage-number">' + (r.returnedOn ? '02' : '↳') + '</span><div>' +
      '<h3>' + (r.returnedOn ? 'Returned to site' : (r.kind === 'sample' ? 'Return record' : 'Return status')) + '</h3>' +
      '<p>' + (r.returnedOn ? fmt(r.returnedOn) + ' · Return attached to this movement' :
        (r.kind === 'sample' ? 'Return evidence will be added to this record' : 'No return expected')) + '</p></div></div>';
    if (r.returnedOn) {
      h += '<div class="evidence-grid return-evidence">' +
        evidenceCard('Returned item photo', r.returnedImg, r, 'returned-item', r.returnedOn) + '</div>' +
        '<div class="record-facts return-facts">' + recordFact('Received by', r.receivedBy) +
        recordFact('Date returned', fmt(r.returnedOn)) + '</div>';
    } else if (r.kind === 'sample') {
      h += '<div class="awaiting-return"><span class="awaiting-icon">↗</span><div><b>Awaiting return</b>' +
        '<span>When the sample comes back, security can add the return date and photo here.</span></div></div>';
    } else {
      h += '<div class="no-return-note">This movement was logged as site material with no return expected.</div>';
    }

    var showRet = r.kind === 'sample' && !r.returnedOn && can('ret');
    if (showRet) {
      h += '<div class="return-form-wrap"><div class="return-form-heading"><b>Record the sample return</b>' +
        '<span>The return will stay linked to this original movement.</span></div>' +
        '<div class="two"><label>Date returned <input type="date" id="rDate" value="' + today() + '"></label>' +
        '<label>Received by <input id="rBy" value="' + esc((user && user.name) || '') + '"></label></div>' +
        '<div><div class="photo-label">Photo of returned item</div><div class="photo" id="pRet">' +
        '<span class="photo-plus">＋</span><span class="photo-hint">Take or choose a photo</span>' +
        '<input type="file" accept="image/*" capture="environment" aria-label="Choose returned item photo"></div></div>' +
        '<div class="err" id="rErr"></div><button class="primary" id="rSave">Save return to this record <span aria-hidden="true">→</span></button></div>';
    }
    h += '</section></div>';
    if (can('edit')) h += '<div class="record-actions"><button id="eBtn">Edit details</button><button id="dBtn" class="danger-button">Delete record</button></div><div id="eBox"></div>';
    $('sheet').innerHTML = h; $('modal').classList.add('show');
    hydrate($('sheet'));
    $('xClose').onclick = closeModal;
    if (can('edit')) { $('eBtn').onclick = function () { editForm(r); }; $('dBtn').onclick = function () { delAsk(r); }; }
    if (showRet) { bindPhoto($('pRet'), 'ret', 1000); $('rSave').onclick = function () { saveReturn(r); }; }
  }

  function editForm(r) {
    var b = $('eBox');
    b.innerHTML = '<div class="panel form" style="max-width:none;margin-top:8px"><b>Edit details</b>' +
      '<label>Item <input id="eItem" value="' + esc(r.item) + '"></label>' +
      '<label>Project name <span class="optional">(optional)</span><input id="eProject" maxlength="200" value="' + esc(r.projectName) + '"></label>' +
      '<div class="two"><label>Taken out by <input id="eTaken" value="' + esc(r.takenBy) + '"></label><label>Gate pass signed / authorized by <input id="eAppr" value="' + esc(r.approvedBy) + '"></label></div>' +
      '<label>Security officer recording this <input id="eRecordedBy" value="' + esc(r.recordedBy) + '"></label>' +
      '<div class="two"><label>Date out <input type="date" id="eDate" value="' + esc(r.dateOut) + '"></label>' +
      (r.kind === 'sample' ? '<label>Return by <input type="date" id="eExp" value="' + esc(r.expectedReturn || '') + '"></label>' : '') + '</div>' +
      '<label>Notes <textarea id="eNotes" rows="2">' + esc(r.notes) + '</textarea></label><div class="err" id="eErr"></div>' +
      '<div class="row"><button class="primary" id="eSave">Save changes</button><button id="eCancel">Cancel</button></div></div>';
    $('eCancel').onclick = function () { b.innerHTML = ''; };
    $('eSave').onclick = function () {
      var u = { item: $('eItem').value.trim(), takenBy: $('eTaken').value.trim(), approvedBy: $('eAppr').value.trim(), dateOut: $('eDate').value, notes: $('eNotes').value.trim() };
      u.projectName = $('eProject').value.trim();
      if ($('eRecordedBy').value.trim()) u.recordedBy = $('eRecordedBy').value.trim();
      if (r.kind === 'sample') u.expectedReturn = $('eExp').value;
      if (!u.item || !u.takenBy || !u.approvedBy || !u.dateOut) { $('eErr').textContent = 'Item, both names and date out are required.'; return; }
      $('eSave').disabled = true;
      API.update(r.id, u).then(closeModal).catch(function (e) { $('eErr').textContent = (e && e.message) || 'Could not save changes.'; $('eSave').disabled = false; });
    };
  }

  function delAsk(r) {
    var b = $('eBox');
    b.innerHTML = '<div class="panel form" style="max-width:none;margin-top:8px"><b>Delete this entry?</b><div class="note">This cannot be undone.</div><div class="err" id="eErr"></div>' +
      '<div class="row"><button class="primary" id="dYes">Delete entry</button><button id="dNo">Cancel</button></div></div>';
    $('dNo').onclick = function () { b.innerHTML = ''; };
    $('dYes').onclick = function () {
      $('dYes').disabled = true;
      API.remove(r.id).then(function (result) {
        closeModal();
        if (result && result.warning) alert(result.warning);
      }).catch(function (e) { $('eErr').textContent = (e && e.message) || 'Could not delete.'; $('dYes').disabled = false; });
    };
  }

  function closeModal() { $('modal').classList.remove('show'); photos.ret = null; }
  $('modal').addEventListener('click', function (e) { if (e.target === $('modal')) closeModal(); });

  function shrink(file, max) {
    return new Promise(function (res, rej) {
      var u = URL.createObjectURL(file), im = new Image();
      im.onload = function () {
        var sc = Math.min(1, max / Math.max(im.width, im.height)), c = document.createElement('canvas');
        c.width = Math.round(im.width * sc); c.height = Math.round(im.height * sc);
        c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
        c.toBlob(function (b) { URL.revokeObjectURL(u); b ? res(b) : rej(new Error('Could not read the photo.')); }, 'image/jpeg', 0.75);
      };
      im.onerror = function () { rej(new Error('Could not read the photo.')); };
      im.src = u;
    });
  }
  function bindPhoto(box, key, max) {
    var inp = box.querySelector('input');
    inp.addEventListener('change', function () {
      var f = inp.files && inp.files[0]; if (!f) return;
      shrink(f, max).then(function (b) {
        photos[key] = b;
        var old = box.querySelector('img'); if (old) old.remove();
        var im = document.createElement('img'); im.src = URL.createObjectURL(b); box.insertBefore(im, box.firstChild);
        var sp = box.querySelector('.photo-hint') || box.querySelector('span:not(.photo-plus)');
        if (sp) sp.textContent = 'Tap to retake';
      }).catch(function (e) { alert(e.message); });
    });
  }

  function saveNew() {
    var v = {
      kind: $('kind').value, item: $('item').value.trim(), projectName: $('projectName').value.trim(), takenBy: $('takenBy').value.trim(), approvedBy: $('approvedBy').value.trim(),
      dateOut: $('dateOut').value, recordedBy: $('recordedBy').value.trim(), notes: $('notes').value.trim(),
      expectedReturn: $('kind').value === 'sample' ? $('expRet').value : ''
    };
    var err = $('err'); err.textContent = '';
    if (!v.item || !v.takenBy || !v.approvedBy || !v.recordedBy || !v.dateOut) { err.textContent = 'Fill in the item, who took it, the gate-pass signer/authorizer, security officer and date.'; return; }
    if (v.kind === 'sample' && !v.expectedReturn) { err.textContent = 'Set the expected return date for this sample.'; return; }
    if (v.kind === 'sample' && v.expectedReturn < v.dateOut) { err.textContent = 'The expected return date cannot be before the date taken out.'; return; }
    if (!photos.gate || !photos.item) { err.textContent = 'Add both photos: the gate pass and the item.'; return; }
    var btn = $('save'); btn.disabled = true; btn.textContent = 'Saving';
    Promise.all([API.uploadPhoto(photos.gate), API.uploadPhoto(photos.item)]).then(function (ids) {
      v.gateImg = ids[0]; v.itemImg = ids[1]; v.createdAt = Date.now();
      return API.add(v);
    }).then(function () {
      ['item', 'projectName', 'takenBy', 'approvedBy', 'notes'].forEach(function (k) { $(k).value = ''; });
      photos.gate = photos.item = null;
      ['pGate', 'pItem'].forEach(function (id) {
        var b = $(id), i = b.querySelector('img'), hint = b.querySelector('.photo-hint');
        if (i) i.remove();
        if (hint) hint.textContent = 'Take or choose a photo';
      });
      show('dash');
    }).catch(function (e) { err.textContent = (e && e.message) || 'Could not save the entry. Try again.'; })
      .then(function () { btn.disabled = false; btn.textContent = 'Save movement'; });
  }

  function saveReturn(r) {
    var err = $('rErr'); err.textContent = '';
    var date = $('rDate').value, by = $('rBy').value.trim();
    if (!date || !by) { err.textContent = 'Add the return date and the name of who received it.'; return; }
    if (date < r.dateOut) { err.textContent = 'The return date cannot be before the date taken out.'; return; }
    if (!photos.ret) { err.textContent = 'Add a photo of the returned item.'; return; }
    var btn = $('rSave'); btn.disabled = true; btn.textContent = 'Saving';
    API.uploadPhoto(photos.ret).then(function (id) {
      return API.update(r.id, { returnedOn: date, receivedBy: by, returnedImg: id });
    }).then(closeModal).catch(function (e) { err.textContent = (e && e.message) || 'Could not save the return.'; btn.disabled = false; btn.textContent = 'Save return'; });
  }

  function show(v) {
    $('vDash').classList.toggle('hide', v !== 'dash');
    $('vNew').classList.toggle('hide', v !== 'new');
    $('vUsers').classList.toggle('hide', v !== 'users');
    $('tDash').classList.toggle('on', v === 'dash');
    $('tNew').classList.toggle('on', v === 'new');
    $('tUsers').classList.toggle('on', v === 'users');
    if (v === 'new') {
      $('recordedBy').value = $('recordedBy').value || (user && user.name) || '';
      $('dateOut').value = $('dateOut').value || today();
      $('expRet').value = $('expRet').value || addDays(today(), LATE_DAYS);
      toggleExp();
    }
    if (v === 'users') loadUsers();
  }
  function toggleExp() { $('lExp').classList.toggle('hide', $('kind').value !== 'sample'); }

  function startApp() {
    $('vLogin').classList.add('hide'); $('app').classList.remove('hide');
    $('whoName').textContent = user.name || user.employeeId;
    $('userAvatar').textContent = (user.name || user.employeeId || 'D').charAt(0).toUpperCase();
    $('whoRole').textContent = (user.role || 'company') + ' account';
    $('tNew').classList.toggle('hide', !can('log'));
    $('tUsers').classList.toggle('hide', !can('users'));
    show('dash');
    if (unsub) unsub();
    unsub = API.subscribe(function (r) { rows = r; render(); }, function (e) {
      $('grid').innerHTML = '<div class="empty">' + esc((e && e.message) || 'Could not load the register. Check your connection and try again.') + '</div>';
    });
  }
  function showLogin(message, setupRequired) {
    $('app').classList.add('hide'); $('vLogin').classList.remove('hide');
    $('loginForm').classList.toggle('hide', !!setupRequired);
    $('bootstrapBox').classList.toggle('hide', !setupRequired);
    $('loginHelp').classList.toggle('hide', !!setupRequired);
    $('loginNote').textContent = setupRequired
      ? 'No employee accounts exist yet. Set up the first administrator account.'
      : 'Sign in with your employee ID and password.';
    $('lErr').textContent = message || '';
  }

  function loadUsers() {
    var g = $('usersGrid');
    g.innerHTML = '<div class="empty">Loading accounts…</div>';
    API.listUsers().then(function (users) {
      if (!users.length) {
        g.innerHTML = '<div class="empty">No employee accounts found.</div>';
        return;
      }
      g.innerHTML = users.map(function (account) {
        var isSelf = account.employeeId === user.employeeId;
        var active = !!account.active;
        return '<article class="panel user-row" data-employee-id="' + esc(account.employeeId) + '">' +
          '<div class="user-row-identity"><b>' + esc(account.employeeId) + '</b><span>' + esc(account.name) + '</span>' +
          '<small>' + (active ? 'Active account' : 'Deactivated') + (isSelf ? ' · You' : '') + '</small></div>' +
          '<label>Role<select class="user-role">' +
          ['security', 'manager', 'admin'].map(function (role) {
            return '<option value="' + role + '"' + (account.role === role ? ' selected' : '') + '>' + role.charAt(0).toUpperCase() + role.slice(1) + '</option>';
          }).join('') + '</select></label>' +
          '<button class="user-action" data-action="save-role">Save role</button>' +
          '<button class="user-action" data-action="toggle-active" data-active="' + active + '"' +
          (isSelf && active ? ' disabled title="You cannot deactivate your own account."' : '') + '>' +
          (active ? 'Deactivate' : 'Reactivate') + '</button>' +
          '<label>New password<input class="user-password" type="password" autocomplete="new-password" minlength="12" placeholder="At least 12 characters"></label>' +
          '<button class="user-action" data-action="reset-password"' + (isSelf ? ' disabled title="Ask another administrator to reset your password."' : '') + '>Set password</button>' +
          '<div class="err user-row-error"></div></article>';
      }).join('');
    }).catch(function (e) {
      g.innerHTML = '<div class="empty">' + esc((e && e.message) || 'Could not load employee accounts.') + '</div>';
    });
  }

  function accountAction(button) {
    var card = button.closest('.user-row');
    var employeeId = card.getAttribute('data-employee-id');
    var action = button.getAttribute('data-action');
    var error = card.querySelector('.user-row-error');
    var patch;
    error.textContent = '';
    if (action === 'save-role') patch = { role: card.querySelector('.user-role').value };
    else if (action === 'toggle-active') patch = { active: button.getAttribute('data-active') !== 'true' };
    else if (action === 'reset-password') {
      var password = card.querySelector('.user-password').value;
      if (password.length < 12 || password.length > 128) {
        error.textContent = 'New password must be between 12 and 128 characters.';
        return;
      }
      patch = { password: password };
    }
    if (!patch) return;
    button.disabled = true;
    API.updateUser(employeeId, patch).then(function () {
      if (employeeId === user.employeeId && action === 'save-role') window.location.reload();
      else loadUsers();
    }).catch(function (e) {
      error.textContent = (e && e.message) || 'Could not update this account.';
      button.disabled = false;
    });
  }

  $('loginForm').addEventListener('submit', function (e) {
    e.preventDefault();
    $('lErr').textContent = '';
    $('loginSubmit').disabled = true;
    API.login($('loginEmployeeId').value.trim(), $('loginPassword').value).then(function (loggedIn) {
      user = loggedIn;
      $('loginPassword').value = '';
      startApp();
    }).catch(function (error) {
      $('lErr').textContent = (error && error.message) || 'Could not sign in.';
    }).then(function () {
      $('loginSubmit').disabled = false;
    });
  });

  $('bootstrapForm').addEventListener('submit', function (e) {
    e.preventDefault();
    $('lErr').textContent = '';
    $('bootstrapSubmit').disabled = true;
    API.bootstrap({
      bootstrapToken: $('bootstrapToken').value,
      employeeId: $('bootstrapEmployeeId').value.trim(),
      name: $('bootstrapName').value.trim(),
      password: $('bootstrapPassword').value
    }).then(function (created) {
      user = created;
      $('bootstrapToken').value = '';
      $('bootstrapPassword').value = '';
      startApp();
    }).catch(function (error) {
      $('lErr').textContent = (error && error.message) || 'Could not create the administrator account.';
    }).then(function () {
      $('bootstrapSubmit').disabled = false;
    });
  });

  $('createUser').addEventListener('click', function () {
    $('usersErr').textContent = '';
    var data = {
      employeeId: $('newEmployeeId').value.trim(),
      name: $('newUserName').value.trim(),
      role: $('newUserRole').value,
      password: $('newUserPassword').value
    };
    if (!data.employeeId || !data.name || data.password.length < 12 || data.password.length > 128) {
      $('usersErr').textContent = 'Enter an employee ID, full name, and a password between 12 and 128 characters.';
      return;
    }
    $('createUser').disabled = true;
    API.createUser(data).then(function () {
      $('newEmployeeId').value = '';
      $('newUserName').value = '';
      $('newUserPassword').value = '';
      loadUsers();
    }).catch(function (e) {
      $('usersErr').textContent = (e && e.message) || 'Could not create the account.';
    }).then(function () {
      $('createUser').disabled = false;
    });
  });

  $('usersGrid').addEventListener('click', function (e) {
    var button = e.target.closest('button[data-action]');
    if (button && !button.disabled) accountAction(button);
  });
  $('bOut').onclick = function () {
    if (unsub) unsub();
    API.signOut().catch(function (e) { alert((e && e.message) || 'Could not sign out.'); });
  };
  $('tDash').onclick = function () { show('dash'); };
  $('tNew').onclick = function () { show('new'); };
  $('tUsers').onclick = function () { show('users'); };
  $('kind').onchange = toggleExp;
  $('save').onclick = saveNew;
  $('q').addEventListener('input', render);
  document.querySelectorAll('.chip').forEach(function (b) {
    b.onclick = function () {
      filter = b.getAttribute('data-f');
      document.querySelectorAll('.chip').forEach(function (x) { x.classList.toggle('on', x === b); });
      render();
    };
  });
  $('grid').addEventListener('click', function (e) { var c = e.target.closest('.card'); if (c) openModal(c.getAttribute('data-id')); });
  $('grid').addEventListener('keydown', function (e) {
    var c = e.target.closest('.card');
    if (c && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openModal(c.getAttribute('data-id')); }
  });
  document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && $('modal').classList.contains('show')) closeModal(); });
  bindPhoto($('pGate'), 'gate', 1400);
  bindPhoto($('pItem'), 'item', 1000);
  toggleExp();

  API.init().then(function (auth) {
    if (auth.setupRequired) showLogin('', true);
    else {
      user = API.getUser();
      if (user) startApp(); else showLogin();
    }
  }).catch(function (e) {
    var message = (e && e.message) || 'Could not verify your company account.';
    showLogin(message);
  });
})();
