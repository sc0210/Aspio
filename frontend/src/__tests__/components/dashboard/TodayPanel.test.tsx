/**
 * The home page's 今天 / 待處理 cards: what each state of the data shows.
 */
import React from 'react';
import { render, screen } from '@testing-library/react';
import { TodayPanel } from '@/components/dashboard/TodayPanel';
import type { useTodayStatus } from '@/hooks/useTodayStatus';

jest.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => {} },
  useTranslation: () => ({
    t: (key: string, vars?: Record<string, unknown>) => (vars ? `${key} ${JSON.stringify(vars)}` : key),
  }),
}));
jest.mock('@/contexts/PrivacyContext', () => ({ usePrivacy: () => ({ isValueVisible: true }) }));

type Status = ReturnType<typeof useTodayStatus>;
let mockStatus: Status;
jest.mock('@/hooks/useTodayStatus', () => ({ useTodayStatus: () => mockStatus }));

const NONE: Status['waiting'] = { splits: 0, bills: [], loans: [], goalsBehind: 0, rebalance: null };
const status = (over: Partial<Status> = {}): Status => ({
  enabled: true,
  allowance: { usual: 35000, spent: 15000, committed: 0, left: 20000, perDay: 1000, daysLeft: 20 },
  pace: -0.12,
  spendingFailed: false,
  streak: { current_streak: 5, logged_today: true },
  waiting: NONE,
  waitingLoading: false,
  waitingFailed: false,
  ...over,
});

it('renders nothing in demo mode', () => {
  mockStatus = status({ enabled: false });
  const { container } = render(<TodayPanel />);
  expect(container).toBeEmptyDOMElement();
});

it('shows the daily allowance, the pace and the streak', () => {
  mockStatus = status();
  render(<TodayPanel />);
  expect(screen.getByText(/NT\$1,000/)).toBeInTheDocument();
  expect(screen.getByText(/today.lessThanLastMonth .*"pct":12/)).toBeInTheDocument();
  expect(screen.getByText(/today.streak .*"count":5/)).toBeInTheDocument();
  expect(screen.getByText('today.waiting.none')).toBeInTheDocument();
});

it('past a usual month shows how far over, not a day amount', () => {
  mockStatus = status({ allowance: { usual: 10000, spent: 12000, committed: 0, left: -2000, perDay: 0, daysLeft: 5 }, pace: 0.3 });
  render(<TodayPanel />);
  expect(screen.getByText(/today.overBy .*NT\$2,000/)).toBeInTheDocument();
  expect(screen.getByText(/today.moreThanLastMonth .*"pct":30/)).toBeInTheDocument();
});

it('shows what is still to pay beside the basis, and a loan in its own currency', () => {
  mockStatus = status({
    allowance: { usual: 35000, spent: 15000, committed: 12000, left: 8000, perDay: 400, daysLeft: 20 },
    waiting: { ...NONE, loans: [{ id: 'l2', name: 'Car', currency: 'USD', amount: 500, days: 3, date: '2026-12-15', paid: false }] },
  });
  render(<TodayPanel />);
  expect(screen.getByText(/today.basis/)).toHaveTextContent(/today.committed .*NT\$1\.2萬/);
  expect(screen.getByRole('link', { name: /today.waiting.loan .*Car/ })).not.toHaveTextContent('NT$');
});

it('nudges to log when today has nothing yet', () => {
  mockStatus = status({ streak: { current_streak: 4, logged_today: false } });
  render(<TodayPanel />);
  expect(screen.getByRole('link', { name: /today.keepStreak .*"count":4/ })).toHaveAttribute('href', '/transactions/add');
});

it('lists what is waiting, each linking to where it is handled', () => {
  mockStatus = status({
    waiting: {
      splits: 2,
      bills: [{ id: 'b1' }] as Status['waiting']['bills'],
      loans: [{ id: 'l1', name: '房貸', currency: 'TWD', amount: 32000, days: 0, date: '2026-12-12', paid: false }],
      goalsBehind: 1,
      rebalance: 6.25,
    },
  });
  render(<TodayPanel />);
  const href = (re: RegExp) => screen.getByRole('link', { name: re }).getAttribute('href');
  expect(href(/today.waiting.splits/)).toBe('/savings?tab=splits');
  expect(href(/today.waiting.loan .*房貸/)).toBe('/loans');
  expect(screen.getByText('today.dueToday')).toBeInTheDocument();
  expect(href(/today.waiting.bills/)).toBe('/transactions/recurring');
  expect(href(/today.waiting.goals/)).toBe('/goals');
  expect(href(/today.waiting.rebalance .*"pts":"6.3"/)).toBe('/rebalancing');
  expect(screen.queryByText('today.waiting.none')).not.toBeInTheDocument();
});

it('never says "nothing waiting" when a source failed', () => {
  mockStatus = status({ waitingFailed: true });
  render(<TodayPanel />);
  expect(screen.queryByText('today.waiting.none')).not.toBeInTheDocument();
  expect(screen.getByText('today.waiting.someFailed')).toBeInTheDocument();
});

it('asks for a month of records before it can say what is left', () => {
  mockStatus = status({ allowance: null, pace: null });
  render(<TodayPanel />);
  expect(screen.getByText('today.needAMonth')).toBeInTheDocument();
});
