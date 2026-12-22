import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { DashboardLanguageProvider } from '../../i18n/DashboardLanguageProvider';
import { Badge, Button, DataState, IconButton, MetricCard, PageHeader, Pagination } from '.';

const arabic = (node: ReactNode) => {
  window.localStorage.setItem('musliman-dashboard-language', 'ar');
  return render(<DashboardLanguageProvider>{node}</DashboardLanguageProvider>);
};
afterEach(() => window.localStorage.clear());

describe('Button', () => {
  it('renders the variant and size classes and translates string labels', () => {
    arabic(<Button variant="secondary" size="sm">Retry</Button>);
    const button = screen.getByRole('button');
    expect(button.className).toContain('dashboard-action--secondary');
    expect(button.className).toContain('dashboard-action--sm');
    expect(button.textContent).not.toBe('Retry');
  });

  it('cannot fire twice while loading', () => {
    const onClick = vi.fn();
    const { rerender } = render(<Button onClick={onClick}>Save</Button>);
    fireEvent.click(screen.getByRole('button'));
    rerender(<Button onClick={onClick} loading>Save</Button>);
    const busy = screen.getByRole('button');
    expect(busy.getAttribute('aria-busy')).toBe('true');
    fireEvent.click(busy);
    fireEvent.click(busy);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('defaults to type="button" so it never submits a form by accident', () => {
    render(<Button>Open</Button>);
    expect(screen.getByRole('button').getAttribute('type')).toBe('button');
  });
});

describe('Button icons', () => {
  it('mirrors only arrows and chevrons, on either side', () => {
    const { container } = render(<><Button iconStart="chevronLeft">Previous</Button><Button iconEnd="download">Export</Button></>);
    const icons = container.querySelectorAll('svg');
    expect(icons[0].getAttribute('class') ?? '').toContain('dashboard-icon--directional');
    expect(icons[1].getAttribute('class') ?? '').not.toContain('dashboard-icon--directional');
  });
});

describe('IconButton', () => {
  it('always has an accessible name', () => {
    render(<IconButton icon="x" label="Close" />);
    expect(screen.getByRole('button', { name: 'Close' })).toBeTruthy();
  });

  it('marks directional icons so they mirror in RTL', () => {
    const { container } = render(<IconButton icon="chevronRight" label="Next" directional />);
    expect(container.querySelector('.dashboard-icon--directional')).not.toBeNull();
  });
});

describe('Badge', () => {
  it('keeps the text as written (no forced lowercase) and applies the tone', () => {
    render(<Badge tone="danger">Overdue · USD</Badge>);
    const badge = screen.getByText('Overdue · USD');
    expect(badge.className).toContain('dashboard-status--danger');
  });
});

describe('DataState', () => {
  it('shows a loading state, never the content', () => {
    render(<DataState status="loading"><p>rows</p></DataState>);
    expect(screen.getByRole('status')).toBeTruthy();
    expect(screen.queryByText('rows')).toBeNull();
  });

  it('shows an error with Retry instead of "no records"', () => {
    const onRetry = vi.fn();
    render(<DataState status="error" subject="payments" error="Network error" onRetry={onRetry} emptyTitle="No payments" />);
    expect(screen.getByRole('alert').textContent).toContain("Couldn't load");
    expect(screen.queryByText('No payments')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('shows the empty state only when the load succeeded with no rows', () => {
    render(<DataState status="empty" emptyTitle="No payments" emptyDescription="Nothing recorded yet." />);
    expect(screen.getByText('No payments')).toBeTruthy();
  });

  it('renders the content when ready', () => {
    render(<DataState status="ready"><p>rows</p></DataState>);
    expect(screen.getByText('rows')).toBeTruthy();
  });
});

describe('Pagination', () => {
  it('shows the range and disables the ends', () => {
    const onPageChange = vi.fn();
    render(<Pagination page={1} pageSize={25} total={37} onPageChange={onPageChange} label="Leads pages" />);
    expect(screen.getByRole('navigation', { name: 'Leads pages' })).toBeTruthy();
    expect(screen.getByText('1–25 of 37')).toBeTruthy();
    expect((screen.getByRole('button', { name: /Previous/ }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: /Next/ }));
    expect(onPageChange).toHaveBeenCalledWith(2);
  });

  it('handles an empty list', () => {
    render(<Pagination page={1} pageSize={25} total={0} onPageChange={() => undefined} />);
    expect(screen.getByText('0–0 of 0')).toBeTruthy();
  });
});

describe('MetricCard', () => {
  it('passes the data attributes through for the KPI contract', () => {
    const { container } = render(<MetricCard label="Paid" value={4} dataAttributes={{ 'data-kpi': 'PAY_PAID', 'data-state': 'ready' }} />);
    expect(container.querySelector('[data-kpi="PAY_PAID"][data-state="ready"]')).not.toBeNull();
  });
});

describe('PageHeader', () => {
  it('renders one h1 and omits empty optional parts', () => {
    const { container } = render(<PageHeader title="Payments" />);
    expect(container.querySelectorAll('h1')).toHaveLength(1);
    expect(container.querySelector('.dashboard-eyebrow')).toBeNull();
    expect(container.querySelector('p')).toBeNull();
  });

  it('works in Arabic', () => {
    arabic(<PageHeader title="Payments" subtitle="Review package status, payment collection, invoices, and next due dates." />);
    expect(screen.getByRole('heading', { level: 1 }).textContent).not.toBe('Payments');
  });
});
