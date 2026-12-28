const PHOTO_PREFIX = 'photos/';
const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
const PASSWORD_ITERATIONS = 100000;
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const LOGIN_LOCK_MS = 15 * 60 * 1000;
const MAX_LOGIN_FAILURES = 5;
const IP_LOGIN_WINDOW_MS = 10 * 60 * 1000;
const MAX_IP_LOGIN_ATTEMPTS = 30;
const DUMMY_SALT = '8c36fe01b8c5cfa2ca3297e0a57c2c39';
const PHOTO_TYPES = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp'
};
const ENTRY_COLUMNS = {
  returnedOn: 'returned_on',
  receivedBy: 'received_by',
  returnedImg: 'returned_img'
};
const RETURN_FIELDS = ['returnedOn', 'receivedBy', 'returnedImg'];

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function json(data, status) {
  return new Response(JSON.stringify(data), {
    status: status || 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store'
    }
  });
}

function fail(status, message) {
  throw new HttpError(status, message);
}

function bytesToHex(bytes) {
  return Array.from(bytes).map((value) => value.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(value) {
  if (!/^(?:[0-9a-f]{2})+$/i.test(value)) fail(500, 'Stored authentication data is invalid.');
  return Uint8Array.from(value.match(/.{2}/g), (part) => parseInt(part, 16));
}

function randomHex(bytes) {
  const value = new Uint8Array(bytes);
  crypto.getRandomValues(value);
  return bytesToHex(value);
}

function constantTimeEqual(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string' || left.length !== right.length) return false;
  let mismatch = 0;
  for (let i = 0; i < left.length; i++) mismatch |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return mismatch === 0;
}

async function passwordHash(password, salt) {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits({
    name: 'PBKDF2',
    salt: hexToBytes(salt),
    iterations: PASSWORD_ITERATIONS,
    hash: 'SHA-256'
  }, key, 256);
  return bytesToHex(new Uint8Array(bits));
}

async function sha256Hex(value) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return bytesToHex(new Uint8Array(digest));
}

function normalizeEmployeeId(value) {
  const id = typeof value === 'string' ? value.trim().toUpperCase() : '';
  if (!/^[A-Z0-9][A-Z0-9._-]{0,31}$/.test(id)) fail(400, 'Employee ID must be 1–32 letters, numbers, periods, hyphens, or underscores.');
  return id;
}

function passwordValue(value, label) {
  if (typeof value !== 'string' || value.length < 12 || value.length > 128) {
    fail(400, label + ' must be between 12 and 128 characters.');
  }
  return value;
}

function sessionCookie(request, token, maxAge) {
  const secure = new URL(request.url).protocol === 'https:' ? '; Secure' : '';
  return 'dalal_session=' + token + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + maxAge + secure;
}

function sessionToken(request) {
  const cookie = request.headers.get('Cookie') || '';
  const match = cookie.match(/(?:^|;\s*)dalal_session=([0-9a-f]{64})(?:;|$)/i);
  return match ? match[1] : '';
}

async function sessionIdentity(request, env, optional) {
  const token = sessionToken(request);
  if (!token) {
    if (optional) return null;
    fail(401, 'Sign in with your employee ID and password.');
  }
  const tokenHash = await sha256Hex(token);
  const user = await env.DB.prepare(
    'SELECT u.id, u.employee_id AS employeeId, u.display_name AS name, u.role ' +
    'FROM user_sessions s JOIN app_users u ON u.id = s.user_id ' +
    'WHERE s.token_hash = ? AND s.expires_at > ? AND u.active = 1'
  ).bind(tokenHash, Date.now()).first();
  if (!user) {
    if (optional) return null;
    fail(401, 'Your session has expired. Sign in again.');
  }
  return user;
}

async function newSession(request, env, user) {
  const token = randomHex(32);
  const now = Date.now();
  const expiresAt = now + SESSION_TTL_MS;
  await env.DB.prepare('DELETE FROM user_sessions WHERE expires_at <= ?').bind(now).run();
  await env.DB.prepare(
    'INSERT INTO user_sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)'
  ).bind(await sha256Hex(token), user.id, now, expiresAt).run();
  const response = json({ user: { employeeId: user.employeeId, name: user.name, role: user.role } });
  response.headers.append('Set-Cookie', sessionCookie(request, token, SESSION_TTL_MS / 1000));
  return response;
}

async function authStatus(request, env) {
  const result = await env.DB.prepare('SELECT COUNT(*) AS count FROM app_users').first();
  if (result.count === 0) return json({ setupRequired: true, user: null });
  return json({ setupRequired: false, user: await sessionIdentity(request, env, true) });
}

async function enforceLoginRateLimit(request, env) {
  const clientIp = request.headers.get('CF-Connecting-IP') || 'local';
  const now = Date.now();
  await env.DB.prepare(
    'DELETE FROM login_rate_limits WHERE window_started_at < ? AND (locked_until IS NULL OR locked_until <= ?)'
  ).bind(now - 24 * 60 * 60 * 1000, now).run();
  const limit = await env.DB.prepare(
    'SELECT attempts, window_started_at AS windowStartedAt, locked_until AS lockedUntil ' +
    'FROM login_rate_limits WHERE client_ip = ?'
  ).bind(clientIp).first();
  if (limit && limit.lockedUntil && limit.lockedUntil > now) {
    fail(429, 'Too many sign-in attempts. Try again in a few minutes.');
  }
  if (!limit || limit.windowStartedAt <= now - IP_LOGIN_WINDOW_MS) {
    await env.DB.prepare(
      'INSERT INTO login_rate_limits (client_ip, attempts, window_started_at, locked_until) VALUES (?, 1, ?, NULL) ' +
      'ON CONFLICT(client_ip) DO UPDATE SET attempts = 1, window_started_at = excluded.window_started_at, locked_until = NULL'
    ).bind(clientIp, now).run();
    return clientIp;
  }
  const nextAttempts = limit.attempts + 1;
  const lockedUntil = nextAttempts >= MAX_IP_LOGIN_ATTEMPTS ? now + IP_LOGIN_WINDOW_MS : null;
  await env.DB.prepare(
    'UPDATE login_rate_limits SET attempts = ?, locked_until = ? WHERE client_ip = ?'
  ).bind(nextAttempts, lockedUntil, clientIp).run();
  if (lockedUntil) fail(429, 'Too many sign-in attempts. Try again in a few minutes.');
  return clientIp;
}

async function login(request, env) {
  assertSameOrigin(request, env);
  const clientIp = await enforceLoginRateLimit(request, env);
  const data = await readJson(request);
  const employeeId = normalizeEmployeeId(data.employeeId);
  if (typeof data.password !== 'string' || !data.password || data.password.length > 128) {
    fail(401, 'Employee ID or password is incorrect, or the account is inactive or temporarily locked.');
  }
  const user = await env.DB.prepare(
    'SELECT id, employee_id AS employeeId, display_name AS name, password_salt AS passwordSalt, ' +
    'password_hash AS passwordHash, role, active, failed_attempts AS failedAttempts, locked_until AS lockedUntil ' +
    'FROM app_users WHERE employee_id = ?'
  ).bind(employeeId).first();
  const candidate = await passwordHash(data.password, user ? user.passwordSalt : DUMMY_SALT);
  const now = Date.now();
  const isLocked = !!(user && user.lockedUntil && user.lockedUntil > now);
  if (!user || !user.active || isLocked || !constantTimeEqual(candidate, user.passwordHash)) {
    if (user && user.active && !isLocked) {
      const previousFailures = user.lockedUntil && user.lockedUntil <= now ? 0 : user.failedAttempts;
      const nextFailures = previousFailures + 1;
      const lockUntil = nextFailures >= MAX_LOGIN_FAILURES ? now + LOGIN_LOCK_MS : null;
      await env.DB.prepare(
        'UPDATE app_users SET failed_attempts = ?, locked_until = ?, updated_at = ? WHERE id = ?'
      ).bind(nextFailures, lockUntil, now, user.id).run();
    }
    fail(401, 'Employee ID or password is incorrect, or the account is inactive or temporarily locked.');
  }
  await env.DB.prepare(
    'UPDATE app_users SET failed_attempts = 0, locked_until = NULL, updated_at = ? WHERE id = ?'
  ).bind(now, user.id).run();
  await env.DB.prepare(
    'UPDATE login_rate_limits SET attempts = 0, window_started_at = ?, locked_until = NULL WHERE client_ip = ?'
  ).bind(Date.now(), clientIp).run();
  return newSession(request, env, user);
}

async function bootstrapAdmin(request, env) {
  assertSameOrigin(request, env);
  if (!env.BOOTSTRAP_TOKEN) fail(503, 'Initial administrator setup is not configured.');
  const data = await readJson(request);
  if (!constantTimeEqual(String(data.bootstrapToken || ''), env.BOOTSTRAP_TOKEN)) {
    fail(403, 'The one-time setup key is invalid.');
  }
  const employeeId = normalizeEmployeeId(data.employeeId);
  const name = requiredText(data.name, 'Full name', 200);
  const password = passwordValue(data.password, 'Password');
  const now = Date.now();
  const id = crypto.randomUUID();
  const salt = randomHex(16);
  const hash = await passwordHash(password, salt);
  const result = await env.DB.prepare(
    'INSERT INTO app_users (id, employee_id, display_name, password_salt, password_hash, role, active, created_at, updated_at) ' +
    'SELECT ?, ?, ?, ?, ?, ?, 1, ?, ? WHERE NOT EXISTS (SELECT 1 FROM app_users)'
  ).bind(id, employeeId, name, salt, hash, 'admin', now, now).run();
  if (!result.meta || result.meta.changes !== 1) fail(409, 'Initial administrator setup has already been completed.');
  return newSession(request, env, { id: id, employeeId: employeeId, name: name, role: 'admin' });
}

async function logout(request, env) {
  assertSameOrigin(request, env);
  const token = sessionToken(request);
  if (token) {
    await env.DB.prepare('DELETE FROM user_sessions WHERE token_hash = ?').bind(await sha256Hex(token)).run();
  }
  const response = new Response(null, { status: 204 });
  response.headers.append('Set-Cookie', sessionCookie(request, '', 0));
  return response;
}

async function createUser(request, env) {
  assertSameOrigin(request, env);
  const data = await readJson(request);
  const employeeId = normalizeEmployeeId(data.employeeId);
  const name = requiredText(data.name, 'Full name', 200);
  const password = passwordValue(data.password, 'Initial password');
  if (!['security', 'manager', 'admin'].includes(data.role)) fail(400, 'Choose a valid role.');
  const existing = await env.DB.prepare('SELECT id FROM app_users WHERE employee_id = ?').bind(employeeId).first();
  if (existing) fail(409, 'That employee ID already has an account.');
  const salt = randomHex(16);
  const hash = await passwordHash(password, salt);
  const now = Date.now();
  await env.DB.prepare(
    'INSERT INTO app_users (id, employee_id, display_name, password_salt, password_hash, role, active, created_at, updated_at) ' +
    'VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)'
  ).bind(crypto.randomUUID(), employeeId, name, salt, hash, data.role, now, now).run();
  return json({ employeeId: employeeId }, 201);
}

async function resetUserPassword(request, env, rawEmployeeId) {
  assertSameOrigin(request, env);
  const employeeId = normalizeEmployeeId(rawEmployeeId);
  const data = await readJson(request);
  if (Object.keys(data).length !== 1 || !Object.prototype.hasOwnProperty.call(data, 'password')) {
    fail(400, 'Only the employee password can be reset here.');
  }
  const password = passwordValue(data.password, 'New password');
  const user = await env.DB.prepare('SELECT id FROM app_users WHERE employee_id = ?').bind(employeeId).first();
  if (!user) fail(404, 'Employee account not found.');

  const salt = randomHex(16);
  const hash = await passwordHash(password, salt);
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare(
      'UPDATE app_users SET password_salt = ?, password_hash = ?, failed_attempts = 0, locked_until = NULL, updated_at = ? WHERE id = ?'
    ).bind(salt, hash, now, user.id),
    env.DB.prepare('DELETE FROM user_sessions WHERE user_id = ?').bind(user.id)
  ]);
  return new Response(null, { status: 204 });
}

