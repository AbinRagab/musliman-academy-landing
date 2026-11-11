/**
 * Musliman Academy: signed lead relay (Google Apps Script web app).
 * PROTOTYPE, NOT DEPLOYED. Replaces the anonymous browser-to-Sheet endpoint.
 *
 * Only the submit-lead Edge Function calls this, server to server. Each request carries
 *   ?ts=<unix seconds>&nonce=<uuid>&sig=<hex HMAC-SHA256 of "ts.nonce.body" with RELAY_SECRET>
 * Apps Script web apps cannot read request headers, so these travel as query parameters.
 *
 * Script Properties (set in Project Settings, never in code):
 *   RELAY_SECRET           shared with Supabase as SHEET_RELAY_SECRET (32+ random bytes, hex)
 *   SHEET_ID               the expected spreadsheet id (required)
 *   ADMIN_EMAIL            comma-separated lead notification recipients (optional; no email when unset)
 * For the scheduler (drainOutbox), all required before it does anything:
 *   WORKER_URL             https://<project>.supabase.co/functions/v1/lead-sheet-worker
 *   WORKER_TRIGGER_SECRET  shared with Supabase as LEAD_SHEET_WORKER_SECRET (32+ random bytes, hex);
 *                          never a Supabase key, and different from RELAY_SECRET
 *   SUPABASE_ANON_KEY      the public anon key (a JWT with role "anon") for the Edge gateway
 *   ALERT_EMAIL            alert recipients (optional; defaults to ADMIN_EMAIL)
 *   ALERT_PENDING_MINUTES  alert when a lead has waited longer (optional; default 30)
 *
 * Rows go only to the "Website Leads" tab, created with its header row if missing. An existing tab is
 * written only when its header is exactly that header; the original "Free Trial Leads" and
 * "Teacher Training Leads" tabs are never opened.
 *
 * Guarantees: unsigned, expired, replayed or malformed requests write nothing; one row per
 * request_id however often it is retried; the notification email is sent at most once per row;
 * responses never contain exception text.
 */

var RELAY_VERSION = 'relay-2';
var MAX_BODY_BYTES = 16384;
var MAX_CLOCK_SKEW_SECONDS = 300;
var NONCE_TTL_SECONDS = 900;
var LOCK_WAIT_MS = 20000;
var SHEET_NAME = 'Website Leads';

var DRAIN_INFLIGHT_SECONDS = 240;
var DRAIN_FAILURES_BEFORE_ALERT = 3;
var DEFAULT_ALERT_PENDING_MINUTES = 30;
var ALERT_THROTTLE_SECONDS = 21600; // CacheService's maximum: at most one alert of a kind per 6 hours

var COLUMNS = [
  'received_at', 'request_id', 'lead_id', 'form_type', 'full_name', 'whatsapp', 'country', 'student_age',
  'program', 'preferred_time', 'message',
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'campaign_id', 'adset_id', 'ad_id',
  'campaign_name', 'adset_name', 'ad_name', 'landing_page', 'referrer', 'fbclid', 'meta_event_id',
  'submitted_at', 'email_status'
];

var ATTRIBUTION_FIELDS = [
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'campaign_id', 'adset_id', 'ad_id',
  'campaign_name', 'adset_name', 'ad_name', 'landing_page', 'referrer', 'fbclid'
];

// Mirrors supabase/functions/submit-lead/validation.ts.
var LIMITS = {
  full_name: 120, whatsapp: 40, country: 100, student_age: 3, program: 150, preferred_time: 150,
  message: 4000, attribution: 1000, meta_event_id: 100
};

var UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function doPost(e) {
  try {
    return json_(handleRelay_(e));
  } catch (error) {
    // Details stay in the execution log; the caller learns only that it may retry.
    console.error('relay internal error: ' + (error && error.message ? error.message : String(error)));
    return json_({ ok: false, code: 'internal' });
  }
}

function doGet() {
  return json_({ ok: false, code: 'method_not_allowed' });
}

