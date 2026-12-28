(function () {
  var LATE_DAYS = (window.APP_CONFIG && window.APP_CONFIG.lateDays) || 7;
  var rows = [], filter = 'all', user = null, unsub = null, savingMovement = false, checkingAuth = false, toastTimer = null, replacingEntry = null, replacementDocumentId = null;
  var photos = { gate: null, item: null, ret: null };
  var $ = function (id) { return document.getElementById(id); };

  var PERMS = {
    security: { log: true, ret: true, edit: false, correct: true, void: true, users: false },
    manager: { log: false, ret: false, edit: false, users: false },
    admin: { log: false, ret: false, edit: false, users: true }
  };
  function can(a) { return !!(user && PERMS[user.role] && PERMS[user.role][a]); }

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function setTheme(mode, persist) {
    document.documentElement.setAttribute('data-theme', mode);
    document.querySelectorAll('.theme-toggle').forEach(function (button) {
      var nextMode = mode === 'dark' ? 'light' : 'dark';
      var label = 'Switch to ' + nextMode + ' mode';
      button.setAttribute('aria-label', label);
      button.title = label;
      button.querySelector('.theme-icon').textContent = mode === 'dark' ? '☀' : '☾';
      button.querySelector('.theme-text').textContent = mode === 'dark' ? 'Light mode' : 'Dark mode';
    });
    if (persist) localStorage.setItem('dalal-theme', mode);
  }
  function initializeTheme() {
    setTheme(localStorage.getItem('dalal-theme') === 'dark' ? 'dark' : 'light', false);
  }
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
  function fmtDateTime(value) {
    var date = new Date(value);
    return Number.isNaN(date.getTime()) ? '-' : date.toLocaleString();
  }
  function status(r) {
    if (r.voided) return { k: 'voided', t: 'Voided', c: 'p-void' };
    if (r.direction === 'in') return { k: 'in', t: 'Received', c: 'p-in' };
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

  function updateProjectFilter() {
    var select = $('projectFilter');
    var selected = select.value;
    var projects = Array.from(new Set(rows.map(function (r) { return r.projectName; }).filter(Boolean)))
      .sort(function (a, b) { return a.localeCompare(b); });
    select.innerHTML = '<option value="">All projects</option>' + projects.map(function (project) {
      return '<option value="' + esc(project) + '">' + esc(project) + '</option>';
    }).join('');
    if (projects.indexOf(selected) >= 0) select.value = selected;
  }

  function render() {
    updateProjectFilter();
    var q = $('q').value.trim().toLowerCase();
    var direction = $('directionFilter').value;
    var project = $('projectFilter').value;
    var dateFrom = $('dateFrom').value;
    var dateTo = $('dateTo').value;
    var activeRows = rows.filter(function (r) { return !r.voided; });
    var list = rows.filter(function (r) { return filter === 'voided' ? r.voided : !r.voided; })
      .sort(function (a, b) { return (b.dateOut || '').localeCompare(a.dateOut || '') || (b.createdAt || 0) - (a.createdAt || 0); });
    var out = activeRows.filter(function (r) { return r.kind === 'sample' && !r.returnedOn; });
    $('sAll').textContent = activeRows.length;
    $('sIn').textContent = activeRows.filter(function (r) { return r.direction === 'in'; }).length;
    $('sOut').textContent = out.length;
    $('sLate').textContent = out.filter(function (r) { return status(r).k === 'late'; }).length;
    $('sBack').textContent = activeRows.filter(function (r) { return r.returnedOn; }).length;
    list = list.filter(function (r) {
      var s = status(r).k;
      var movementDirection = r.direction || 'out';
      if (direction !== 'all' && movementDirection !== direction) return false;
      if (filter === 'still-out' && !(movementDirection === 'out' && r.kind === 'sample' && !r.returnedOn)) return false;
      if (filter !== 'all' && filter !== 'still-out' && s !== filter) return false;
      if (project && r.projectName !== project) return false;
      if (dateFrom && r.dateOut < dateFrom) return false;
      if (dateTo && r.dateOut > dateTo) return false;
      if (q && [r.item, r.projectName, r.receivedFrom, r.takenBy, r.approvedBy, r.recordedBy, r.loggedBy, r.notes, r.voidReason].join(' ').toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
    var g = $('grid');
    if (dateFrom && dateTo && dateFrom > dateTo) {
      g.innerHTML = '<div class="empty">The start date must be on or before the end date.</div>';
      return;
    }
    if (!list.length) {
      var emptyMessage = filter === 'voided'
        ? 'No voided entries.'
        : (rows.length && !activeRows.length
          ? 'No active movements. Select “Voided” to review replaced entries.'
          : (rows.length ? 'Nothing matches these filters.' : (can('log') ? 'No entries yet. Tap "Log item in" or "Log item out" to add the first one.' : 'No entries yet.')));
      g.innerHTML = '<div class="empty">' + emptyMessage + '</div>';
      return;
    }
    g.innerHTML = list.map(function (r) {
      var s = status(r);
      var incoming = r.direction === 'in';
      var documentLabel = incoming ? 'Waybill / invoice' : 'Gate pass';
      return '<article class="card' + (s.k === 'late' ? ' overdue' : '') + (r.voided ? ' voided' : '') + '" data-id="' + esc(r.id) + '" role="button" tabindex="0" aria-label="View record: ' + esc(r.item || 'item') + '">' +
        '<div class="thumbs"><div>' + (r.itemImg ? '<img loading="lazy" data-pid="' + esc(r.itemImg) + '" alt="Photo of item">' : '') + '<small>Item</small></div>' +
        '<div>' + (r.documentImg ? '<img loading="lazy" data-pid="' + esc(r.documentImg) + '" alt="' + esc(documentLabel) + ' photo">' : '') + '<small>' + esc(documentLabel) + '</small></div></div>' +
        '<div class="cb"><div><span class="pill ' + s.c + '">' + esc(s.t) + '</span></div><h3>' + esc(r.item || '(no description)') + '</h3>' +
        (r.projectName ? '<div class="meta">Project: <b>' + esc(r.projectName) + '</b></div>' : '') +
        (incoming
          ? (r.receivedFrom ? '<div class="meta">Received from <b>' + esc(r.receivedFrom) + '</b></div>' : '') +
            '<div class="meta">Recorded by security: ' + esc(r.recordedBy || r.loggedBy) + '</div>' +
            '<div class="meta">Received ' + fmt(r.dateOut) + '</div>'
          : '<div class="meta">Taken by <b>' + esc(r.takenBy) + '</b></div>' +
            '<div class="meta">Gate pass signed / authorized by ' + esc(r.approvedBy) + '</div>' +
            '<div class="meta">Recorded by security: ' + esc(r.recordedBy || r.loggedBy) + '</div>' +
            '<div class="meta">Out ' + fmt(r.dateOut) + '</div>') +
        (r.voided ? '<div class="meta">Replacement reason: ' + esc(r.voidReason) + '</div>' : '') +
        '</div></article>';
    }).join('');
    hydrate(g);
  }

  function openModal(id) {
    var r = rows.filter(function (x) { return x.id === id; })[0]; if (!r) return;
    var s = status(r);
    var incoming = r.direction === 'in';
    var documentLabel = incoming ? 'Waybill / invoice' : 'Gate pass';
    var h = '<div class="record-modal-head"><div class="record-title"><span class="eyebrow">MOVEMENT RECORD</span>' +
      '<h2>' + esc(r.item || '(no description)') + '</h2><span class="pill ' + s.c + '">' + esc(s.t) + '</span></div>' +
      '<button id="xClose" class="modal-close">Close <span aria-hidden="true">×</span></button></div>';
    h += '<div class="record-timeline"><section class="record-stage"><div class="stage-heading">' +
      '<span class="stage-number">01</span><div><h3>' + (incoming ? 'Item received' : 'Item taken out') + '</h3><p>' + fmt(r.dateOut) + ' · ' +
      (incoming ? 'Inbound delivery' : (r.kind === 'sample' ? 'Sample' : 'Site material')) + '</p></div></div>' +
      '<div class="evidence-grid">' + evidenceCard('Item photo', r.itemImg, r, 'item', r.dateOut) +
      evidenceCard(documentLabel, r.documentImg, r, incoming ? 'waybill-invoice' : 'gate-pass', r.dateOut) + '</div>';
    if (incoming) {
      h += '<div class="record-facts">' +
        (r.receivedFrom ? recordFact('Received from', r.receivedFrom) : '') +
        recordFact('Security officer recording this', r.recordedBy) +
        (r.projectName ? recordFact('Project', r.projectName) : '') +
        recordFact('Recorder account', r.loggedBy) +
        (r.notes ? recordFact('Notes', r.notes) : '') + '</div></section></div>';
    } else {
      h += '<div class="record-facts">' + recordFact('Taken out by', r.takenBy) +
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
      h += '</section></div>';
    }

    var showRet = !r.voided && !incoming && r.kind === 'sample' && !r.returnedOn && can('ret');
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
    var replacementRecord = r.replacementEntryId
      ? rows.filter(function (entry) { return entry.id === r.replacementEntryId; })[0]
      : null;
    var originalRecord = r.replacesEntryId
      ? rows.filter(function (entry) { return entry.id === r.replacesEntryId; })[0]
      : null;
    if (r.voided) {
      h += '<section class="record-stage void-details"><div class="stage-heading"><span class="stage-number">!</span>' +
        '<div><h3>Voided and replaced</h3><p>' + esc((r.voidedByName || r.voidedBy) + ' (' + r.voidedBy + ')') +
        ' · ' + esc(fmtDateTime(r.voidedAt)) + '</p></div></div>' +
        '<div class="void-reason"><b>Reason</b><p>' + esc(r.voidReason) + '</p></div>' +
        (replacementRecord
          ? '<button class="related-entry-button" id="openReplacement">Open replacement: ' +
            esc(replacementRecord.item || 'movement') + ' · ' + esc(fmt(replacementRecord.dateOut)) + '</button>'
          : '<p class="correction-empty">Replacement record: ' + esc(r.replacementEntryId || 'unavailable') + '</p>') +
        '</section>';
    }
    if (r.replacesEntryId) {
      h += '<section class="record-stage void-details"><div><h3>Replacement movement</h3>' +
        '<p>This record replaces a voided movement.</p></div>' +
        (originalRecord
          ? '<button class="related-entry-button" id="openOriginal">Open original voided entry</button>'
          : '<p class="correction-empty">Original record: ' + esc(r.replacesEntryId) + '</p>') +
        '</section>';
    }
    var corrections = Array.isArray(r.corrections) ? r.corrections : [];
    if (corrections.length || can('correct')) {
      h += '<section class="record-stage correction-history"><div class="stage-heading">' +
        '<span class="stage-number">✎</span><div><h3>Correction notes</h3>' +
        '<p>Original movement details remain unchanged.</p></div></div>';
      if (corrections.length) {
        h += '<div class="correction-list">' + corrections.map(function (correction) {
          return '<article class="correction-entry"><div class="correction-meta">' +
            '<b>' + esc(correction.employeeName) + ' (' + esc(correction.employeeId) + ')</b>' +
            '<time>' + esc(fmtDateTime(correction.createdAt)) + '</time></div>' +
            '<p>' + esc(correction.note) + '</p></article>';
        }).join('') + '</div>';
      } else {
        h += '<p class="correction-empty">No correction notes have been added.</p>';
      }
      if (can('correct')) {
        h += '<div class="correction-form"><label for="correctionNote">Add a correction note' +
          '<textarea id="correctionNote" rows="3" maxlength="2000" placeholder="Describe the mistake and clarify the correct details."></textarea></label>' +
          '<div class="err" id="correctionErr"></div><button class="primary" id="saveCorrection">Add note</button></div>';
      }
      h += '</section>';
    }
    if (can('edit')) h += '<div class="record-actions"><button id="eBtn">Edit details</button><button id="dBtn" class="danger-button">Delete record</button></div><div id="eBox"></div>';
    if (!r.voided && can('void') && r.loggedBy === user.employeeId) {
      h += '<div class="record-actions"><button class="replace-entry-button" id="replaceEntry">Void and replace this entry</button></div>';
    }
    $('sheet').innerHTML = h; $('modal').classList.add('show');
    hydrate($('sheet'));
    $('xClose').onclick = closeModal;
    if (can('edit')) { $('eBtn').onclick = function () { editForm(r); }; $('dBtn').onclick = function () { delAsk(r); }; }
    if (showRet) { bindPhoto($('pRet'), 'ret', 1000); $('rSave').onclick = function () { saveReturn(r); }; }
    if ($('replaceEntry')) $('replaceEntry').onclick = function () { beginReplacement(r); };
    if ($('openReplacement')) $('openReplacement').onclick = function () { openModal(replacementRecord.id); };
    if ($('openOriginal')) $('openOriginal').onclick = function () { openModal(originalRecord.id); };
    if (can('correct')) {
      $('saveCorrection').onclick = function () {
        var note = $('correctionNote').value.trim();
        if (!note || note.length > 2000) {
          $('correctionErr').textContent = 'Enter a correction note of no more than 2000 characters.';
          return;
        }
        $('saveCorrection').disabled = true;
        API.addCorrection(r.id, note).then(function () {
          closeModal();
          showToast('Correction note added to the record.');
        }).catch(function (e) {
          $('correctionErr').textContent = (e && e.message) || 'Could not add the correction note.';
          $('saveCorrection').disabled = false;
        });
      };
    }
  }

  function editForm(r) {
    var b = $('eBox');
    var incoming = r.direction === 'in';
    b.innerHTML = '<div class="panel form" style="max-width:none;margin-top:8px"><b>Edit details</b>' +
      '<label>Item <input id="eItem" value="' + esc(r.item) + '"></label>' +
      '<label>Project name <span class="optional">(optional)</span><input id="eProject" maxlength="200" value="' + esc(r.projectName) + '"></label>' +
      (incoming
        ? '<label>Received from <span class="optional">(optional)</span><input id="eReceivedFrom" value="' + esc(r.receivedFrom) + '"></label>'
        : '<div class="two"><label>Taken out by <input id="eTaken" value="' + esc(r.takenBy) + '"></label><label>Gate pass signed / authorized by <input id="eAppr" value="' + esc(r.approvedBy) + '"></label></div>') +
      '<label>Security officer recording this <input id="eRecordedBy" value="' + esc(r.recordedBy) + '"></label>' +
      '<div class="two"><label>' + (incoming ? 'Date received' : 'Date out') + ' <input type="date" id="eDate" value="' + esc(r.dateOut) + '"></label>' +
      (r.kind === 'sample' ? '<label>Return by <input type="date" id="eExp" value="' + esc(r.expectedReturn || '') + '"></label>' : '') + '</div>' +
      '<label>Notes <textarea id="eNotes" rows="2">' + esc(r.notes) + '</textarea></label><div class="err" id="eErr"></div>' +
      '<div class="row"><button class="primary" id="eSave">Save changes</button><button id="eCancel">Cancel</button></div></div>';
    $('eCancel').onclick = function () { b.innerHTML = ''; };
    $('eSave').onclick = function () {
      var u = { item: $('eItem').value.trim(), dateOut: $('eDate').value, notes: $('eNotes').value.trim() };
      u.projectName = $('eProject').value.trim();
      if (incoming) u.receivedFrom = $('eReceivedFrom').value.trim();
      else {
        u.takenBy = $('eTaken').value.trim();
        u.approvedBy = $('eAppr').value.trim();
      }
      if ($('eRecordedBy').value.trim()) u.recordedBy = $('eRecordedBy').value.trim();
      if (r.kind === 'sample') u.expectedReturn = $('eExp').value;
      if (!u.item || !u.dateOut || (!incoming && (!u.takenBy || !u.approvedBy))) {
        $('eErr').textContent = incoming ? 'Item and received date are required.' : 'Item, both names and date out are required.';
        return;
      }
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

  function showToast(message) {
    var toast = $('toast');
    window.clearTimeout(toastTimer);
    toast.textContent = message;
    toast.classList.add('show');
    toastTimer = window.setTimeout(function () { toast.classList.remove('show'); }, 3500);
  }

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
      var hint = box.querySelector('.photo-hint');
      if (hint) hint.textContent = 'Preparing photo…';
      shrink(f, max).then(function (b) {
        photos[key] = b;
        var old = box.querySelector('img'); if (old) old.remove();
        var im = document.createElement('img'); im.src = URL.createObjectURL(b); box.insertBefore(im, box.firstChild);
        var sp = box.querySelector('.photo-hint') || box.querySelector('span:not(.photo-plus)');
        if (sp) sp.textContent = 'Tap to retake';
      }).catch(function (e) {
        if (hint) hint.textContent = 'Take or choose a photo';
        alert(e.message);
      });
    });
  }

  function resetPhoto(boxId, key) {
    var box = $(boxId);
    photos[key] = null;
    var image = box.querySelector('img');
    var input = box.querySelector('input');
    var hint = box.querySelector('.photo-hint');
    if (image) image.remove();
    if (input) input.value = '';
    if (hint) hint.textContent = 'Take or choose a photo';
  }

  function showExistingPhoto(boxId, photoId) {
    if (!photoId) return;
    var box = $(boxId);
    var image = document.createElement('img');
    image.src = API.photoUrl(photoId);
    image.alt = 'Existing photo; it will be reused unless replaced';
    box.insertBefore(image, box.firstChild);
    var hint = box.querySelector('.photo-hint');
    if (hint) hint.textContent = 'Existing photo · tap to replace';
  }

  function setMovementNavigationDisabled(disabled) {
    ['tDash', 'tNew', 'tIn', 'tUsers'].forEach(function (id) { $(id).disabled = disabled; });
  }

  function beginReplacement(record) {
    replacingEntry = record;
    photos.gate = photos.item = null;
    resetPhoto('pGate', 'gate');
    resetPhoto('pItem', 'item');
    show(record.direction === 'in' ? 'new-in' : 'new');
    $('replacementDirection').value = record.direction;
    $('replacementDirection').disabled = !!record.returnedOn;
    replacementDocumentId = record.documentImg;
    $('kind').value = record.kind;
    $('kind').disabled = !!record.returnedOn;
    toggleExp();
    $('item').value = record.item || '';
    $('projectName').value = record.projectName || '';
    $('receivedFrom').value = record.receivedFrom || '';
    $('takenBy').value = record.takenBy || '';
    $('approvedBy').value = record.approvedBy || '';
    $('recordedBy').value = record.recordedBy || (user && user.name) || '';
    $('dateOut').value = record.dateOut || today();
    $('expRet').value = record.expectedReturn || addDays(today(), LATE_DAYS);
    $('notes').value = record.notes || '';
    $('err').textContent = '';
    $('replacementErr').textContent = '';
    $('replacementReason').value = '';
    $('replacementBox').classList.remove('hide');
    $('movementHeading').textContent = 'Replace an incorrect entry';
    $('movementDescription').textContent = 'Correct the details below. The original will stay in the register as voided.';
    $('movementPrompt').textContent = 'Review and correct this movement';
    $('photoRequirement').textContent = 'Existing photos will be reused unless you choose replacements';
    $('saveHint').textContent = 'The original is voided only when this replacement saves successfully.';
    $('save').innerHTML = 'Void old entry and save replacement <span aria-hidden="true">→</span>';
    showExistingPhoto('pGate', replacementDocumentId);
    showExistingPhoto('pItem', record.itemImg);
    setMovementNavigationDisabled(true);
    closeModal();
  }

  function cancelReplacement() {
    if (!replacingEntry) return;
    replacingEntry = null;
    replacementDocumentId = null;
    photos.gate = photos.item = null;
    resetPhoto('pGate', 'gate');
    resetPhoto('pItem', 'item');
    ['item', 'projectName', 'receivedFrom', 'takenBy', 'approvedBy', 'notes'].forEach(function (id) { $(id).value = ''; });
    $('recordedBy').value = (user && user.name) || '';
    $('dateOut').value = today();
    $('expRet').value = addDays(today(), LATE_DAYS);
    $('replacementReason').value = '';
    $('replacementErr').textContent = '';
    $('replacementDirection').disabled = false;
    $('kind').disabled = false;
    $('replacementBox').classList.add('hide');
    $('saveHint').textContent = 'Photos are stored securely with the record.';
    setMovementNavigationDisabled(false);
    show('dash');
  }

  function saveNew() {
    if (savingMovement) return;
    var replacementSource = replacingEntry;
    var direction = $('direction').value;
    var incoming = direction === 'in';
    var replacementReason = replacementSource ? $('replacementReason').value.trim() : '';
    var v = {
      direction: direction, kind: incoming ? 'site' : $('kind').value,
      item: $('item').value.trim(), projectName: $('projectName').value.trim(),
      receivedFrom: incoming ? $('receivedFrom').value.trim() : '',
      takenBy: incoming ? '' : $('takenBy').value.trim(), approvedBy: incoming ? '' : $('approvedBy').value.trim(),
      dateOut: $('dateOut').value, recordedBy: $('recordedBy').value.trim(), notes: $('notes').value.trim(),
      expectedReturn: !incoming && $('kind').value === 'sample' ? $('expRet').value : ''
    };
    var err = $('err'); err.textContent = '';
    $('replacementErr').textContent = '';
    if (replacementSource && !replacementReason) {
      $('replacementErr').textContent = 'Enter a reason for replacing this movement.';
      return;
    }
    if (!v.item || !v.recordedBy || !v.dateOut || (!incoming && (!v.takenBy || !v.approvedBy))) {
      err.textContent = incoming
        ? 'Fill in the item, security officer recording it and date received.'
        : 'Fill in the item, who took it, the gate-pass signer/authorizer, security officer and date.';
      return;
    }
    if (!incoming && v.kind === 'sample' && !v.expectedReturn) { err.textContent = 'Set the expected return date for this sample.'; return; }
    if (!incoming && v.kind === 'sample' && v.expectedReturn < v.dateOut) { err.textContent = 'The expected return date cannot be before the date taken out.'; return; }
    if (replacementSource && replacementSource.returnedOn && replacementSource.returnedOn < v.dateOut) {
      $('replacementErr').textContent = 'The replacement date cannot be after this sample’s recorded return date.';
      return;
    }
    if (replacementSource && replacementSource.returnedOn && v.kind !== 'sample') {
      $('replacementErr').textContent = 'A returned sample must be replaced with another sample.';
      return;
    }
    if ((!photos.gate && !(replacementSource && replacementDocumentId)) ||
        (!photos.item && !(replacementSource && replacementSource.itemImg))) {
      err.textContent = incoming ? 'Add both photos: the waybill/invoice and the item.' : 'Add both photos: the gate pass and the item.';
      return;
    }
    savingMovement = true;
    var btn = $('save'); btn.disabled = true;
    btn.textContent = (photos.gate || photos.item) ? 'Uploading photos…' : 'Saving replacement…';
    var gateUpload = photos.gate ? API.uploadPhoto(photos.gate) : Promise.resolve(replacementDocumentId);
    var itemUpload = photos.item ? API.uploadPhoto(photos.item) : Promise.resolve(replacementSource.itemImg);
    Promise.all([gateUpload, itemUpload]).then(function (ids) {
      btn.textContent = replacementSource ? 'Saving replacement…' : 'Saving record…';
      v.documentImg = ids[0]; v.itemImg = ids[1]; v.createdAt = Date.now();
      if (replacementSource) {
        v.voidReason = replacementReason;
        if (replacementSource.returnedOn) {
          v.returnedOn = replacementSource.returnedOn;
          v.receivedBy = replacementSource.receivedBy;
          v.returnedImg = replacementSource.returnedImg;
        }
        return API.replace(replacementSource.id, v);
      }
      return API.add(v);
    }).then(function () {
      var wasReplacement = !!replacementSource;
      ['item', 'projectName', 'receivedFrom', 'takenBy', 'approvedBy', 'notes'].forEach(function (k) { $(k).value = ''; });
      photos.gate = photos.item = null;
      resetPhoto('pGate', 'gate');
      resetPhoto('pItem', 'item');
      if (wasReplacement) {
        replacingEntry = null;
        replacementDocumentId = null;
        $('replacementBox').classList.add('hide');
        $('replacementReason').value = '';
        $('replacementDirection').disabled = false;
        $('kind').disabled = false;
        $('saveHint').textContent = 'Photos are stored securely with the record.';
        setMovementNavigationDisabled(false);
      }
      show('dash');
      showToast(wasReplacement ? 'Entry replaced. The original remains in history.' : (incoming ? 'Item received successfully.' : 'Item logged out successfully.'));
    }).catch(function (e) {
      (replacementSource ? $('replacementErr') : err).textContent = (e && e.message) || 'Could not save the entry. Try again.';
    })
      .then(function () {
        savingMovement = false;
        btn.disabled = false;
        btn.innerHTML = replacingEntry
          ? 'Void old entry and save replacement <span aria-hidden="true">→</span>'
          : (incoming ? 'Save item in <span aria-hidden="true">→</span>' : 'Save item out <span aria-hidden="true">→</span>');
      });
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
    }).then(function () {
      closeModal();
      showToast('Sample return saved to the movement.');
    }).catch(function (e) { err.textContent = (e && e.message) || 'Could not save the return.'; btn.disabled = false; btn.textContent = 'Save return'; });
  }

  function show(v) {
    $('vDash').classList.toggle('hide', v !== 'dash');
    var isNew = v === 'new' || v === 'new-in';
    $('vNew').classList.toggle('hide', !isNew);
    $('vUsers').classList.toggle('hide', v !== 'users');
    $('tDash').classList.toggle('on', v === 'dash');
    $('tNew').classList.toggle('on', v === 'new');
    $('tIn').classList.toggle('on', v === 'new-in');
    $('tUsers').classList.toggle('on', v === 'users');
    if (isNew) {
      setDirection(v === 'new-in' ? 'in' : 'out');
      $('recordedBy').value = $('recordedBy').value || (user && user.name) || '';
      $('dateOut').value = $('dateOut').value || today();
      $('expRet').value = $('expRet').value || addDays(today(), LATE_DAYS);
      toggleExp();
    }
  }
  function setDirection(direction) {
    var changed = $('direction').value !== direction;
    var incoming = direction === 'in';
    $('direction').value = direction;
    if (changed) resetPhoto('pGate', 'gate');
    $('kindField').classList.toggle('hide', incoming);
    $('outPeople').classList.toggle('hide', incoming);
    $('inPeople').classList.toggle('hide', !incoming);
    $('movementHeading').textContent = incoming ? 'Log an item in' : 'Log an item out';
    $('movementDescription').textContent = incoming
      ? 'Record the delivery, its waybill or invoice, and the item received.'
      : 'Record the gate pass, item, and people responsible.';
    $('movementPrompt').textContent = incoming ? 'Tell us what is arriving at the gate' : 'Tell us what is leaving the gate';
    $('movementDateLabel').textContent = incoming ? 'Date received' : 'Date taken out';
    $('documentPhotoLabel').textContent = incoming ? 'Waybill / invoice photo' : 'Gate pass photo';
    $('pGate').querySelector('input').setAttribute('aria-label', incoming ? 'Choose waybill or invoice photo' : 'Choose gate pass photo');
    $('photoRequirement').textContent = incoming
      ? 'Waybill/invoice and item photos are required to save this record'
      : 'Both photos are required to save this record';
    $('movementTip').textContent = incoming
      ? 'Make sure the waybill or invoice and the delivered items are clearly visible.'
      : 'Make sure the item, approval, and gate pass details are clear before saving.';
    $('save').innerHTML = incoming ? 'Save item in <span aria-hidden="true">→</span>' : 'Save item out <span aria-hidden="true">→</span>';
    toggleExp();
  }
  function toggleExp() {
    $('lExp').classList.toggle('hide', $('direction').value === 'in' || $('kind').value !== 'sample');
  }

  function startApp() {
    $('vLogin').classList.add('hide'); $('app').classList.remove('hide');
    $('whoName').textContent = user.name || user.employeeId;
    $('userAvatar').textContent = (user.name || user.employeeId || 'D').charAt(0).toUpperCase();
    $('whoRole').textContent = (user.role || 'company') + ' account';
    $('tNew').classList.toggle('hide', !can('log'));
    $('tIn').classList.toggle('hide', !can('log'));
    $('tUsers').classList.toggle('hide', !can('users'));
    show('dash');
    if (unsub) unsub();
    unsub = API.subscribe(function (r) { rows = r; render(); }, function (e) {
      $('grid').innerHTML = '<div class="empty">' + esc((e && e.message) || 'Could not load the register. Check your connection and try again.') + '</div>';
    });
  }
  function showLogin(message, setupRequired, canRetry) {
    $('app').classList.add('hide'); $('vLogin').classList.remove('hide');
    $('loginForm').classList.toggle('hide', !!setupRequired);
    $('bootstrapBox').classList.toggle('hide', !setupRequired);
    $('loginRetry').classList.toggle('hide', !canRetry || !!setupRequired);
    $('loginRetry').disabled = false;
    $('loginRetry').innerHTML = 'Retry connection <span aria-hidden="true">↻</span>';
    $('loginNote').textContent = setupRequired
      ? 'No employee accounts exist yet. Set up the first administrator account.'
      : 'Sign in with your employee ID and password.';
    $('lErr').textContent = message || '';
  }

  function checkConnection() {
    if (checkingAuth) return;
    checkingAuth = true;
    $('lErr').textContent = '';
    $('loginRetry').disabled = true;
    $('loginRetry').textContent = 'Checking connection…';
    API.init().then(function (auth) {
      if (auth.setupRequired) showLogin('', true);
      else {
        user = API.getUser();
        if (user) startApp(); else showLogin();
      }
    }).catch(function (error) {
      showLogin(
        (error && error.message) || 'Could not verify your company account.',
        false,
        error && error.code === 'NETWORK_ERROR'
      );
    }).then(function () {
      checkingAuth = false;
      $('loginRetry').disabled = false;
      $('loginRetry').innerHTML = 'Retry connection <span aria-hidden="true">↻</span>';
    });
  }
  $('loginRetry').addEventListener('click', checkConnection);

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
      showToast('Employee account created.');
    }).catch(function (e) {
      $('usersErr').textContent = (e && e.message) || 'Could not create the account.';
    }).then(function () {
      $('createUser').disabled = false;
    });
  });

  $('resetPassword').addEventListener('click', function () {
    $('resetErr').textContent = '';
    var employeeId = $('resetEmployeeId').value.trim();
    var password = $('resetUserPassword').value;
    var resettingSelf = !!(user && employeeId.toUpperCase() === user.employeeId);
    if (!employeeId || password.length < 12 || password.length > 128) {
      $('resetErr').textContent = 'Enter an employee ID and a password between 12 and 128 characters.';
      return;
    }
    $('resetPassword').disabled = true;
    API.resetUserPassword(employeeId, password).then(function () {
      $('resetEmployeeId').value = '';
      $('resetUserPassword').value = '';
      if (resettingSelf) {
        showToast('Password reset. Signing you out; sign in with the new password.');
        window.setTimeout(function () { window.location.reload(); }, 1200);
        return;
      }
      showToast('Password reset. The employee must sign in again.');
    }).catch(function (e) {
      $('resetErr').textContent = (e && e.message) || 'Could not reset the password.';
    }).then(function () {
      $('resetPassword').disabled = false;
    });
  });

  $('bOut').onclick = function () {
    if (unsub) unsub();
    API.signOut().catch(function (e) { alert((e && e.message) || 'Could not sign out.'); });
  };
  $('tDash').onclick = function () { show('dash'); };
  $('tNew').onclick = function () { show('new'); };
  $('tIn').onclick = function () { show('new-in'); };
  $('tUsers').onclick = function () { show('users'); };
  $('kind').onchange = toggleExp;
  $('replacementDirection').addEventListener('change', function () {
    if (!replacingEntry) return;
    var direction = $('replacementDirection').value;
    setDirection(direction);
    if (direction === replacingEntry.direction) {
      replacementDocumentId = replacingEntry.documentImg;
      showExistingPhoto('pGate', replacementDocumentId);
    } else {
      replacementDocumentId = null;
    }
    $('movementHeading').textContent = 'Replace an incorrect entry';
    $('movementDescription').textContent = 'Correct the details below. The original will stay in the register as voided.';
    $('movementPrompt').textContent = 'Review and correct this movement';
    $('photoRequirement').textContent = replacementDocumentId
      ? 'Existing photos will be reused unless you choose replacements'
      : 'Choose the correct document photo; the item photo can be reused or replaced';
    $('saveHint').textContent = 'The original is voided only when this replacement saves successfully.';
    $('save').innerHTML = 'Void old entry and save replacement <span aria-hidden="true">→</span>';
  });
  $('save').onclick = saveNew;
  $('cancelReplacement').onclick = cancelReplacement;
  $('q').addEventListener('input', render);
  ['directionFilter', 'projectFilter', 'dateFrom', 'dateTo'].forEach(function (id) {
    $(id).addEventListener('change', render);
  });
  $('clearFilters').onclick = function () {
    $('q').value = '';
    $('directionFilter').value = 'all';
    $('projectFilter').value = '';
    $('dateFrom').value = '';
    $('dateTo').value = '';
    filter = 'all';
    document.querySelectorAll('.chip').forEach(function (button) {
      button.classList.toggle('on', button.getAttribute('data-f') === 'all');
    });
    render();
  };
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
  document.querySelectorAll('.theme-toggle').forEach(function (button) {
    button.addEventListener('click', function () {
      setTheme(document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark', true);
    });
  });
  initializeTheme();
  setDirection('out');
  checkConnection();
})();
