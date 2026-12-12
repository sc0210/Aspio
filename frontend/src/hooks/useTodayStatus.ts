'use client';

import { useQuery } from '@tanstack/react-query';
import { useAppMode } from '@/hooks/useAppMode';
import { QUERY_KEYS } from '@/hooks/useDataSynchronization';
import { useLoans } from '@/hooks/useLoans';
import { ApiError, apiClient } from '@/lib/api-client';
import { SOON_DAYS, dailyAllowance, daysToDueDay, paceVsLastMonth, todayWindows } from '@/lib/dashboard/today';
import { rebalancingService } from '@/services/rebalancingService';
import { recurringService } from '@/services/recurringService';
import { reportsService } from '@/services/reportsService';
import { transactionService } from '@/services/transactionService';

/** A refusal that means "nothing here": 403 on a premium feature, 404 with no portfolio. */
const noneOn = (...codes: number[]) => <T,>(fallback: T) => (err: unknown): T => {
    if (err instanceof ApiError && codes.includes(err.status)) return fallback;
    throw err;
};

/**
 * Everything the home page's 今天 and 待處理 cards read. Signed in only: demo
 * mode has no ledger behind it (the cards are not shown there).
 */
export function useTodayStatus() {
    const { isAuthenticated, isDemo, user } = useAppMode();
    const enabled = isAuthenticated && !isDemo;
    const w = todayWindows();
    const key = [QUERY_KEYS.TODAY_STATUS, user?.id] as const;
    const common = { enabled, staleTime: 5 * 60 * 1000, retry: false } as const;

    const trends = useQuery({
        queryKey: [...key, 'trends', w.trendsFrom, w.today],
        queryFn: () => reportsService.getMonthlyTrends({ dateFrom: w.trendsFrom, dateTo: w.today }).then((r) => r.data ?? []),
        ...common,
    });
    const lastMonth = useQuery({
        queryKey: [...key, 'last-month', w.lastMonthTo],
        queryFn: () => reportsService.getSpendingReport({ dateFrom: w.lastMonthFrom, dateTo: w.lastMonthTo })
            .then((r) => Number(r.data?.livingExpenses) || 0),
        ...common,
    });
    const streak = useQuery({
        queryKey: [...key, 'streak', w.today],
        queryFn: () => transactionService.getLoggingStreak(),
        ...common,
    });
    const splits = useQuery({
        queryKey: [...key, 'splits'],
        // Splits are a premium feature: a free account's 403 means none waiting.
        queryFn: () => Promise.all([apiClient.listSplits(), apiClient.listSettlements()]).then(([s, p]) => {
            const asked = (s.data ?? []).filter((x) =>
                (x.status === 'proposed' && !x.created_by_me)
                || (x.status === 'active' && x.pending_amendment && !x.pending_amendment.proposed_by_me)).length;
            return asked + (p.data ?? []).filter((x) => x.status === 'proposed' && !x.created_by_me).length;
        }).catch(noneOn(403)(0)),
        ...common,
    });
    const goals = useQuery({
        queryKey: [...key, 'goals-behind'],
        queryFn: () => reportsService.getGoalsReport({}).then((r) => (r.data?.goalProgress ?? []).filter((g) => !g.onTrack).length),
        ...common,
    });
    const rebalance = useQuery({
        queryKey: [...key, 'rebalance'],
        queryFn: () => rebalancingService.getRebalancingDashboard()
            .then((d) => (d.requiresRebalancing ? d.largestDeviation : null))
            .catch(noneOn(404)(null)),
        ...common,
    });
    // Its own window, not useDueBills: that stops at the end of this month, so
    // on the 28th a bill due on the 2nd would be missed.
    const bills = useQuery({
        queryKey: [...key, 'bills', w.soon],
        queryFn: () => recurringService.dueBills(w.soon),
        ...common,
    });
    const loans = useLoans();

    const allowance = trends.data ? dailyAllowance(trends.data, w.monthKey, w.daysLeft) : undefined;
    return {
        enabled,
        allowance,
        pace: allowance && lastMonth.data !== undefined ? paceVsLastMonth(allowance.spent, lastMonth.data) : null,
        spendingFailed: trends.isError,
        streak: streak.data,
        waiting: {
            splits: splits.data ?? 0,
            bills: bills.data ?? [],
            loans: loans.loans
                .filter((l) => l.status === 'active' && Number(l.current_balance) > 0)
                .map((l) => ({ id: l.id, name: l.name, amount: Number(l.minimum_payment) || 0, days: daysToDueDay(l.payment_due_day) }))
                .filter((l) => l.days <= SOON_DAYS)
                .sort((a, b) => a.days - b.days),
            goalsBehind: goals.data ?? 0,
            rebalance: rebalance.data ?? null,
        },
        waitingLoading: [splits, goals, rebalance, bills].some((q) => q.isPending && q.fetchStatus !== 'idle') || loans.isLoading,
        // Some source failed: the card must not say "nothing waiting".
        waitingFailed: [splits, goals, rebalance, bills].some((q) => q.isError) || loans.isError,
    };
}
