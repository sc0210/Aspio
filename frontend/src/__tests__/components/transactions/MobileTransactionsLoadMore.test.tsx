/**
 * The phone list: a month at a time, filtered on the phone, and "Load more".
 *
 * The list shows the selected month's rows, read off the hero's month query and
 * narrowed by type and category without a refetch. A search looks through every
 * month on the server, where GET /transactions takes `limit` up to 200: each tap
 * once grew `limit` by 40 and sent it as is, the sixth asked for 240, got a 422,
 * and the whole list turned into an error card. Past 200 it must page through.
 */

import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MobileTransactions } from '@/components/transactions/MobileTransactions';

const TOTAL = 300;
const rows = Array.from({ length: TOTAL }, (_, i) => ({
  id: `t${i}`,
  description: `row ${i}`,
  amount: 100,
  currency: 'TWD',
  type: i % 3 === 0 ? 'income' : 'expense',
  category: i % 2 === 0 ? 'Food' : 'Housing',
  walletType: 'life',
  date: new Date(Date.UTC(2026, 10, 20) - (i % 20) * 86_400_000).toISOString().slice(0, 10),
}));

type Options = { limit?: number; fetchAll?: boolean; dateRange?: unknown; search?: string; enabled?: boolean };
let mockMonthRows: typeof rows = rows;
const mockUseTransactions = jest.fn((options: Options = {}) => {
  if (options.dateRange) return { transactions: mockMonthRows, isLoading: false, isFetching: false };
  if (options.limit !== undefined && options.limit > 200) throw new Error(`limit ${options.limit} is a 422`);
  const transactions = options.fetchAll ? rows : rows.slice(0, options.limit ?? 20);
  return { transactions, isLoading: false, isFetching: false };
});
let mockParams = new URLSearchParams();
const mockReplace = jest.fn();
// One router for the page's lifetime, as Next's useRouter returns.
const mockRouter = { replace: (...args: unknown[]) => mockReplace(...args), push: jest.fn() };
jest.mock('next/navigation', () => ({
  useRouter: () => mockRouter,
  useSearchParams: () => mockParams,
  usePathname: () => '/transactions',
}));
jest.mock('@/hooks/useTransactions', () => ({
  useTransactions: (o: Options) => mockUseTransactions(o),
}));
// The search box's debounce is not what this is about.
jest.mock('@/hooks/useDebounce', () => ({ useDebounce: (v: unknown) => v }));
jest.mock('@/hooks/useAdmin', () => ({ useIsAdmin: () => ({ isAdmin: false }) }));
jest.mock('@/contexts/DemoContext', () => ({ useDemo: () => ({ isDemoMode: false }) }));
jest.mock('@/contexts/PrivacyContext', () => ({ usePrivacy: () => ({ isValueVisible: true }) }));
jest.mock('@/components/dashboard/BiggerScreenHint', () => ({ BiggerScreenHint: () => null }));
jest.mock('@/components/transactions/DueBillsBanner', () => ({ DueBillsBanner: () => null }));
jest.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => {} },
  useTranslation: () => ({
    t: (k: string, d?: unknown) => (typeof d === 'string' ? d : (d as { defaultValue?: string })?.defaultValue ?? k),
    i18n: { language: 'en' },
  }),
}));

const renderList = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } })}>
      <MobileTransactions />
    </QueryClientProvider>,
  );

const shown = () => screen.queryAllByText(/^row \d+$/).length;

beforeEach(() => {
  mockMonthRows = rows;
  mockParams = new URLSearchParams();
  mockUseTransactions.mockClear();
  mockReplace.mockClear();
});

