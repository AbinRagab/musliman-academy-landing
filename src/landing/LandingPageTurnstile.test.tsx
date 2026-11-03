import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n, { initializeI18n } from '../i18n';
import LandingPage from './LandingPage';
import { resetTurnstileLoaderForTests, type TurnstileApi, type TurnstileRenderOptions } from './services/turnstile';
import { submitWebsiteLeadToCrm } from './services/websiteLeadService';

vi.mock('../shared/services/programsService', () => ({
  usePrograms: () => ({ loading: false, error: null, programs: [], refetch: vi.fn() }),
}));

vi.mock('./services/websiteLeadService', () => ({
  submitWebsiteLeadToCrm: vi.fn(),
}));

const TEST_SITE_KEY = '1x00000000000000000000AA';
const crm = vi.mocked(submitWebsiteLeadToCrm);

function installFakeTurnstile() {
  const widgets: TurnstileRenderOptions[] = [];
  const api: TurnstileApi = {
    render: vi.fn((_container: HTMLElement, options: TurnstileRenderOptions) => {
      widgets.push(options);
      return `widget-${widgets.length}`;
    }),
    reset: vi.fn(),
    remove: vi.fn(),
  };
  window.turnstile = api;
  return { api, widgets, solve: (token: string) => act(() => widgets.at(-1)?.callback?.(token)) };
}

function bookingForm(container: HTMLElement) {
  return container.querySelector<HTMLFormElement>('form.booking-form')!;
}

function fill(form: HTMLFormElement, values: Record<string, string>) {
  for (const [name, value] of Object.entries(values)) {
    const field = form.querySelector<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(`[name="${name}"]`)!;
    fireEvent.change(field, { target: { value } });
  }
  const country = form.querySelector<HTMLInputElement>('input[list]')!;
  fireEvent.change(country, { target: { value: 'Egypt' } });
}

const trialValues = { name: 'Amina Yusuf', whatsapp: '+20 100 123 4567', age: '9', program: 'quranReading', preferredTime: 'evening', message: 'Prefers a female teacher.' };
const trainingValues = { name: 'Omar Hassan', whatsapp: '+44 7700 900123', experience: 'threePlus', qualification: 'ijazahHolder', trainingGoal: 'onlineTeaching', preferredTime: 'morning' };

let fetchMock: ReturnType<typeof vi.fn>;

beforeAll(async () => {
  await initializeI18n();
});

beforeEach(() => {
  resetTurnstileLoaderForTests();
  crm.mockReset();
  crm.mockResolvedValue({ success: true });
  fetchMock = vi.fn(async () => new Response(null));
  vi.stubGlobal('fetch', fetchMock);
  window.localStorage.setItem('musliman_marketing_attribution', JSON.stringify({ utm_source: 'facebook', utm_campaign: 'quran-reading-nov', fbclid: 'IwAR0abc' }));
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  delete window.turnstile;
  window.localStorage.clear();
  await i18n.changeLanguage('en');
});

