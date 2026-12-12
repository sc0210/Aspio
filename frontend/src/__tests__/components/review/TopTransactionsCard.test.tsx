/** The month's biggest single expenses and incomes: ranked rows, masked money, honest empty/error states. */
import React from 'react';
import { render, screen } from '@testing-library/react';
import { TopTransactionsCard } from '@/components/review/TopTransactionsCard';
import { monthRange } from '@/lib/review';

const mockState: { data?: { expenses: unknown[]; income: unknown[] }; isLoading: boolean; isError: boolean } = { isLoading: false, isError: false };
jest.mock('@/hooks/useReviewTopTransactions', () => ({ useReviewTopTransactions: () => mockState }));
const mockVisible = { value: true };
jest.mock('@/contexts/PrivacyContext', () => ({
  usePrivacy: () => ({ maskValue: (v: string) => (mockVisible.value ? v : '••••') }),
}));
jest.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => {} },
  useTranslation: () => ({
    t: (k: string, f?: string | { defaultValue?: string }) => (typeof f === 'string' ? f : f?.defaultValue ?? k),
    i18n: { language: 'en' },
  }),
}));

const range = monthRange('2026-09', new Date(2026, 9, 20));
const rows = [
  { id: 'a', description: 'Rent', category: 'Housing', amount: 20_000, currency: 'TWD', date: '2026-09-03' },
  { id: 'b', description: '', category: 'Travel', amount: 300, currency: 'USD', date: '2026-09-14' },
];
const incomeRows = [
  { id: 'c', description: 'September pay', category: 'Salary', amount: 68_000, currency: 'TWD', date: '2026-09-05' },
  { id: 'd', description: 'To emergency fund', category: 'Transfer', amount: 10_000, currency: 'TWD', date: '2026-09-06', tag: 'transfer' },
];

beforeEach(() => {
  mockVisible.value = true;
  Object.assign(mockState, { data: { expenses: rows, income: incomeRows }, isLoading: false, isError: false });
});

it('lists the rows in order, each in its own currency, falling back to the category name', () => {
  render(<TopTransactionsCard range={range} kind="expense" />);
  const items = screen.getAllByRole('listitem').map((li) => li.textContent);
  expect(items[0]).toMatch(/Rent.*Housing.*Sep 3.*20,000/);
  expect(items[1]).toMatch(/Travel.*\$300|Travel.*300/);
});

it('masks amounts in privacy mode', () => {
  mockVisible.value = false;
  render(<TopTransactionsCard range={range} kind="expense" />);
  expect(screen.queryByText(/20,000/)).not.toBeInTheDocument();
  expect(screen.getAllByText('••••')).toHaveLength(2);
});

it('says when it failed rather than showing an empty month', () => {
  Object.assign(mockState, { data: undefined, isError: true });
  render(<TopTransactionsCard range={range} kind="expense" />);
  expect(screen.getByText(/couldn't be loaded/)).toBeInTheDocument();
  expect(screen.queryByText(/No spending recorded/)).not.toBeInTheDocument();
});

it('lists the income side, transfers into a wallet included', () => {
  render(<TopTransactionsCard range={range} kind="income" />);
  expect(screen.getByText('Biggest income')).toBeInTheDocument();
  const items = screen.getAllByRole('listitem').map((li) => li.textContent);
  expect(items[0]).toMatch(/September pay.*Salary.*68,000/);
  expect(items[1]).toMatch(/To emergency fund.*Transfer.*10,000/);
});

it('opens the reviewed month, not this one, and says why a transfer tops the list', () => {
  render(<TopTransactionsCard range={range} kind="income" />);
  const month = '/transactions?range=custom&from=2026-09-01&to=2026-09-30&type=income';
  expect(screen.getByRole('link', { name: 'All transactions' })).toHaveAttribute('href', month);
  // A row opens its edit page, which comes back to that same month.
  expect(screen.getByRole('link', { name: 'September pay' })).toHaveAttribute(
    'href',
    `/transactions/edit/c?returnTo=${encodeURIComponent(month)}`,
  );
  const [, transfer] = screen.getAllByRole('listitem');
  expect(transfer).toHaveTextContent('Transfer · Sep 6Transfer');
});

it('says so when the month has no income', () => {
  Object.assign(mockState, { data: { expenses: rows, income: [] } });
  render(<TopTransactionsCard range={range} kind="income" />);
  expect(screen.getByText('No income recorded in this month.')).toBeInTheDocument();
});

it('demo rows sit inside the month on screen, none after its last elapsed day', () => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { demoReviewTopTransactions } = require('@/data/demoReview') as typeof import('@/data/demoReview');
  const running = demoReviewTopTransactions({ key: '2026-10', days: 8 });
  for (const r of [...running.expenses, ...running.income]) expect(r.date).toMatch(/^2026-10-0[1-8]$/);
  expect(demoReviewTopTransactions({ key: '2026-09', days: 30 }).expenses.map((r) => r.date)).toContain('2026-09-21');
});
