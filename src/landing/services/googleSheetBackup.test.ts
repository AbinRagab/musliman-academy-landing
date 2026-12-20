import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  GOOGLE_SHEET_BACKUP_URL,
  GoogleSheetBackupDisabledError,
  isGoogleSheetBackupEnabled,
  sendGoogleSheetBackup,
} from './googleSheetBackup';

const nonProductionHosts = [
  'localhost',
  '127.0.0.1',
  'muslimanacademy.com',
  'musliman-academy-landing.vercel.app',
  'musliman-academy-public.vercel.app',
  'musliman-academy-landing-git-fix-preview-abinragabs-projects.vercel.app',
  'musliman-academy-public-git-fix-preview-abinragabs-projects.vercel.app',
  'musliman-academy-public-8k2p1x9qz-abinragabs-projects.vercel.app',
  'preview.muslimanacademy.com',
  'www.muslimanacademy.com.attacker.example',
  '',
];

describe('Google Sheet backup host gate', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('posts the lead once, without CORS, only from the live website', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    await sendGoogleSheetBackup({ name: 'Synthetic Tester' }, 'www.muslimanacademy.com');

    expect(isGoogleSheetBackupEnabled('www.muslimanacademy.com')).toBe(true);
    expect(isGoogleSheetBackupEnabled('WWW.MUSLIMANACADEMY.COM')).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(GOOGLE_SHEET_BACKUP_URL, expect.objectContaining({
      method: 'POST',
      mode: 'no-cors',
      body: JSON.stringify({ name: 'Synthetic Tester' }),
    }));
  });

  it.each(nonProductionHosts)('never contacts the production Apps Script from %j', async (host) => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    expect(isGoogleSheetBackupEnabled(host)).toBe(false);
    await expect(sendGoogleSheetBackup({ name: 'Synthetic Tester' }, host)).rejects.toBeInstanceOf(GoogleSheetBackupDisabledError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('uses the browser hostname when none is given (jsdom runs on localhost)', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    expect(window.location.hostname).toBe('localhost');
    await expect(sendGoogleSheetBackup({})).rejects.toBeInstanceOf(GoogleSheetBackupDisabledError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('Apps Script endpoints in shipped source', () => {
  const root = join(__dirname, '..', '..', '..');
  const scanned = ['src', join('apps', 'public-site', 'app'), join('apps', 'public-site', 'components'), 'public', 'index.html'];
  const skip = new Set(['node_modules', '.next', 'dist', 'out']);

  function files(path: string): string[] {
    let stats;
    try {
      stats = statSync(path);
    } catch {
      return [];
    }
    if (stats.isFile()) return [path];
    return readdirSync(path).filter((name) => !skip.has(name)).flatMap((name) => files(join(path, name)));
  }

  it('keeps every Google Apps Script URL behind the production-host gate', () => {
    const hits = scanned
      .flatMap((entry) => files(join(root, entry)))
      .filter((file) => /\.(tsx?|jsx?|mjs|html|json)$/.test(file) && !/\.test\.tsx?$/.test(file))
      .filter((file) => /script\.google(usercontent)?\.com/.test(readFileSync(file, 'utf8')))
      .map((file) => relative(root, file).split(sep).join('/'));

    expect(hits).toEqual(['src/landing/services/googleSheetBackup.ts']);
  });
});
