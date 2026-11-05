/**
 * Musliman Academy: signed lead relay (Google Apps Script web app).
 * PROTOTYPE, NOT DEPLOYED. Replaces the anonymous browser-to-Sheet endpoint.
 *
 * Only the submit-lead Edge Function calls this, server to server. Each request carries
 *   ?ts=<unix seconds>&nonce=<uuid>&sig=<hex HMAC-SHA256 of "ts.nonce.body" with RELAY_SECRET>
 * Apps Script web apps cannot read request headers, so these travel as query parameters.
 *
 * Script Properties (set in Project Settings, never in code):
 *   RELAY_SECRET  shared with Supabase as SHEET_RELAY_SECRET (32+ random bytes, hex)
 *   SHEET_ID      the spreadsheet id
 *   SHEET_NAME    the tab to write (default "Website Leads"); created with a header row if missing
 *   ADMIN_EMAIL   comma-separated notification recipients (optional; no email when unset)
 *
 * Guarantees: unsigned, expired, replayed or malformed requests write nothing; one row per
 * request_id however often it is retried; the notification email is sent at most once per row;
 * responses never contain exception text.
 */

var RELAY_VERSION = 'relay-1';
var MAX_BODY_BYTES = 16384;
var MAX_CLOCK_SKEW_SECONDS = 300;
var NONCE_TTL_SECONDS = 900;
var LOCK_WAIT_MS = 20000;
var DEFAULT_SHEET_NAME = 'Website Leads';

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
  if (!secret || secret.length < 32) {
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

    sheet = getSheet_(props);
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

function getSheet_(props) {
  var spreadsheet = SpreadsheetApp.openById(props.getProperty('SHEET_ID'));
  var name = props.getProperty('SHEET_NAME') || DEFAULT_SHEET_NAME;
  var sheet = spreadsheet.getSheetByName(name);
  if (!sheet) {
    sheet = spreadsheet.insertSheet(name);
    sheet.appendRow(COLUMNS);
    sheet.setFrozenRows(1);
  }
  return sheet;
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