function handleRelay_(e) {
  var props = PropertiesService.getScriptProperties();
  var secret = props.getProperty('RELAY_SECRET');
  if (!secret || secret.length < 32 || !props.getProperty('SHEET_ID')) {
    return { ok: false, code: 'not_configured' };
  }

  var params = (e && e.parameter) || {};
  var body = e && e.postData && typeof e.postData.contents === 'string' ? e.postData.contents : '';
  if (!body || Utilities.newBlob(body).getBytes().length > MAX_BODY_BYTES) {
    return { ok: false, code: 'invalid_request' };
  }

  var ts = String(params.ts || '');
  var nonce = String(params.nonce || '').toLowerCase();
  var sig = String(params.sig || '').toLowerCase();
  if (!/^\d{10}$/.test(ts) || !UUID_PATTERN.test(nonce) || !/^[0-9a-f]{64}$/.test(sig)) {
    return { ok: false, code: 'unauthorized' };
  }
  if (Math.abs(Math.floor(Date.now() / 1000) - Number(ts)) > MAX_CLOCK_SKEW_SECONDS) {
    return { ok: false, code: 'unauthorized' };
  }
  if (!constantTimeEqual_(hmacHex_(secret, ts + '.' + nonce + '.' + body), sig)) {
    return { ok: false, code: 'unauthorized' };
  }

  var parsed;
  try {
    parsed = JSON.parse(body);
  } catch (error) {
    return { ok: false, code: 'invalid_payload' };
  }
  var lead = validateLead_(parsed);
  if (!lead.ok) {
    return { ok: false, code: 'invalid_payload', field: lead.field };
  }

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(LOCK_WAIT_MS)) {
    return { ok: false, code: 'busy' };
  }

  var sheet;
  var rowIndex;
  try {
    // A signed request is accepted once; the caller signs every retry with a fresh nonce.
    var cache = CacheService.getScriptCache();
    var nonceKey = 'relay-nonce:' + nonce;
    if (cache.get(nonceKey)) {
      return { ok: false, code: 'replayed' };
    }
    cache.put(nonceKey, '1', NONCE_TTL_SECONDS);

    var target = getSheet_(props);
    if (!target.ok) {
      return { ok: false, code: target.code };
    }
    sheet = target.sheet;
    var existing = findRequestRow_(sheet, lead.value.request_id);
    if (existing) {
      var emailCell = sheet.getRange(existing, COLUMNS.indexOf('email_status') + 1);
      var previous = String(emailCell.getValue() || '');
      // Retry only an email that is known to have failed; "pending" may have been sent.
      if (previous === 'failed') {
        var retried = sendNotification_(props, lead.value);
        emailCell.setValue(retried);
        return { ok: true, result: 'duplicate', email: retried, version: RELAY_VERSION };
      }
      return { ok: true, result: 'duplicate', email: previous || 'skipped', version: RELAY_VERSION };
    }

    var record = lead.value;
    record.received_at = new Date().toISOString();
    record.email_status = 'pending';
    sheet.appendRow(COLUMNS.map(function (column) { return safeCell_(record[column]); }));
    SpreadsheetApp.flush();
    rowIndex = sheet.getLastRow();
  } finally {
    lock.releaseLock();
  }

  // Outside the lock: a slow mail server must not block other submissions. The row is already saved,
  // so an email failure is reported, not turned into a failed (and therefore retried) delivery.
  var email = sendNotification_(props, lead.value);
  sheet.getRange(rowIndex, COLUMNS.indexOf('email_status') + 1).setValue(email);
  return { ok: true, result: 'appended', email: email, version: RELAY_VERSION };
}

