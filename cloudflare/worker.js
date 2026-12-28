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
  item: 'item',
  takenBy: 'taken_by',
  approvedBy: 'approved_by',
  recordedBy: 'recorded_by',
  projectName: 'project_name',
  receivedFrom: 'received_from',
  dateOut: 'date_out',
  expectedReturn: 'expected_return',
  notes: 'notes',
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

async function listUsers(env) {
  const result = await env.DB.prepare(
    'SELECT employee_id AS employeeId, display_name AS name, role, active, created_at AS createdAt ' +
    'FROM app_users ORDER BY employee_id'
  ).all();
  return json({ users: result.results || [] });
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

async function updateUser(request, env, user, rawEmployeeId) {
  assertSameOrigin(request, env);
  const employeeId = normalizeEmployeeId(rawEmployeeId);
  const data = await readJson(request);
  const keys = Object.keys(data);
  if (!keys.length || keys.some((key) => !['role', 'active', 'password'].includes(key))) {
    fail(400, 'Provide a role, active status, or password to update.');
  }
  if (Object.prototype.hasOwnProperty.call(data, 'role') && !['security', 'manager', 'admin'].includes(data.role)) {
    fail(400, 'Choose a valid role.');
  }
  if (Object.prototype.hasOwnProperty.call(data, 'active') && typeof data.active !== 'boolean') {
    fail(400, 'Active status must be true or false.');
  }
  const target = await env.DB.prepare(
    'SELECT id, role, active FROM app_users WHERE employee_id = ?'
  ).bind(employeeId).first();
  if (!target) fail(404, 'Employee account not found.');
  const nextRole = data.role || target.role;
  const nextActive = Object.prototype.hasOwnProperty.call(data, 'active') ? data.active : !!target.active;
  if ((!nextActive || nextRole !== 'admin') && target.role === 'admin' && target.active) {
    const otherAdmins = await env.DB.prepare(
      'SELECT COUNT(*) AS count FROM app_users WHERE role = ? AND active = 1 AND id != ?'
    ).bind('admin', target.id).first();
    if (otherAdmins.count === 0) fail(409, 'Keep at least one active administrator account.');
  }
  if (!nextActive && target.id === user.id) fail(400, 'You cannot deactivate your own account.');
  let salt = null, hash = null;
  if (Object.prototype.hasOwnProperty.call(data, 'password')) {
    const password = passwordValue(data.password, 'New password');
    salt = randomHex(16);
    hash = await passwordHash(password, salt);
  }
  const now = Date.now();
  await env.DB.prepare(
    'UPDATE app_users SET role = ?, active = ?, password_salt = COALESCE(?, password_salt), ' +
    'password_hash = COALESCE(?, password_hash), failed_attempts = 0, locked_until = NULL, updated_at = ? WHERE id = ?'
  ).bind(nextRole, nextActive ? 1 : 0, salt, hash, now, target.id).run();
  if (!nextActive || hash) {
    await env.DB.prepare('DELETE FROM user_sessions WHERE user_id = ?').bind(target.id).run();
  }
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
    returnedImg: row.returnedImg || ''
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
    'SELECT id, direction, kind, item, taken_by AS takenBy, approved_by AS approvedBy, project_name AS projectName, received_from AS receivedFrom, date_out AS dateOut, ' +
    'expected_return AS expectedReturn, gate_img AS documentImg, item_img AS itemImg, notes, logged_by AS loggedBy, recorded_by AS recordedBy, ' +
    'created_at AS createdAt, returned_on AS returnedOn, received_by AS receivedBy, returned_img AS returnedImg ' +
    'FROM gate_entries ORDER BY date_out DESC, created_at DESC'
  ).all();
  return (result.results || []).map(recordFromRow);
}

