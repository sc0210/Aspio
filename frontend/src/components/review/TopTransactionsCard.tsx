'use client';

import Link from 'next/link';
import { useTranslation } from 'react-i18next';
import { Card } from '@/components/ui/Card';
import { usePrivacy } from '@/contexts/PrivacyContext';
import { formatCurrency } from '@/utils/formatters';
import { useReviewTopTransactions, type ReviewTopRow } from '@/hooks/useReviewTopTransactions';
import { transactionsHref, type MonthRange } from '@/lib/review';
import { categoryLabel } from '@/lib/transactions/categoryLabel';
import { editHrefFor } from '@/lib/transactions/returnTo';

const TAG_FALLBACK: Record<NonNullable<ReviewTopRow['tag']>, string> = {
    transfer: 'Transfer',
    passThrough: 'Not mine',
    holding: 'Investment',
};

interface Props {
    range: MonthRange;
    kind: 'expense' | 'income';
}

/**
 * The month's five biggest single expenses or incomes — the rows behind "Where
 * it went" and "Where it came from". A category total says Shopping was high;
 * this says it was one pair of shoes. Both cards share one request.
 */
export function TopTransactionsCard({ range, kind }: Props) {
    const { t, i18n } = useTranslation('common');
    const { maskValue } = usePrivacy();
    const { data, isLoading, isError } = useReviewTopTransactions(range);
    const rows = kind === 'expense' ? data?.expenses : data?.income;
    // Editing a row comes back to this month's list, not to whatever month it is now.
    const listHref = transactionsHref(range, { type: kind });
    const tagLabel = (tag: NonNullable<ReviewTopRow['tag']>) =>
        tag === 'passThrough'
            ? t('transactions:passThrough.badge', TAG_FALLBACK.passThrough)
            : t(`review.rowTag.${tag}`, TAG_FALLBACK[tag]);

    const day = (date: string) => {
        const [y, m, d] = date.split('-').map(Number);
        return new Date(y, m - 1, d).toLocaleDateString(i18n.language, { month: 'short', day: 'numeric' });
    };

    return (
        <Card as="section">
            <div className="flex items-center justify-between gap-2">
                <h2 className="text-base font-semibold text-gray-900 dark:text-white">
                    {kind === 'expense'
                        ? t('review.topExpenses.title', 'Biggest expenses')
                        : t('review.topIncome.title', 'Biggest income')}
                </h2>
                <Link href={listHref} className="inline-block py-3.5 -my-3.5 sm:py-1 sm:-my-1 text-xs font-medium text-prosperity-700 dark:text-prosperity-400 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-prosperity-500 rounded">
                    {t('review.allTransactions', 'All transactions')}
                </Link>
            </div>

            {isLoading ? (
                <div className="mt-4 space-y-2" aria-hidden="true">
                    {[0, 1, 2].map((i) => <div key={i} className="h-6 rounded bg-gray-100 dark:bg-gray-800 animate-pulse" />)}
                </div>
            ) : isError ? (
                <p className="mt-3 text-sm text-gray-500 dark:text-gray-400">
                    {kind === 'expense'
                        ? t('review.topExpenses.unavailable', "The month's expenses couldn't be loaded just now.")
                        : t('review.topIncome.unavailable', "The month's income couldn't be loaded just now.")}
                </p>
            ) : !rows || rows.length === 0 ? (
                <p className="mt-3 text-sm text-gray-500 dark:text-gray-400">
                    {kind === 'expense'
                        ? t('review.noSpending', 'No spending recorded in this month.')
                        : t('review.noIncome', 'No income recorded in this month.')}
                </p>
            ) : (
                <ol className="mt-3 divide-y divide-gray-100 dark:divide-gray-800">
                    {rows.map((e, i) => (
                        <li key={e.id} className="flex items-center gap-3 py-2.5">
                            <span className="w-4 text-xs tabular-nums text-gray-500 dark:text-gray-400">{i + 1}</span>
                            <div className="min-w-0 flex-1">
                                <Link
                                    href={editHrefFor(e.id, listHref)}
                                    className="block text-sm font-medium text-gray-900 dark:text-white truncate hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 rounded"
                                >
                                    {e.description || categoryLabel(e.category, t)}
                                </Link>
                                <p className="text-xs text-gray-500 dark:text-gray-400 truncate">
                                    {categoryLabel(e.category, t)} · {day(e.date)}
                                    {e.tag && (
                                        <span className="ml-1.5 inline-block rounded px-1.5 py-px bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-300">
                                            {tagLabel(e.tag)}
                                        </span>
                                    )}
                                </p>
                            </div>
                            <span className="shrink-0 text-sm font-semibold tabular-nums text-gray-900 dark:text-white">
                                {maskValue(formatCurrency(e.amount, e.currency, { precision: 0 }))}
                            </span>
                        </li>
                    ))}
                </ol>
            )}
        </Card>
    );
}