function validateLead_(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, field: 'body' };
  }
  var value = {};

  var requestId = input.request_id;
  if (typeof requestId !== 'string' || !/^[A-Za-z0-9-]{8,100}$/.test(requestId)) return { ok: false, field: 'request_id' };
  value.request_id = requestId;

  if (typeof input.lead_id !== 'string' || !UUID_PATTERN.test(input.lead_id)) return { ok: false, field: 'lead_id' };
  value.lead_id = input.lead_id;

  if (input.form_type !== 'free_trial' && input.form_type !== 'teacher_training') return { ok: false, field: 'form_type' };
  value.form_type = input.form_type;

  var required = ['full_name', 'whatsapp', 'country'];
  var optional = ['student_age', 'program', 'preferred_time', 'message', 'meta_event_id'];
  var fields = required.concat(optional);
  for (var i = 0; i < fields.length; i += 1) {
    var field = fields[i];
    var raw = input[field];
    if (raw === undefined || raw === null || raw === '') {
      if (required.indexOf(field) >= 0) return { ok: false, field: field };
      value[field] = '';
      continue;
    }
    if (typeof raw !== 'string' || raw.length > LIMITS[field]) return { ok: false, field: field };
    value[field] = raw;
  }

  for (var j = 0; j < ATTRIBUTION_FIELDS.length; j += 1) {
    var name = ATTRIBUTION_FIELDS[j];
    var attribution = input[name];
    if (attribution === undefined || attribution === null) {
      value[name] = '';
    } else if (typeof attribution !== 'string') {
      return { ok: false, field: name };
    } else {
      value[name] = attribution.slice(0, LIMITS.attribution);
    }
  }

  value.submitted_at = typeof input.submitted_at === 'string' && input.submitted_at.length <= 40 ? input.submitted_at : '';
  return { ok: true, value: value };
}

// Text only, and never a formula: a leading = + - @ (or tab/CR) is neutralized with an apostrophe.
function safeCell_(value) {
  var text = value === undefined || value === null ? '' : String(value);
  text = text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  if (/^[=+\-@\t\r]/.test(text)) {
    text = "'" + text;
  }
  return text;
}

function escapeHtml_(value) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sendNotification_(props, lead) {
  var recipients = props.getProperty('ADMIN_EMAIL');
  if (!recipients) {
    return 'skipped';
  }
  var kind = lead.form_type === 'teacher_training' ? 'Teacher training application' : 'Free trial request';
  var rows = [
    ['Name', lead.full_name], ['WhatsApp', lead.whatsapp], ['Country', lead.country],
    ['Student age', lead.student_age], ['Program', lead.program], ['Preferred time', lead.preferred_time],
    ['Message', lead.message], ['Campaign', lead.utm_campaign], ['Source', lead.utm_source],
    ['CRM lead id', lead.lead_id], ['Request id', lead.request_id]
  ];
  var html = '<h2>' + escapeHtml_(kind) + '</h2><table>' + rows
    .filter(function (row) { return row[1]; })
    .map(function (row) {
      return '<tr><th align="left">' + escapeHtml_(row[0]) + '</th><td>' + escapeHtml_(row[1]).replace(/\n/g, '<br>') + '</td></tr>';
    })
    .join('') + '</table>';
  var text = kind + '\n' + rows
    .filter(function (row) { return row[1]; })
    .map(function (row) { return row[0] + ': ' + row[1]; })
    .join('\n');
  // The subject carries no visitor input, so it cannot be used for header injection.
  try {
    MailApp.sendEmail({ to: recipients, subject: 'New website lead: ' + kind, htmlBody: html, body: text });
    return 'sent';
  } catch (error) {
    console.error('relay notification failed: ' + (error && error.message ? error.message : String(error)));
    return 'failed';
  }
}

// The configured spreadsheet, or the one this project is attached to, but only when it is the same
// spreadsheet. Anything else is refused, so a copied or re-bound project cannot write elsewhere.
function openSpreadsheet_(expectedId) {
  try {
    var opened = SpreadsheetApp.openById(expectedId);
    if (opened && opened.getId() === expectedId) {
      return opened;
    }
  } catch (error) {
    console.error('relay could not open the configured spreadsheet: ' + errorText_(error));
  }
  var attached = SpreadsheetApp.getActiveSpreadsheet();
  if (attached && attached.getId() === expectedId) {
    return attached;
  }
  return null;
}

function getSheet_(props) {
  var spreadsheet = openSpreadsheet_(props.getProperty('SHEET_ID'));
  if (!spreadsheet) {
    console.error('relay refused to write: the expected spreadsheet is not available');
    return { ok: false, code: 'sheet_unavailable' };
  }
  var sheet = spreadsheet.getSheetByName(SHEET_NAME);
  if (!sheet) {
    sheet = spreadsheet.insertSheet(SHEET_NAME);
    sheet.appendRow(COLUMNS);
    sheet.setFrozenRows(1);
    return { ok: true, sheet: sheet };
  }
  if (!hasExpectedHeader_(sheet)) {
    console.error('relay refused to write: the "' + SHEET_NAME + '" header does not match the expected columns');
    return { ok: false, code: 'sheet_schema_mismatch' };
  }
  return { ok: true, sheet: sheet };
}

