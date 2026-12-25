// Runs Code.gs unchanged in a Node sandbox with in-memory doubles of the Apps Script services it uses.
// Used by relay.test.ts and the local end-to-end relay server. Only erasable TypeScript syntax, so plain
// Node can import it too.
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const codePath = join(dirname(fileURLToPath(import.meta.url)), 'Code.gs');

export type UrlFetchRequest = { url: string; method: string; headers: Record<string, string>; payload: string };
export type UrlFetchResponse = { code: number; body: string };

export type RelayState = {
  properties: Record<string, string>;
  // The one spreadsheet that exists: its id, and its tabs by name.
  spreadsheetId: string;
  sheets: Map<string, string[][]>;
  // The spreadsheet the project is attached to (container-bound), if any.
  attachedSpreadsheetId: string | null;
  openByIdFails: boolean;
  cache: Map<string, string>;
  emails: Array<{ to: string; subject: string; htmlBody?: string; body: string }>;
  mailFails: boolean;
  // The message is handed to Gmail, then MailApp throws anyway (delivered, but reported as failed).
  mailDeliveredThenThrows: boolean;
  // The script dies after the email and before its status is written (e.g. execution time exceeded).
  failStatusWrite: boolean;
  lockBusy: boolean;
  failAppend: boolean;
  urlFetch: (request: UrlFetchRequest) => UrlFetchResponse;
  fetches: UrlFetchRequest[];
  logs: string[];
};

