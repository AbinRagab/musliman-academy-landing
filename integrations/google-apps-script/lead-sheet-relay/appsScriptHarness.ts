// Runs Code.gs unchanged in a Node sandbox with in-memory doubles of the Apps Script services it uses.
// Used by relay.test.ts and the local end-to-end relay server. Only erasable TypeScript syntax, so plain
// Node can import it too.
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const codePath = join(dirname(fileURLToPath(import.meta.url)), 'Code.gs');

export type RelayState = {
  properties: Record<string, string>;
  sheets: Map<string, string[][]>;
  cache: Map<string, string>;
  emails: Array<{ to: string; subject: string; htmlBody: string; body: string }>;
  mailFails: boolean;
  lockBusy: boolean;
  failAppend: boolean;
  logs: string[];
};

export function createRelayRuntime(properties: Record<string, string>) {
  const state: RelayState = {
    properties: { ...properties },
    sheets: new Map(),
    cache: new Map(),
    emails: [],
    mailFails: false,
    lockBusy: false,
    failAppend: false,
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
      setFrozenRows: () => undefined,
      getRange(row: number, column: number, numRows = 1) {
        return {
          getValue: () => rows[row - 1]?.[column - 1] ?? '',
          setValue: (value: unknown) => { rows[row - 1][column - 1] = String(value); },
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

  const services = {
    PropertiesService: { getScriptProperties: () => ({ getProperty: (key: string) => state.properties[key] ?? null }) },
    LockService: { getScriptLock: () => ({ tryLock: () => !state.lockBusy, releaseLock: () => undefined }) },
    CacheService: {
      getScriptCache: () => ({
        get: (key: string) => state.cache.get(key) ?? null,
        put: (key: string, value: string) => { state.cache.set(key, value); },
      }),
    },
    SpreadsheetApp: {
      openById: (id: string) => {
        if (id !== state.properties.SHEET_ID) throw new Error('Unexpected spreadsheet id');
        return {
          getSheetByName: (name: string) => (state.sheets.has(name) ? makeSheet(name) : null),
          insertSheet: (name: string) => { state.sheets.set(name, []); return makeSheet(name); },
        };
      },
      flush: () => undefined,
    },
    MailApp: {
      sendEmail: (message: RelayState['emails'][number]) => {
        if (state.mailFails) throw new Error('Service invoked too many times for one day: email.');
        state.emails.push(message);
      },
    },
    Utilities: {
      Charset: { UTF_8: 'UTF-8' },
      // Apps Script returns Java bytes: signed, -128..127.
      computeHmacSha256Signature: (value: string, key: string) =>
        Array.from(createHmac('sha256', Buffer.from(key, 'utf8')).update(value, 'utf8').digest()).map((byte) => (byte > 127 ? byte - 256 : byte)),
      newBlob: (text: string) => ({ getBytes: () => Array.from(Buffer.from(text, 'utf8')) }),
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

  return { state, doPost, doGet, rows: (name = 'Website Leads') => state.sheets.get(name) ?? [] };
}

export function signRelay(secret: string, ts: string, nonce: string, body: string) {
  return createHmac('sha256', Buffer.from(secret, 'utf8')).update(`${ts}.${nonce}.${body}`, 'utf8').digest('hex');
}