function assertSameOrigin(request, env) {
  const origin = request.headers.get('Origin');
  const requestOrigin = new URL(request.url).origin;
  if (!origin || (origin !== requestOrigin && origin !== env.APP_ORIGIN)) {
    fail(403, 'Cross-origin changes are not allowed.');
  }
}

function isDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function requiredText(value, label, maxLength) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > maxLength) {
    fail(400, label + ' is required and must be no more than ' + maxLength + ' characters.');
  }
  return value.trim();
}

function optionalText(value, label, maxLength) {
  if (value == null) return '';
  if (typeof value !== 'string' || value.length > maxLength) fail(400, label + ' must be no more than ' + maxLength + ' characters.');
  return value.trim();
}

function validPhotoId(value) {
  return typeof value === 'string' && /^[0-9a-f-]{36}\.(jpg|png|webp)$/.test(value);
}

function requirePhotoId(value, label) {
  if (!validPhotoId(value)) fail(400, label + ' photo is required.');
  return value;
}

function recordFromRow(row) {
  return {
    id: row.id,
    direction: row.direction || 'out',
    kind: row.kind,
    item: row.item,
    takenBy: row.takenBy,
    approvedBy: row.approvedBy,
    recordedBy: row.recordedBy || '',
    projectName: row.projectName || '',
    receivedFrom: row.receivedFrom || '',
    dateOut: row.dateOut,
    expectedReturn: row.expectedReturn || '',
    documentImg: row.documentImg,
    itemImg: row.itemImg,
    notes: row.notes || '',
    loggedBy: row.loggedBy,
    createdAt: row.createdAt,
    returnedOn: row.returnedOn || '',
    receivedBy: row.receivedBy || '',
    returnedImg: row.returnedImg || '',
    voided: !!row.voidedEntryId,
    voidedBy: row.voidedByEmployeeId || '',
    voidedByName: row.voidedByName || '',
    voidedAt: row.voidedAt || null,
    voidReason: row.voidReason || '',
    replacementEntryId: row.replacementEntryId || '',
    replacesEntryId: row.replacesEntryId || ''
  };
}