describe('MobileTransactions from a link', () => {
  it('opens the month, type and category the link asks for, as /review sends them', () => {
    mockParams = new URLSearchParams('range=custom&from=2026-11-01&to=2026-11-30&type=expense&category=Housing');
    renderList();

    const hero = mockUseTransactions.mock.calls.map(([o]) => o).find((o) => o?.dateRange) as
      | { dateRange: { start: Date; end: Date } }
      | undefined;
    expect(hero?.dateRange.start).toEqual(new Date(2026, 10, 1));
    expect(hero?.dateRange.end).toEqual(new Date(2026, 10, 30));
    expect(screen.getByRole('button', { name: 'Expense', pressed: true })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Stop filtering by {{category}}' })).toBeInTheDocument();
  });

  it('follows a bare /transactions from the nav, back to this month and no filters', () => {
    mockParams = new URLSearchParams('range=custom&from=2026-08-01&to=2026-08-31&type=expense');
    const { rerender } = renderList();
    expect(screen.getByRole('button', { name: 'Expense', pressed: true })).toBeInTheDocument();
    mockReplace.mockClear();

    mockParams = new URLSearchParams();
    rerender(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, enabled: false } } })}>
        <MobileTransactions />
      </QueryClientProvider>,
    );

    expect(screen.getByRole('button', { name: 'All', pressed: true })).toBeInTheDocument();
    // …and does not write the August view back over it.
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('writes a month change to the URL, so an edit comes back to it', () => {
    renderList();
    fireEvent.click(screen.getByRole('button', { name: 'Previous month' }));

    const last = mockReplace.mock.calls.at(-1)?.[0] as string;
    expect(last).toMatch(/^\/transactions\?range=custom&from=\d{4}-\d{2}-01&to=\d{4}-\d{2}-\d{2}$/);
  });
});

describe('MobileTransactions month list', () => {
  it('shows the month 40 rows at a time, without asking the server again', () => {
    renderList();
    expect(shown()).toBe(40);

    for (let i = 0; i < 7; i++) fireEvent.click(screen.getByRole('button', { name: 'Load more' }));

    expect(shown()).toBe(TOTAL);
    expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
    // Only the month query runs; the search query stays switched off.
    const listCalls = mockUseTransactions.mock.calls.map(([o]) => o).filter((o) => !o?.dateRange);
    expect(listCalls.every((o) => o?.enabled === false)).toBe(true);
  });

  it('narrows to a category from the "where it went" card, on the phone', () => {
    renderList();

    fireEvent.click(screen.getByRole('button', { name: /Housing/, pressed: false }));

    // Housing rows are the odd ones; the type filter follows to expenses.
    expect(screen.getByRole('button', { name: 'Expense', pressed: true })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Stop filtering by {{category}}' })).toBeInTheDocument();
    const rowsShown = screen.getAllByText(/^row \d+$/).map((el) => Number(el.textContent!.split(' ')[1]));
    expect(rowsShown.length).toBeGreaterThan(0);
    expect(rowsShown.every((i) => i % 2 === 1 && i % 3 !== 0)).toBe(true);
  });

  it('asks for the whole month for the hero, not the default first page', () => {
    renderList();
    const hero = mockUseTransactions.mock.calls.map(([o]) => o).find((o) => o?.dateRange);
    expect(hero).toMatchObject({ fetchAll: true });
  });
});

describe('MobileTransactions search', () => {
  it('searches every month, paging past the 200 the backend allows', () => {
    mockMonthRows = [];
    renderList();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'row' } });
    expect(shown()).toBe(40);

    for (let i = 0; i < 6; i++) fireEvent.click(screen.getByRole('button', { name: 'Load more' }));

    expect(shown()).toBe(280);
    const searchCalls = mockUseTransactions.mock.calls.map(([o]) => o).filter((o) => o?.search === 'row');
    expect(searchCalls.every((o) => o?.enabled === true && o?.dateRange === undefined)).toBe(true);
    expect(searchCalls.some((o) => o?.fetchAll)).toBe(true);
    expect(searchCalls.every((o) => o?.limit === undefined || o.limit <= 200)).toBe(true);

    // Two more taps reach the end; then there is nothing left to offer.
    fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
    expect(shown()).toBe(TOTAL);
    expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
  });
});