describe('booking form with Turnstile', () => {
  it('sends the token with the free-trial lead, keeps attribution and the Meta event id, and keeps it out of the Sheet', async () => {
    vi.stubEnv('VITE_TURNSTILE_SITE_KEY', TEST_SITE_KEY);
    const turnstile = installFakeTurnstile();
    const { container } = render(<LandingPage />);
    await waitFor(() => expect(turnstile.api.render).toHaveBeenCalled());
    expect(turnstile.widgets[0]).toMatchObject({ sitekey: TEST_SITE_KEY, action: 'submit_lead' });
    turnstile.solve('XXXX.DUMMY.TOKEN.XXXX');

    const form = bookingForm(container);
    fill(form, trialValues);
    fireEvent.submit(form);
    await waitFor(() => expect(crm).toHaveBeenCalledTimes(1));

    const payload = crm.mock.calls[0][0];
    expect(payload).toMatchObject({
      full_name: 'Amina Yusuf',
      form_type: 'free_trial',
      lead_type: 'student',
      utm_source: 'facebook',
      utm_campaign: 'quran-reading-nov',
      fbclid: 'IwAR0abc',
      turnstile_token: 'XXXX.DUMMY.TOKEN.XXXX',
    });
    expect(payload.meta_event_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(payload).not.toHaveProperty('company_website');

    const sheetBody = JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body));
    expect(sheetBody).toMatchObject({ requestType: 'Free Trial', name: 'Amina Yusuf' });
    expect(sheetBody).not.toHaveProperty('turnstile_token');
    expect(sheetBody).not.toHaveProperty('company_website');
    await waitFor(() => expect(container.querySelector('.booking-success')).not.toBeNull());
  });

  it('sends the token with the teacher-training application', async () => {
    vi.stubEnv('VITE_TURNSTILE_SITE_KEY', TEST_SITE_KEY);
    const turnstile = installFakeTurnstile();
    const { container } = render(<LandingPage requestedBookingType="training" />);
    await waitFor(() => expect(turnstile.api.render).toHaveBeenCalled());
    turnstile.solve('training-token');

    const form = bookingForm(container);
    fill(form, trainingValues);
    fireEvent.submit(form);
    await waitFor(() => expect(crm).toHaveBeenCalledTimes(1));
    expect(crm.mock.calls[0][0]).toMatchObject({ form_type: 'teacher_training', lead_type: 'teacher_training', turnstile_token: 'training-token' });
    expect(crm.mock.calls[0][0]).not.toHaveProperty('meta_event_id');
  });

  it('waits for a token that is still being solved when the visitor submits', async () => {
    vi.stubEnv('VITE_TURNSTILE_SITE_KEY', TEST_SITE_KEY);
    const turnstile = installFakeTurnstile();
    const { container } = render(<LandingPage />);
    await waitFor(() => expect(turnstile.api.render).toHaveBeenCalled());

    const form = bookingForm(container);
    fill(form, trialValues);
    fireEvent.submit(form);
    await act(async () => {
      await Promise.resolve();
    });
    expect(crm).not.toHaveBeenCalled();
    turnstile.solve('late-token');
    await waitFor(() => expect(crm).toHaveBeenCalledTimes(1));
    expect(crm.mock.calls[0][0].turnstile_token).toBe('late-token');
  });

  it('resets the widget after a failed submission so the retry gets a fresh token', async () => {
    vi.stubEnv('VITE_TURNSTILE_SITE_KEY', TEST_SITE_KEY);
    const turnstile = installFakeTurnstile();
    crm.mockRejectedValueOnce(new Error('Could not verify the request.'));
    fetchMock.mockRejectedValueOnce(new TypeError('offline'));
    const { container } = render(<LandingPage />);
    await waitFor(() => expect(turnstile.api.render).toHaveBeenCalled());
    turnstile.solve('first-token');

    const form = bookingForm(container);
    fill(form, trialValues);
    fireEvent.submit(form);
    await waitFor(() => expect(container.querySelector('.booking-form__error')).not.toBeNull());
    expect(turnstile.api.reset).toHaveBeenCalledWith('widget-1');

    turnstile.solve('second-token');
    fireEvent.submit(form);
    await waitFor(() => expect(crm).toHaveBeenCalledTimes(2));
    expect(crm.mock.calls[1][0].turnstile_token).toBe('second-token');
    expect(crm.mock.calls[1][0].meta_event_id).not.toBe(crm.mock.calls[0][0].meta_event_id);
  });

  it('submits exactly as before when no site key is configured', async () => {
    const { container } = render(<LandingPage />);
    expect(container.querySelector('[data-turnstile-widget]')).toBeNull();
    expect(document.querySelector('script[data-turnstile-loader]')).toBeNull();

    const form = bookingForm(container);
    fill(form, trialValues);
    fireEvent.submit(form);
    await waitFor(() => expect(crm).toHaveBeenCalledTimes(1));
    expect(crm.mock.calls[0][0]).not.toHaveProperty('turnstile_token');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('passes a filled honeypot to the CRM function only', async () => {
    const { container } = render(<LandingPage />);
    const form = bookingForm(container);
    fill(form, { ...trialValues, company_website: 'https://spam.example' });
    fireEvent.submit(form);
    await waitFor(() => expect(crm).toHaveBeenCalledTimes(1));
    expect(crm.mock.calls[0][0].company_website).toBe('https://spam.example');
    const sheetBody = JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body));
    expect(sheetBody).not.toHaveProperty('company_website');
  });

  it('keeps the honeypot out of reach of people and assistive technology', () => {
    const { container } = render(<LandingPage />);
    const honeypot = container.querySelector<HTMLInputElement>('input[name="company_website"]')!;
    expect(honeypot.tabIndex).toBe(-1);
    expect(honeypot.autocomplete).toBe('off');
    expect(honeypot.closest('[aria-hidden="true"]')).not.toBeNull();
  });
});