async function readJson(request) {
  let body;
  try {
    body = await request.json();
  } catch (error) {
    fail(400, 'Request body must be valid JSON.');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) fail(400, 'Request body must be a JSON object.');
  return body;
}

async function listEntries(env) {
  const result = await env.DB.prepare(
    'SELECT e.id, e.direction, e.kind, e.item, e.taken_by AS takenBy, e.approved_by AS approvedBy, e.project_name AS projectName, e.received_from AS receivedFrom, e.date_out AS dateOut, ' +
    'e.expected_return AS expectedReturn, e.gate_img AS documentImg, e.item_img AS itemImg, e.notes, e.logged_by AS loggedBy, e.recorded_by AS recordedBy, ' +
    'e.created_at AS createdAt, e.returned_on AS returnedOn, e.received_by AS receivedBy, e.returned_img AS returnedImg, ' +
    'v.entry_id AS voidedEntryId, v.replacement_entry_id AS replacementEntryId, v.voided_by_employee_id AS voidedByEmployeeId, ' +
    'v.voided_by_name AS voidedByName, v.reason AS voidReason, v.voided_at AS voidedAt, ' +
    'p.entry_id AS replacesEntryId ' +
    'FROM gate_entries e LEFT JOIN entry_voids v ON v.entry_id = e.id ' +
    'LEFT JOIN entry_voids p ON p.replacement_entry_id = e.id ' +
    'ORDER BY e.date_out DESC, e.created_at DESC'
  ).all();
  const correctionResult = await env.DB.prepare(
    'SELECT entry_id AS entryId, employee_id AS employeeId, employee_name AS employeeName, note, created_at AS createdAt ' +
    'FROM entry_corrections ORDER BY entry_id, created_at ASC'
  ).all();
  const correctionsByEntry = new Map();
  for (const correction of correctionResult.results || []) {
    if (!correctionsByEntry.has(correction.entryId)) correctionsByEntry.set(correction.entryId, []);
    correctionsByEntry.get(correction.entryId).push(correction);
  }
  return (result.results || []).map((row) => {
    const record = recordFromRow(row);
    record.corrections = correctionsByEntry.get(row.id) || [];
    return record;
  });
}

