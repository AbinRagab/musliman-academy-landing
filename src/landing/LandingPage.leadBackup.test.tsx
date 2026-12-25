import { fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n, { initializeI18n } from '../i18n';
import LandingPage from './LandingPage';
import { GOOGLE_SHEET_BACKUP_URL } from './services/googleSheetBackup';

const browser = vi.hoisted(() => ({ hostname: 'localhost' }));
const crm = vi.hoisted(() => ({ submit: vi.fn() }));

vi.mock('../shared/services/programsService', () => ({
  usePrograms: () => ({ loading: false, error: null, programs: [], refetch: vi.fn() }),
}));

// Run the real host rule against a simulated browser hostname.
vi.mock('./services/trackingHost', async (importOriginal) => {
  const real = await importOriginal<typeof import('./services/trackingHost')>();
  return {
    ...real,
    isProductionTrackingHost: (hostname?: string) => real.isProductionTrackingHost(hostname ?? browser.hostname),
  };
});

vi.mock('./services/websiteLeadService', () => ({
  submitWebsiteLeadToCrm: crm.submit,
}));

function appsScriptCalls(fetchMock: ReturnType<typeof vi.fn>) {
  return fetchMock.mock.calls.filter(([url]) => String(url).includes('script.google'));
}

function fillAndSubmitTrial() {
  const form = document.querySelector<HTMLFormElement>('form.booking-form');
  if (!form) throw new Error('booking form not rendered');
  const field = (selector: string) => {
    const element = form.querySelector<HTMLInputElement | HTMLSelectElement>(selector);
    if (!element) throw new Error(`missing ${selector}`);
    return element;
  };
  fireEvent.change(field('input[name="name"]'), { target: { value: 'Synthetic Tester' } });
  fireEvent.change(field('input[name="whatsapp"]'), { target: { value: '+10000000000' } });
  fireEvent.change(field('input[list]'), { target: { value: 'Egypt' } });
  fireEvent.change(field('input[name="age"]'), { target: { value: '12' } });
  const program = field('select[name="program"]') as HTMLSelectElement;
  fireEvent.change(program, { target: { value: Array.from(program.options).find((option) => option.value)?.value } });
  fireEvent.change(field('select[name="preferredTime"]'), { target: { value: 'evening' } });
  fireEvent.submit(form);
}

// Full-page renders take 1-2 s each; allow for a loaded parallel run.
describe('LandingPage booking: production Apps Script backup', { timeout: 20_000 }, () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeAll(async () => {
    await initializeI18n();
  });

  beforeEach(() => {
    fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    crm.submit.mockReset().mockResolvedValue({ success: true });
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    browser.hostname = 'localhost';
    window.sessionStorage.clear();
    await i18n.changeLanguage('en');
  });

  it.each([
    'localhost',
    'musliman-academy-public.vercel.app',
    'musliman-academy-landing.vercel.app',
    'musliman-academy-public-git-fix-preview-abinragabs-projects.vercel.app',
    'musliman-academy-landing-9xk2-abinragabs-projects.vercel.app',
    'muslimanacademy.com',
  ])('a booking on %s goes only to submit-lead, never to the Apps Script', async (hostname) => {
    browser.hostname = hostname;
    render(<LandingPage />);

    fillAndSubmitTrial();

    expect(await screen.findByText(i18n.t('booking.successTitle'))).toBeInTheDocument();
    expect(crm.submit).toHaveBeenCalledTimes(1);
    expect(crm.submit.mock.calls[0][0]).toMatchObject({ full_name: 'Synthetic Tester', country: 'Egypt' });
    expect(appsScriptCalls(fetchMock)).toHaveLength(0);
  });

  it('on a preview, a failed submit-lead call shows the error instead of relying on the backup', async () => {
    browser.hostname = 'musliman-academy-public-git-fix-preview-abinragabs-projects.vercel.app';
    crm.submit.mockRejectedValue(new Error('This form can only be submitted from the Musliman Academy website.'));
    render(<LandingPage />);

    fillAndSubmitTrial();

    const section = document.getElementById('book-trial') as HTMLElement;
    expect(await within(section).findByText(i18n.t('booking.validation.submitError'))).toBeInTheDocument();
    expect(screen.queryByText(i18n.t('booking.successTitle'))).not.toBeInTheDocument();
    expect(appsScriptCalls(fetchMock)).toHaveLength(0);
  });

  it('on the live website, the booking is also backed up to the Apps Script once', async () => {
    browser.hostname = 'www.muslimanacademy.com';
    render(<LandingPage />);

    fillAndSubmitTrial();

    expect(await screen.findByText(i18n.t('booking.successTitle'))).toBeInTheDocument();
    expect(crm.submit).toHaveBeenCalledTimes(1);
    expect(appsScriptCalls(fetchMock)).toHaveLength(1);
    expect(fetchMock).toHaveBeenCalledWith(GOOGLE_SHEET_BACKUP_URL, expect.objectContaining({ method: 'POST', mode: 'no-cors' }));
    expect(JSON.parse(appsScriptCalls(fetchMock)[0][1].body)).toMatchObject({ requestType: 'Free Trial', name: 'Synthetic Tester', country: 'Egypt' });
  });

  it('on the live website, a failed submit-lead call shows the error even though the backup was sent', async () => {
    // The CRM is the authoritative record. The no-cors backup cannot report success, so it never
    // turns a failed save into a confirmation; the visitor gets the error and the WhatsApp fallback.
    browser.hostname = 'www.muslimanacademy.com';
    crm.submit.mockRejectedValue(new Error('unreachable'));
    render(<LandingPage />);

    fillAndSubmitTrial();

    const section = document.getElementById('book-trial') as HTMLElement;
    expect(await within(section).findByText(i18n.t('booking.validation.submitError'))).toBeInTheDocument();
    expect(screen.queryByText(i18n.t('booking.successTitle'))).not.toBeInTheDocument();
    expect(appsScriptCalls(fetchMock)).toHaveLength(1);
  });

  it('on the live website, a filled honeypot skips the backup', async () => {
    browser.hostname = 'www.muslimanacademy.com';
    render(<LandingPage />);
    const form = document.querySelector<HTMLFormElement>('form.booking-form');
    const trap = form?.querySelector<HTMLInputElement>('input[name="company_website"]');
    if (!trap) throw new Error('honeypot not rendered');
    fireEvent.change(trap, { target: { value: 'https://spam.example' } });

    fillAndSubmitTrial();

    expect(await screen.findByText(i18n.t('booking.successTitle'))).toBeInTheDocument();
    expect(crm.submit).toHaveBeenCalledWith(expect.objectContaining({ company_website: 'https://spam.example' }));
    expect(appsScriptCalls(fetchMock)).toHaveLength(0);
  });
});