// Exactly the relay's columns, in order, and nothing to their right.
function hasExpectedHeader_(sheet) {
  if (sheet.getLastRow() < 1 || sheet.getLastColumn() !== COLUMNS.length) {
    return false;
  }
  var header = sheet.getRange(1, 1, 1, COLUMNS.length).getValues()[0];
  for (var i = 0; i < COLUMNS.length; i += 1) {
    if (header[i] !== COLUMNS[i]) {
      return false;
    }
  }
  return true;
}

function findRequestRow_(sheet, requestId) {
  var last = sheet.getLastRow();
  if (last < 2) {
    return 0;
  }
  var column = COLUMNS.indexOf('request_id') + 1;
  var match = sheet.getRange(2, column, last - 1, 1).createTextFinder(requestId).matchEntireCell(true).findNext();
  return match ? match.getRow() : 0;
}

function hmacHex_(secret, message) {
  var bytes = Utilities.computeHmacSha256Signature(message, secret, Utilities.Charset.UTF_8);
  return bytes.map(function (byte) { return ('0' + (byte & 0xff).toString(16)).slice(-2); }).join('');
}

function constantTimeEqual_(a, b) {
  if (a.length !== b.length) {
    return false;
  }
  var diff = 0;
  for (var i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function json_(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}

function errorText_(error) {
  return error && error.message ? error.message : String(error);
}

/**
 * Scheduler: install as a time-driven trigger (every 5 minutes) only after approval; nothing here
 * creates triggers. Each run asks lead-sheet-worker to deliver due outbox rows, then checks the
 * backlog counts it reports and emails an alert (counts only, no lead data) when something needs a
 * person. Overlapping or repeated runs are harmless: the worker leases rows and the relay is
 * idempotent. Every failure is caught; the next run simply tries again.
 */
function drainOutbox() {
  var props = PropertiesService.getScriptProperties();
  var config = drainConfig_(props);
  if (!config) {
    console.error('drain not configured: check WORKER_URL, WORKER_TRIGGER_SECRET and SUPABASE_ANON_KEY');
    return { ok: false, code: 'not_configured' };
  }

  var cache = CacheService.getScriptCache();
  if (cache.get('drain:inflight')) {
    return { ok: false, code: 'overlap' };
  }
  cache.put('drain:inflight', '1', DRAIN_INFLIGHT_SECONDS);
  try {
    var outcome = callWorker_(config);
    if (!outcome.ok) {
      var failures = Number(cache.get('drain:failures') || '0') + 1;
      cache.put('drain:failures', String(failures), 3600);
      console.error('drain failed: ' + outcome.code + ' (' + failures + ' in a row)');
      var alerted = failures >= DRAIN_FAILURES_BEFORE_ALERT && alert_(config, 'worker', [
        'The scheduler could not start lead delivery ' + failures + ' times in a row (last result: ' + outcome.code + ').',
        'New leads are still saved in the CRM; only their copy to the Sheet is waiting.'
      ]);
      return { ok: false, code: outcome.code, alerted: !!alerted };
    }
    cache.remove('drain:failures');
    var problems = healthProblems_(outcome.health, config);
    var backlogAlerted = problems.length > 0 && alert_(config, 'backlog', problems);
    return { ok: true, health: outcome.health, alerted: !!backlogAlerted };
  } finally {
    cache.remove('drain:inflight');
  }
}

function drainConfig_(props) {
  var url = props.getProperty('WORKER_URL') || '';
  var secret = props.getProperty('WORKER_TRIGGER_SECRET') || '';
  var anonKey = props.getProperty('SUPABASE_ANON_KEY') || '';
  // http is accepted only for a local test server, which Google could never reach anyway.
  if (!/^https:\/\/[^\s]+$/.test(url) && !/^http:\/\/(127\.0\.0\.1|localhost|host\.docker\.internal)(:\d+)?\/[^\s]*$/.test(url)) {
    return null;
  }
  if (secret.length < 32 || secret === props.getProperty('RELAY_SECRET') || looksLikeSupabaseKey_(secret)) {
    return null;
  }
  // Only the public anon key belongs here; a service-role key is refused.
  if (jwtRole_(anonKey) !== 'anon') {
    return null;
  }
  var minutes = Number(props.getProperty('ALERT_PENDING_MINUTES'));
  return {
    url: url,
    secret: secret,
    anonKey: anonKey,
    alertTo: props.getProperty('ALERT_EMAIL') || props.getProperty('ADMIN_EMAIL') || '',
    pendingMinutes: minutes > 0 ? minutes : DEFAULT_ALERT_PENDING_MINUTES
  };
}

function looksLikeSupabaseKey_(value) {
  return /^eyJ[\w-]*\.[\w-]+\.[\w-]+$/.test(value) || /^sb_(secret|publishable)_/.test(value);
}

function jwtRole_(token) {
  var parts = String(token || '').split('.');
  if (parts.length !== 3) {
    return '';
  }
  try {
    var segment = parts[1] + '===='.slice((parts[1].length % 4) || 4);
    var claims = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(segment)).getDataAsString());
    return claims && typeof claims.role === 'string' ? claims.role : '';
  } catch (error) {
    return '';
  }
}