async function addCorrection(request, env, user, entryId) {
  assertSameOrigin(request, env);
  const data = await readJson(request);
  if (Object.keys(data).length !== 1 || !Object.prototype.hasOwnProperty.call(data, 'note')) {
    fail(400, 'Provide only the correction note.');
  }
  const note = requiredText(data.note, 'Correction note', 2000);
  const entry = await env.DB.prepare('SELECT id FROM gate_entries WHERE id = ?').bind(entryId).first();
  if (!entry) fail(404, 'Entry not found.');
  const id = crypto.randomUUID();
  await env.DB.prepare(
    'INSERT INTO entry_corrections (id, entry_id, employee_id, employee_name, note, created_at) VALUES (?, ?, ?, ?, ?, ?)'
  ).bind(id, entryId, user.employeeId, user.name, note, Date.now()).run();
  return json({ id: id }, 201);
}

async function createEntry(request, env, user) {
  assertSameOrigin(request, env);
  const data = await readJson(request);
  const movement = await normalizeMovement(data, env);
  const id = crypto.randomUUID();
  await movementInsertStatement(env, id, user, movement, Date.now(), null).run();
  return json({ id: id }, 201);
}

async function normalizeMovement(data, env) {
  const direction = data.direction;
  if (direction !== 'in' && direction !== 'out') fail(400, 'Choose whether the item is coming in or going out.');
  if (direction === 'out' && data.kind !== 'sample' && data.kind !== 'site') fail(400, 'Choose a valid movement type.');
  const item = requiredText(data.item, 'Item description', 500);
  const recordedBy = requiredText(data.recordedBy, 'Security officer recording this', 200);
  const projectName = optionalText(data.projectName, 'Project name', 200);
  const kind = direction === 'in' ? 'site' : data.kind;
  const takenBy = direction === 'in' ? '' : requiredText(data.takenBy, 'Taken out by', 200);
  const approvedBy = direction === 'in' ? '' : requiredText(data.approvedBy, 'Approved by', 200);
  const receivedFrom = direction === 'in' ? optionalText(data.receivedFrom, 'Received from', 200) : '';
  if (!isDate(data.dateOut)) fail(400, direction === 'in' ? 'Enter a valid date received.' : 'Enter a valid date taken out.');
  const expectedReturn = direction === 'out' && kind === 'sample' ? data.expectedReturn : '';
  if (direction === 'out' && kind === 'sample') {
    if (!isDate(expectedReturn)) fail(400, 'Enter a valid expected return date.');
    if (expectedReturn < data.dateOut) fail(400, 'The expected return date cannot be before the date taken out.');
  }
  const documentImg = requirePhotoId(data.documentImg, direction === 'in' ? 'Waybill/invoice' : 'Gate pass');
  const itemImg = requirePhotoId(data.itemImg, 'Item');
  const uploadedPhotos = await Promise.all([
    env.PHOTOS.head(PHOTO_PREFIX + documentImg),
    env.PHOTOS.head(PHOTO_PREFIX + itemImg)
  ]);
  if (!uploadedPhotos[0] || !uploadedPhotos[1]) fail(400, 'Upload both required photos before saving the entry.');
  const notes = optionalText(data.notes, 'Notes', 4000);
  return {
    direction: direction,
    kind: kind,
    item: item,
    takenBy: takenBy,
    approvedBy: approvedBy,
    recordedBy: recordedBy,
    projectName: projectName,
    receivedFrom: receivedFrom,
    dateOut: data.dateOut,
    expectedReturn: expectedReturn || null,
    documentImg: documentImg,
    itemImg: itemImg,
    notes: notes
  };
}