async function createEntry(request, env, user) {
  assertSameOrigin(request, env);
  const data = await readJson(request);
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
  const id = crypto.randomUUID();
  await env.DB.prepare(
    'INSERT INTO gate_entries (id, direction, kind, item, taken_by, approved_by, recorded_by, project_name, received_from, date_out, expected_return, gate_img, item_img, notes, logged_by, created_at) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  ).bind(id, direction, kind, item, takenBy, approvedBy, recordedBy, projectName, receivedFrom, data.dateOut, expectedReturn || null, documentImg, itemImg, notes, user.employeeId, Date.now()).run();
  return json({ id: id }, 201);
}

async function updateEntry(request, env, user, id) {
  assertSameOrigin(request, env);
  if (user.role !== 'security' && user.role !== 'admin') fail(403, 'Your role cannot update entries.');
  const data = await readJson(request);
  const keys = Object.keys(data);
  if (!keys.length) fail(400, 'Provide at least one field to update.');
  const isReturnUpdate = keys.some((key) => RETURN_FIELDS.includes(key));
  const allowed = user.role === 'admin'
    ? new Set(Object.keys(ENTRY_COLUMNS))
    : new Set(RETURN_FIELDS);
  for (const key of keys) {
    if (!allowed.has(key)) fail(403, 'Your role cannot update this field.');
    if (!ENTRY_COLUMNS[key]) fail(400, 'Unknown field: ' + key + '.');
  }

  if (user.role !== 'admin' && !isReturnUpdate) fail(403, 'Only an administrator can edit entry details.');
  if (isReturnUpdate) {
    if (!RETURN_FIELDS.every((key) => Object.prototype.hasOwnProperty.call(data, key))) {
      fail(400, 'A return update needs the return date, receiver, and item photo.');
    }
    if (!isDate(data.returnedOn)) fail(400, 'Enter a valid return date.');
    requiredText(data.receivedBy, 'Received by', 200);
    requirePhotoId(data.returnedImg, 'Returned item');
    if (!await env.PHOTOS.head(PHOTO_PREFIX + data.returnedImg)) fail(400, 'Upload the returned item photo before saving the return.');
  }

  const normalized = {};
  for (const key of keys) {
    if (key === 'item') normalized[key] = requiredText(data[key], 'Item description', 500);
    else if (key === 'takenBy') normalized[key] = requiredText(data[key], 'Taken out by', 200);
    else if (key === 'approvedBy') normalized[key] = requiredText(data[key], 'Approved by', 200);
    else if (key === 'recordedBy') normalized[key] = requiredText(data[key], 'Security officer recording this', 200);
    else if (key === 'projectName') normalized[key] = optionalText(data[key], 'Project name', 200);
    else if (key === 'receivedFrom') normalized[key] = optionalText(data[key], 'Received from', 200);
    else if (key === 'dateOut') {
      if (!isDate(data[key])) fail(400, 'Enter a valid date taken out.');
      normalized[key] = data[key];
    } else if (key === 'expectedReturn') {
      if (data[key] && !isDate(data[key])) fail(400, 'Enter a valid expected return date.');
      normalized[key] = data[key] || null;
    } else if (key === 'notes') normalized[key] = optionalText(data[key], 'Notes', 4000);
    else if (key === 'returnedOn') normalized[key] = data[key];
    else if (key === 'receivedBy') normalized[key] = requiredText(data[key], 'Received by', 200);
    else if (key === 'returnedImg') {
      normalized[key] = requirePhotoId(data[key], 'Returned item');
      if (!await env.PHOTOS.head(PHOTO_PREFIX + normalized[key])) fail(400, 'Upload the returned item photo before saving the return.');
    }
  }

  const current = await env.DB.prepare('SELECT kind, date_out AS dateOut, expected_return AS expectedReturn, returned_on AS returnedOn FROM gate_entries WHERE id = ?').bind(id).first();
  if (!current) fail(404, 'Entry not found.');
  if (isReturnUpdate && current.kind !== 'sample') fail(400, 'Site materials are not expected to return.');
  const nextDateOut = normalized.dateOut || current.dateOut;
  const nextExpectedReturn = Object.prototype.hasOwnProperty.call(normalized, 'expectedReturn')
    ? normalized.expectedReturn
    : current.expectedReturn;
  if (current.kind === 'sample') {
    if (!isDate(nextExpectedReturn)) fail(400, 'Samples must have a valid expected return date.');
    if (nextExpectedReturn < nextDateOut) fail(400, 'The expected return date cannot be before the date taken out.');
  } else if (normalized.expectedReturn) {
    fail(400, 'Site materials do not use an expected return date.');
  }
  const nextReturnedOn = normalized.returnedOn || current.returnedOn;
  if (nextReturnedOn && isDate(nextReturnedOn) && nextReturnedOn < nextDateOut) {
    fail(400, 'The return date cannot be before the date taken out.');
  }

  const assignments = keys.map((key) => ENTRY_COLUMNS[key] + ' = ?');
  const values = keys.map((key) => normalized[key]);
  values.push(id);
  let sql = 'UPDATE gate_entries SET ' + assignments.join(', ') + ' WHERE id = ?';
  if (user.role !== 'admin') sql += ' AND returned_on IS NULL';
  const result = await env.DB.prepare(sql).bind(...values).run();
  if (!result.meta || result.meta.changes === 0) {
    if (user.role !== 'admin') fail(409, 'This entry has already been marked as returned.');
    fail(404, 'Entry not found.');
  }
  return new Response(null, { status: 204 });
}

async function deleteEntry(env, id) {
  const row = await env.DB.prepare('SELECT gate_img, item_img, returned_img FROM gate_entries WHERE id = ?').bind(id).first();
  if (!row) fail(404, 'Entry not found.');
  const result = await env.DB.prepare('DELETE FROM gate_entries WHERE id = ?').bind(id).run();
  if (!result.meta || result.meta.changes === 0) fail(404, 'Entry not found.');
  const photoIds = [row.gate_img, row.item_img, row.returned_img].filter(Boolean);
  try {
    await Promise.all(photoIds.map((photoId) => env.PHOTOS.delete(PHOTO_PREFIX + photoId)));
  } catch (error) {
    console.error('Entry was deleted, but one or more R2 photos could not be removed.', error);
    return json({ warning: 'The entry was deleted, but photo cleanup failed. Contact an administrator.' });
  }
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
    if (user.role !== 'admin') fail(403, 'Only an administrator can manage employee accounts.');
    return listUsers(env);
  }
  if (parts.length === 2 && parts[1] === 'users' && request.method === 'POST') {
    if (user.role !== 'admin') fail(403, 'Only an administrator can manage employee accounts.');
    return createUser(request, env);
  }
  if (parts.length === 3 && parts[1] === 'users' && request.method === 'PATCH') {
    if (user.role !== 'admin') fail(403, 'Only an administrator can manage employee accounts.');
    return updateUser(request, env, user, decodeURIComponent(parts[2]));
  }
  if (parts.length === 2 && parts[1] === 'entries' && request.method === 'GET') {
    const entries = await listEntries(env);
    return json({ entries: entries });
  }
  if (parts.length === 2 && parts[1] === 'entries' && request.method === 'POST') {
    if (user.role !== 'security' && user.role !== 'admin') fail(403, 'Your role cannot record item movements.');
    return createEntry(request, env, user);
  }
  if (parts.length === 3 && parts[1] === 'entries') {
    const id = decodeURIComponent(parts[2]);
    if (request.method === 'PATCH') return updateEntry(request, env, user, id);
    if (request.method === 'DELETE') {
      assertSameOrigin(request, env);
      if (user.role !== 'admin') fail(403, 'Only an administrator can delete entries.');
      return deleteEntry(env, id);
    }
  }
  if (parts.length === 2 && parts[1] === 'photos' && request.method === 'POST') {
    if (user.role !== 'security' && user.role !== 'admin') fail(403, 'Your role cannot upload photos.');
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