function callWorker_(config) {
  var response;
  try {
    response = UrlFetchApp.fetch(config.url, {
      method: 'post',
      contentType: 'application/json',
      payload: '{}',
      headers: {
        Authorization: 'Bearer ' + config.anonKey,
        apikey: config.anonKey,
        'x-lead-sheet-worker-secret': config.secret
      },
      muteHttpExceptions: true,
      followRedirects: false
    });
  } catch (error) {
    // DNS, network, timeout or the daily UrlFetch quota. Nothing changed; the next run retries.
    console.error('drain request failed: ' + errorText_(error));
    return { ok: false, code: 'fetch_failed' };
  }
  var status = response.getResponseCode();
  if (status !== 202) {
    return { ok: false, code: 'http_' + status };
  }
  try {
    var body = JSON.parse(response.getContentText());
    if (body && body.accepted === true) {
      return { ok: true, health: body.health || null };
    }
  } catch (error) {
    // Falls through.
  }
  return { ok: false, code: 'unexpected_response' };
}

function healthProblems_(health, config) {
  if (!health) {
    return ['The worker could not read the delivery backlog. Check the lead-sheet-worker logs.'];
  }
  var count = function (name) { return Number(health[name]) || 0; };
  var problems = [];
  if (count('failed') > 0) {
    problems.push(count('failed') + ' lead(s) could not be copied to the Sheet after all retries (outbox status "failed").');
  }
  if (count('oldest_pending_seconds') > config.pendingMinutes * 60) {
    problems.push('The oldest lead still waiting for the Sheet has waited ' + Math.round(count('oldest_pending_seconds') / 60) + ' minutes.');
  }
  if (count('email_failed_24h') > 0) {
    problems.push(count('email_failed_24h') + ' lead notification email(s) failed in the last 24 hours.');
  }
  if (count('email_unknown') > 0) {
    problems.push(count('email_unknown') + ' lead(s) have an unknown email state ("pending"); check whether their notification arrived.');
  }
  return problems;
}

// Counts only, never lead details. Throttled per kind, so a lasting problem sends a few emails a day.
function alert_(config, kind, lines) {
  if (!config.alertTo) {
    console.error('alert not sent (no ALERT_EMAIL or ADMIN_EMAIL): ' + kind);
    return false;
  }
  var cache = CacheService.getScriptCache();
  var key = 'drain:alert:' + kind;
  if (cache.get(key)) {
    return false;
  }
  try {
    MailApp.sendEmail({
      to: config.alertTo,
      subject: 'Website lead delivery needs attention',
      body: lines.join('\n') + '\n\nDetails: public.lead_sheet_reconciliation in Supabase (no lead data is included in this email).'
    });
    cache.put(key, '1', ALERT_THROTTLE_SECONDS);
    return true;
  } catch (error) {
    console.error('alert email failed: ' + errorText_(error));
    return false;
  }
}