function movementInsertStatement(env, id, user, movement, createdAt, returned) {
  const returnedData = returned || {};
  return env.DB.prepare(
    'INSERT INTO gate_entries (id, direction, kind, item, taken_by, approved_by, recorded_by, project_name, received_from, date_out, expected_return, gate_img, item_img, notes, logged_by, created_at, returned_on, received_by, returned_img) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).bind(
    id, movement.direction, movement.kind, movement.item, movement.takenBy, movement.approvedBy,
    movement.recordedBy, movement.projectName, movement.receivedFrom, movement.dateOut,
    movement.expectedReturn, movement.documentImg, movement.itemImg, movement.notes,
    user.employeeId, createdAt, returnedData.returnedOn || null,
    returnedData.receivedBy || null, returnedData.returnedImg || null
  );
}

async function replaceEntry(request, env, user, entryId) {
  assertSameOrigin(request, env);
  const data = await readJson(request);
  const reason = requiredText(data.voidReason, 'Reason for replacement', 1000);
  const source = await env.DB.prepare(
    'SELECT e.logged_by AS loggedBy, e.returned_on AS returnedOn, e.received_by AS receivedBy, e.returned_img AS returnedImg, ' +
    'v.entry_id AS voidedEntryId FROM gate_entries e LEFT JOIN entry_voids v ON v.entry_id = e.id WHERE e.id = ?'
  ).bind(entryId).first();
  if (!source) fail(404, 'Entry not found.');
  if (source.loggedBy !== user.employeeId) fail(403, 'Only the security officer who logged this entry can replace it.');
  if (source.voidedEntryId) fail(409, 'This entry has already been replaced.');

  const movement = await normalizeMovement(data, env);
  let returned = null;
  if (source.returnedOn) {
    if (movement.direction !== 'out' || movement.kind !== 'sample') {
      fail(400, 'A returned sample must be replaced with another outbound sample entry.');
    }
    if (!isDate(source.returnedOn) || source.returnedOn < movement.dateOut) {
      fail(400, 'The return date cannot be before the replacement movement date.');
    }
    const receivedBy = requiredText(source.receivedBy, 'Received by', 200);
    const returnedImg = requirePhotoId(source.returnedImg, 'Returned item');
    if (!await env.PHOTOS.head(PHOTO_PREFIX + returnedImg)) fail(400, 'The existing return photo is unavailable.');
    returned = { returnedOn: source.returnedOn, receivedBy: receivedBy, returnedImg: returnedImg };
  }

  const replacementId = crypto.randomUUID();
  const createdAt = Date.now();
  const insertReplacement = env.DB.prepare(
    'INSERT INTO gate_entries (id, direction, kind, item, taken_by, approved_by, recorded_by, project_name, received_from, date_out, expected_return, gate_img, item_img, notes, logged_by, created_at, returned_on, received_by, returned_img) ' +
    'SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? ' +
    'WHERE EXISTS (SELECT 1 FROM gate_entries WHERE id = ? AND logged_by = ?) ' +
    'AND NOT EXISTS (SELECT 1 FROM entry_voids WHERE entry_id = ?)'
  ).bind(
    replacementId, movement.direction, movement.kind, movement.item, movement.takenBy, movement.approvedBy,
    movement.recordedBy, movement.projectName, movement.receivedFrom, movement.dateOut,
    movement.expectedReturn, movement.documentImg, movement.itemImg, movement.notes,
    user.employeeId, createdAt, returned ? returned.returnedOn : null,
    returned ? returned.receivedBy : null, returned ? returned.returnedImg : null,
    entryId, user.employeeId, entryId
  );
  const voidSource = env.DB.prepare(
    'INSERT INTO entry_voids (entry_id, replacement_entry_id, voided_by_employee_id, voided_by_name, reason, voided_at) ' +
    'SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM gate_entries WHERE id = ?) ' +
    'AND EXISTS (SELECT 1 FROM gate_entries WHERE id = ? AND logged_by = ?) ' +
    'AND NOT EXISTS (SELECT 1 FROM entry_voids WHERE entry_id = ?)'
  ).bind(
    entryId, replacementId, user.employeeId, user.name, reason, createdAt,
    replacementId, entryId, user.employeeId, entryId
  );
  const results = await env.DB.batch([insertReplacement, voidSource]);
  if (!results[0] || !results[0].meta || results[0].meta.changes !== 1) {
    fail(409, 'This entry has already been replaced or is no longer available.');
  }
  if (!results[1] || !results[1].meta || results[1].meta.changes !== 1) {
    fail(500, 'The replacement was created but could not be linked to the original entry.');
  }
  return json({ id: replacementId }, 201);
}

