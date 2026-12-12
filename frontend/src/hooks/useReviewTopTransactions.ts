'use client';

import { useQuery } from '@tanstack/react-query';
import { useAppMode } from './useAppMode';
import { QUERY_KEYS } from './useDataSynchronization';
import { transactionService } from '@/services/transactionService';
import type { Transaction } from '@/shared/types';
import { localDateString } from '@/utils/formatters';
import { isPassThrough, isWalletTransfer } from '@/utils/expenseGroups';
import { demoReviewTopTransactionsForMonth } from '@/data/demoReview';
import type { MonthRange } from '@/lib/review';

/** One row as the review's top-five cards show it. */
export interface ReviewTopRow {
    id: string;
    description: string;
    category: string;
    /** Positive, in the row's own currency. */
    amount: number;
    currency: string;
    /** YYYY-MM-DD. */
    date: string;
    /**
     * Money that moved a wallet without being spending or earning: one leg of
     * a transfer, money that wasn't the user's, or a holding's buy or sale.
     * The lists count these rows; the tag says why one tops the month.
     */
    tag?: 'transfer' | 'passThrough' | 'holding';
}

export interface ReviewTopTransactions {
    expenses: ReviewTopRow[];
    income: ReviewTopRow[];
}

const STALE_TIME = 5 * 60 * 1000;

const toRow = (t: Transaction): ReviewTopRow => ({
    id: t.id,
    description: t.description,
    category: t.category,
    amount: Math.abs(Number(t.amount) || 0),
    currency: t.currency,
    // A Date here is a local calendar day; toISOString would shift it to UTC.
    date: typeof t.date === 'string' ? t.date.slice(0, 10) : localDateString(t.date),
    tag: isWalletTransfer(t) ? 'transfer' : isPassThrough(t) ? 'passThrough' : t.holdingId ? 'holding' : undefined,
});

/**
 * The month's five biggest single expenses and five biggest single incomes, from
 * one stats request. The server takes the 20 largest by raw amount and re-ranks
 * those by TWD value — exact unless 20+ rows in a high-numbered currency (JPY,
 * KRW) crowd out a bigger TWD one.
 *
 * Every row counts, transfers between wallets and pass-through money included:
 * each one moved money in or out of a wallet, the totals on this page count
 * them, and the lists show where the money actually went and came from.
 */
export function useReviewTopTransactions(range: MonthRange) {
    const { isDemo, isAuthenticated, user } = useAppMode();
    const identity = isDemo ? 'demo' : user?.id ?? 'anonymous';

    return useQuery({
        queryKey: [QUERY_KEYS.REVIEW_TOP_TRANSACTIONS, identity, range.key, range.to],
        queryFn: async (): Promise<ReviewTopTransactions> => {
            if (isDemo) return demoReviewTopTransactionsForMonth(range);
            const [y, m, d] = range.from.split('-').map(Number);
            const [y2, m2, d2] = range.to.split('-').map(Number);
            const res = await transactionService.getPageStats({
                dateRange: { start: new Date(y, m - 1, d), end: new Date(y2, m2 - 1, d2) },
            });
            if (!res.success || !res.data) throw new Error(res.message || 'top transactions unavailable');
            return { expenses: res.data.topExpenses.map(toRow), income: res.data.topIncome.map(toRow) };
        },
        enabled: (isDemo || isAuthenticated) && range.days > 0,
        staleTime: STALE_TIME,
        retry: false,
    });
}
