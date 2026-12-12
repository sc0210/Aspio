/**
 * useTodayStatus: what the home page's 今天 / 待處理 cards are built from, and
 * that a refusal meaning "none" (403, 404) is told apart from a failure.
 */
import React from 'react';
import { renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useAppMode } from '@/hooks/useAppMode';
import { useLoans } from '@/hooks/useLoans';
import { ApiError, apiClient } from '@/lib/api-client';
import { rebalancingService } from '@/services/rebalancingService';
import { recurringService } from '@/services/recurringService';
import { reportsService } from '@/services/reportsService';
import { transactionService } from '@/services/transactionService';
import { useTodayStatus } from '@/hooks/useTodayStatus';

jest.mock('@/hooks/useAppMode', () => ({ useAppMode: jest.fn() }));
jest.mock('@/hooks/useLoans', () => ({ useLoans: jest.fn() }));
jest.mock('@/lib/api-client', () => ({
  ...jest.requireActual('@/lib/api-client'),
  apiClient: { listSplits: jest.fn(), listSettlements: jest.fn() },
}));
jest.mock('@/services/rebalancingService', () => ({ rebalancingService: { getRebalancingDashboard: jest.fn() } }));
jest.mock('@/services/recurringService', () => ({ recurringService: { dueBills: jest.fn() } }));
jest.mock('@/services/reportsService', () => ({
  reportsService: { getMonthlyTrends: jest.fn(), getSpendingReport: jest.fn(), getGoalsReport: jest.fn() },
}));
jest.mock('@/services/transactionService', () => ({ transactionService: { getLoggingStreak: jest.fn() } }));

const api = apiClient as jest.Mocked<typeof apiClient>;
const reports = reportsService as jest.Mocked<typeof reportsService>;
const ok = <T,>(data: T) => ({ success: true, data, message: '' }) as never;

function render() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return renderHook(() => useTodayStatus(), { wrapper });
}

const loan = (id: string, dueDay: number, lastPayment: string | null) => ({
  id, name: id, status: 'active', current_balance: 100000, minimum_payment: 10000,
  payment_due_day: dueDay, currency: 'TWD', last_payment_date: lastPayment,
});

beforeEach(() => {
  jest.useFakeTimers({ now: new Date(2026, 11, 12, 9), advanceTimers: true });
  jest.clearAllMocks();
  (useAppMode as jest.Mock).mockReturnValue({ isAuthenticated: true, isDemo: false, user: { id: 'u1' } });
  (useLoans as jest.Mock).mockReturnValue({
    loans: [loan('due-soon', 15, '2026-11-15'), loan('paid', 16, '2026-12-10')], isLoading: false, isError: false,
  });
  reports.getMonthlyTrends.mockResolvedValue(ok([
    { month: '2026-11', livingExpenses: 40000 }, { month: '2026-12', livingExpenses: 10000 },
  ]));
  reports.getSpendingReport.mockResolvedValue(ok({ livingExpenses: 12500 }));
  reports.getGoalsReport.mockResolvedValue(ok({ goalProgress: [{ onTrack: false }, { onTrack: true }] }));
  (transactionService.getLoggingStreak as jest.Mock).mockResolvedValue({ current_streak: 3, logged_today: true });
  api.listSplits.mockResolvedValue(ok([
    { status: 'proposed', created_by_me: false },
    { status: 'proposed', created_by_me: true },
    { status: 'active', pending_amendment: { proposed_by_me: false } },
  ]));
  api.listSettlements.mockResolvedValue(ok([{ status: 'proposed', created_by_me: false }]));
  (rebalancingService.getRebalancingDashboard as jest.Mock).mockResolvedValue({ requiresRebalancing: true, largestDeviation: 6.4 });
  (recurringService.dueBills as jest.Mock).mockResolvedValue([
    { id: 'soon', nextOccurrence: '2026-12-14', frequency: 'monthly', interval: 1, amount: 1000, currency: 'TWD' },
    { id: 'later', nextOccurrence: '2026-12-28', frequency: 'monthly', interval: 1, amount: 500, currency: 'TWD' },
  ]);
});

afterEach(() => jest.useRealTimers());

it('builds the allowance, the pace and what is waiting', async () => {
  const { result } = render();
  await waitFor(() => expect(result.current.waitingLoading).toBe(false));
  await waitFor(() => expect(result.current.allowance).toBeDefined());
  const s = result.current;
  // 40k usual − 10k spent − (10k loan due on the 15th + 1k + 0.5k bills) over 20 days.
  expect(s.allowance).toMatchObject({ committed: 11500, left: 18500, perDay: 925 });
  expect(s.pace).toBeCloseTo(-0.2);
  expect(s.streak).toEqual({ current_streak: 3, logged_today: true });
  expect(s.waiting.splits).toBe(3); // a request, an amendment, a repayment; not your own
  expect(s.waiting.goalsBehind).toBe(1);
  expect(s.waiting.rebalance).toBe(6.4);
  expect(s.waiting.bills.map((b) => b.id)).toEqual(['soon']); // the 28th is not this week
  expect(s.waiting.loans.map((l) => l.id)).toEqual(['due-soon']); // the other is paid
  expect(s.waitingFailed).toBe(false);
  // Bills are asked for to the month's end, not just this week.
  expect(recurringService.dueBills).toHaveBeenCalledWith('2026-12-31');
});

it('reads a 403 on splits and a 404 on rebalancing as nothing waiting', async () => {
  api.listSplits.mockRejectedValue(new ApiError('premium', 403));
  (rebalancingService.getRebalancingDashboard as jest.Mock).mockRejectedValue(new ApiError('no portfolio', 404));
  const { result } = render();
  await waitFor(() => expect(result.current.waitingLoading).toBe(false));
  expect(result.current.waiting.splits).toBe(0);
  expect(result.current.waiting.rebalance).toBeNull();
  expect(result.current.waitingFailed).toBe(false);
});

it('flags a real failure, and holds the allowance back when bills fail', async () => {
  (rebalancingService.getRebalancingDashboard as jest.Mock).mockRejectedValue(new ApiError('boom', 500));
  (recurringService.dueBills as jest.Mock).mockRejectedValue(new ApiError('boom', 500));
  const { result } = render();
  await waitFor(() => expect(result.current.waitingFailed).toBe(true));
  expect(result.current.allowance).toBeUndefined();
  expect(result.current.spendingFailed).toBe(true);
});

it('asks nothing in demo mode', () => {
  (useAppMode as jest.Mock).mockReturnValue({ isAuthenticated: false, isDemo: true, user: null });
  const { result } = render();
  expect(result.current.enabled).toBe(false);
  expect(reports.getMonthlyTrends).not.toHaveBeenCalled();
});