async function updateEntry(request, env, user, id) {
  assertSameOrigin(request, env);
  if (user.role !== 'security') fail(403, 'Only security can record sample returns.');
  const data = await readJson(request);
  const keys = Object.keys(data);
  if (!keys.length) fail(400, 'Provide at least one field to update.');
  const allowed = new Set(RETURN_FIELDS);
  for (const key of keys) {
    if (!allowed.has(key)) fail(403, 'Your role cannot update this field.');
    if (!ENTRY_COLUMNS[key]) fail(400, 'Unknown field: ' + key + '.');
  }

  if (!RETURN_FIELDS.every((key) => Object.prototype.hasOwnProperty.call(data, key))) {
    fail(400, 'A return update needs the return date, receiver, and item photo.');
  }
  if (!isDate(data.returnedOn)) fail(400, 'Enter a valid return date.');
  const normalized = {
    returnedOn: data.returnedOn,
    receivedBy: requiredText(data.receivedBy, 'Received by', 200),
    returnedImg: requirePhotoId(data.returnedImg, 'Returned item')
  };
  if (!await env.PHOTOS.head(PHOTO_PREFIX + normalized.returnedImg)) fail(400, 'Upload the returned item photo before saving the return.');

  const current = await env.DB.prepare('SELECT kind, date_out AS dateOut, expected_return AS expectedReturn FROM gate_entries WHERE id = ?').bind(id).first();
  if (!current) fail(404, 'Entry not found.');
  if (current.kind !== 'sample') fail(400, 'Site materials are not expected to return.');
  if (!isDate(current.expectedReturn)) fail(400, 'Samples must have a valid expected return date.');
  if (current.expectedReturn < current.dateOut) fail(400, 'The expected return date cannot be before the date taken out.');
  if (normalized.returnedOn < current.dateOut) {
    fail(400, 'The return date cannot be before the date taken out.');
  }

  const assignments = keys.map((key) => ENTRY_COLUMNS[key] + ' = ?');
  const values = keys.map((key) => normalized[key]);
  values.push(id);
  const sql = 'UPDATE gate_entries SET ' + assignments.join(', ') +
    ' WHERE id = ? AND returned_on IS NULL AND NOT EXISTS (SELECT 1 FROM entry_voids WHERE entry_id = ?)';
  values.push(id);
  const result = await env.DB.prepare(sql).bind(...values).run();
  if (!result.meta || result.meta.changes === 0) fail(409, 'This entry has been voided or already marked as returned.');
  return new Response(null, { status: 204 });
}