export function createRelayRuntime(properties: Record<string, string>) {
  const state: RelayState = {
    properties: { ...properties },
    spreadsheetId: properties.SHEET_ID ?? 'local-sheet',
    sheets: new Map(),
    attachedSpreadsheetId: null,
    openByIdFails: false,
    cache: new Map(),
    emails: [],
    mailFails: false,
    mailDeliveredThenThrows: false,
    failStatusWrite: false,
    lockBusy: false,
    failAppend: false,
    urlFetch: () => { throw new Error('Exception: DNS error'); },
    fetches: [],
    logs: [],
  };

  function makeSheet(name: string) {
    const rows = state.sheets.get(name) as string[][];
    const sheet = {
      appendRow(values: unknown[]) {
        if (state.failAppend) throw new Error('Service Spreadsheets failed while accessing document');
        rows.push(values.map((value) => String(value)));
      },
      getLastRow: () => rows.length,
      getLastColumn: () => rows.reduce((max, row) => Math.max(max, row.length), 0),
      setFrozenRows: () => undefined,
      getRange(row: number, column: number, numRows = 1, numColumns = 1) {
        return {
          getValue: () => rows[row - 1]?.[column - 1] ?? '',
          getValues: () => Array.from({ length: numRows }, (_, r) =>
            Array.from({ length: numColumns }, (_, c) => rows[row - 1 + r]?.[column - 1 + c] ?? '')),
          setValue: (value: unknown) => {
            if (state.failStatusWrite && ['sent', 'failed', 'skipped'].includes(String(value))) {
              throw new Error('Exceeded maximum execution time');
            }
            rows[row - 1][column - 1] = String(value);
          },
          createTextFinder(text: string) {
            let entire = false;
            const finder = {
              matchEntireCell(flag: boolean) { entire = flag; return finder; },
              findNext() {
                for (let index = row; index < row + numRows; index += 1) {
                  const cell = rows[index - 1]?.[column - 1] ?? '';
                  if (entire ? cell === text : cell.includes(text)) return { getRow: () => index };
                }
                return null;
              },
            };
            return finder;
          },
        };
      },
    };
    return sheet;
  }

  const spreadsheet = (id: string) => ({
    getId: () => id,
    getSheetByName: (name: string) => (id === state.spreadsheetId && state.sheets.has(name) ? makeSheet(name) : null),
    insertSheet: (name: string) => {
      if (id !== state.spreadsheetId) throw new Error('Unexpected spreadsheet');
      state.sheets.set(name, []);
      return makeSheet(name);
    },
  });

  const toBytes = (buffer: Buffer) => Array.from(buffer).map((byte) => (byte > 127 ? byte - 256 : byte));

  const services = {
    PropertiesService: { getScriptProperties: () => ({ getProperty: (key: string) => state.properties[key] ?? null }) },
    LockService: { getScriptLock: () => ({ tryLock: () => !state.lockBusy, releaseLock: () => undefined }) },
    CacheService: {
      getScriptCache: () => ({
        get: (key: string) => state.cache.get(key) ?? null,
        put: (key: string, value: string) => { state.cache.set(key, value); },
        remove: (key: string) => { state.cache.delete(key); },
      }),
    },
    SpreadsheetApp: {
      openById: (id: string) => {
        if (state.openByIdFails || id !== state.spreadsheetId) throw new Error('Exception: You do not have permission to access the requested document.');
        return spreadsheet(id);
      },
      getActiveSpreadsheet: () => (state.attachedSpreadsheetId ? spreadsheet(state.attachedSpreadsheetId) : null),
      flush: () => undefined,
    },
    MailApp: {
      sendEmail: (message: RelayState['emails'][number]) => {
        if (state.mailFails) throw new Error('Service invoked too many times for one day: email.');
        state.emails.push(message);
        if (state.mailDeliveredThenThrows) throw new Error('Service error: Gmail');
      },
    },
    UrlFetchApp: {
      fetch: (url: string, params: { method: string; headers: Record<string, string>; payload: string }) => {
        const request = { url, method: params.method, headers: params.headers, payload: params.payload };
        state.fetches.push(request);
        const response = state.urlFetch(request);
        return { getResponseCode: () => response.code, getContentText: () => response.body };
      },
    },
    Utilities: {
      Charset: { UTF_8: 'UTF-8' },
      // Apps Script returns Java bytes: signed, -128..127.
      computeHmacSha256Signature: (value: string, key: string) =>
        toBytes(createHmac('sha256', Buffer.from(key, 'utf8')).update(value, 'utf8').digest()),
      base64DecodeWebSafe: (value: string) => toBytes(Buffer.from(value, 'base64url')),
      newBlob: (data: string | number[]) => {
        const buffer = typeof data === 'string' ? Buffer.from(data, 'utf8') : Buffer.from(data.map((byte) => byte & 0xff));
        return { getBytes: () => Array.from(buffer), getDataAsString: () => buffer.toString('utf8') };
      },
    },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: (content: string) => {
        const output = { setMimeType: () => output, getContent: () => content };
        return output;
      },
    },
    console: { error: (message: string) => state.logs.push(String(message)), log: () => undefined },
  };

  const context = vm.createContext({ ...services, Date, JSON, Math, String, Number, Array, Object, RegExp });
  vm.runInContext(readFileSync(codePath, 'utf8'), context, { filename: 'Code.gs' });

  function doPost(query: Record<string, string>, body: string) {
    const output = (context.doPost as (e: unknown) => { getContent(): string })({ parameter: query, postData: { contents: body, type: 'text/plain' } });
    return JSON.parse(output.getContent()) as Record<string, unknown>;
  }

  function doGet() {
    const output = (context.doGet as () => { getContent(): string })();
    return JSON.parse(output.getContent()) as Record<string, unknown>;
  }

  // Runs the scheduler as a time-driven trigger would; the result is what Code.gs returns.
  function drainOutbox() {
    return JSON.parse(JSON.stringify((context.drainOutbox as () => unknown)())) as Record<string, unknown>;
  }

  return { state, doPost, doGet, drainOutbox, rows: (name = 'Website Leads') => state.sheets.get(name) ?? [] };
}

export function signRelay(secret: string, ts: string, nonce: string, body: string) {
  return createHmac('sha256', Buffer.from(secret, 'utf8')).update(`${ts}.${nonce}.${body}`, 'utf8').digest('hex');
}

// An unsigned-looking JWT with the given role, enough for Code.gs's role check (it never verifies).
export function fakeJwt(role: string) {
  const part = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ role, iss: 'local-test' })}.c2lnbmF0dXJl`;
}
