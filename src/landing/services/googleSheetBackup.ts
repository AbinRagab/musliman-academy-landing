import { isProductionTrackingHost } from './trackingHost';

// Interim backup: the live booking form also posts each request to the
// academy's Google Apps Script, which appends a row to the admissions sheet
// and emails the admissions inbox. That script is production-only, so the
// post is sent only from the live site (www.muslimanacademy.com). Previews,
// local builds and vercel.app aliases never reach it; there the submit-lead
// Edge Function is the only destination. The long-term plan is a single
// server-side submission workflow with no browser post at all.
export const GOOGLE_SHEET_BACKUP_URL =
  'https://script.google.com/macros/s/AKfycbwJ0VhS9N31RZtRt37NIj8MQHp66luS_1qMInzfv4wagELRjc3w6daWeVRX0CXOIOXx/exec';

export class GoogleSheetBackupDisabledError extends Error {
  constructor() {
    super('The Google Sheet backup is sent only from the live website.');
    this.name = 'GoogleSheetBackupDisabledError';
  }
}

export function isGoogleSheetBackupEnabled(hostname?: string) {
  return isProductionTrackingHost(hostname);
}

// Resolves once the no-cors post is sent; rejects without any network request
// outside the live site, so callers treat the backup as unavailable there.
export async function sendGoogleSheetBackup(leadData: unknown, hostname?: string): Promise<void> {
  if (!isGoogleSheetBackupEnabled(hostname)) {
    throw new GoogleSheetBackupDisabledError();
  }

  await fetch(GOOGLE_SHEET_BACKUP_URL, {
    method: 'POST',
    mode: 'no-cors',
    headers: {
      'Content-Type': 'text/plain;charset=utf-8',
    },
    body: JSON.stringify(leadData),
  });
}