async function uploadPhoto(request, env) {
  assertSameOrigin(request, env);
  let form;
  try {
    form = await request.formData();
  } catch (error) {
    fail(400, 'Upload a valid image file.');
  }
  const file = form.get('photo');
  if (!file || typeof file.stream !== 'function') fail(400, 'Choose a photo to upload.');
  if (!PHOTO_TYPES[file.type]) fail(415, 'Use a JPEG, PNG, or WebP photo.');
  if (file.size < 1 || file.size > MAX_PHOTO_BYTES) fail(413, 'Photo must be smaller than 8 MB.');
  const id = crypto.randomUUID() + '.' + PHOTO_TYPES[file.type];
  await env.PHOTOS.put(PHOTO_PREFIX + id, file.stream(), {
    httpMetadata: { contentType: file.type, cacheControl: 'private, max-age=3600' }
  });
  return json({ id: id }, 201);
}

async function photoResponse(env, id) {
  if (!validPhotoId(id)) fail(404, 'Photo not found.');
  const object = await env.PHOTOS.get(PHOTO_PREFIX + id);
  if (!object) fail(404, 'Photo not found.');
  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set('Cache-Control', 'private, max-age=3600');
  headers.set('ETag', object.httpEtag);
  headers.set('X-Content-Type-Options', 'nosniff');
  return new Response(object.body, { headers: headers });
}

async function handleApi(request, env) {
  const url = new URL(request.url);
  const parts = url.pathname.split('/').filter(Boolean);
  if (parts[0] !== 'api') fail(404, 'Not found.');

  if (parts.length === 3 && parts[1] === 'auth' && parts[2] === 'status' && request.method === 'GET') {
    return authStatus(request, env);
  }
  if (parts.length === 3 && parts[1] === 'auth' && parts[2] === 'login' && request.method === 'POST') {
    return login(request, env);
  }
  if (parts.length === 3 && parts[1] === 'auth' && parts[2] === 'bootstrap' && request.method === 'POST') {
    return bootstrapAdmin(request, env);
  }
  if (parts.length === 3 && parts[1] === 'auth' && parts[2] === 'logout' && request.method === 'POST') {
    return logout(request, env);
  }

  const user = await sessionIdentity(request, env, false);

  if (parts.length === 2 && parts[1] === 'me' && request.method === 'GET') {
    return json({ user: user });
  }
  if (parts.length === 2 && parts[1] === 'users' && request.method === 'GET') {
    fail(403, 'Your role cannot view employee accounts.');
  }
  if (parts.length === 2 && parts[1] === 'users' && request.method === 'POST') {
    if (user.role !== 'admin') fail(403, 'Only an administrator can create employee accounts.');
    return createUser(request, env);
  }
  if (parts.length === 3 && parts[1] === 'users' && request.method === 'PATCH') {
    if (user.role !== 'admin') fail(403, 'Only an administrator can reset employee passwords.');
    return resetUserPassword(request, env, decodeURIComponent(parts[2]));
  }
  if (parts.length === 2 && parts[1] === 'entries' && request.method === 'GET') {
    const entries = await listEntries(env);
    return json({ entries: entries });
  }
  if (parts.length === 2 && parts[1] === 'entries' && request.method === 'POST') {
    if (user.role !== 'security') fail(403, 'Only security can record item movements.');
    return createEntry(request, env, user);
  }
  if (parts.length === 4 && parts[1] === 'entries' && parts[3] === 'replace' && request.method === 'POST') {
    if (user.role !== 'security') fail(403, 'Only security can replace movement entries.');
    return replaceEntry(request, env, user, decodeURIComponent(parts[2]));
  }
  if (parts.length === 4 && parts[1] === 'entries' && parts[3] === 'corrections' && request.method === 'POST') {
    if (user.role !== 'security') fail(403, 'Only security can add correction notes.');
    return addCorrection(request, env, user, decodeURIComponent(parts[2]));
  }
  if (parts.length === 3 && parts[1] === 'entries') {
    const id = decodeURIComponent(parts[2]);
    if (request.method === 'PATCH') return updateEntry(request, env, user, id);
    if (request.method === 'DELETE') {
      assertSameOrigin(request, env);
      fail(403, 'Your role cannot delete entries.');
    }
  }
  if (parts.length === 2 && parts[1] === 'photos' && request.method === 'POST') {
    if (user.role !== 'security') fail(403, 'Only security can upload movement photos.');
    return uploadPhoto(request, env);
  }
  if (parts.length === 3 && parts[1] === 'photos' && request.method === 'GET') {
    return photoResponse(env, decodeURIComponent(parts[2]));
  }
  fail(404, 'Not found.');
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith('/api/')) return env.ASSETS.fetch(request);
    try {
      return await handleApi(request, env);
    } catch (error) {
      if (error instanceof HttpError) return json({ error: error.message }, error.status);
      console.error('Unhandled API error.', error);
      return json({ error: 'The server could not complete this request.' }, 500);
    }
  }
};
