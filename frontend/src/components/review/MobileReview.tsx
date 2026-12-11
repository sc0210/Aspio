'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { useTranslation } from 'react-i18next';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { EmptyState } from '@/components/ui/EmptyState';
import { BiggerScreenHint } from '@/components/dashboard/BiggerScreenHint';
import { useAppMode } from '@/hooks/useAppMode';
import { useMonthReview } from '@/hooks/useMonthReview';
import { defaultReviewMonth } from '@/lib/review';
import { MonthPicker } from '@/components/review/MonthPicker';
import { ReviewHero } from '@/components/review/ReviewHero';
import { IncomeBreakdown, SpendingBreakdown } from '@/components/review/SpendingBreakdown';
import { NextMonthCard } from '@/components/review/NextMonthCard';
import { TopTransactionsCard } from '@/components/review/TopTransactionsCard';
import { MonthContextCard } from '@/components/review/MonthContextCard';
import { cn } from '@/utils/cn';
import { PageHeader } from '@/components/layout/PageHeader';

/**
 * The month on a phone (#344): the verdict and what was kept (ReviewHero), the
 * prompts for next month, then one side of the month at a time — where the money
 * went and its biggest expenses, or where it came from and its biggest income —
 * behind a two-way switch, so the page stays one short scroll rather than the
 * desktop's two columns stacked. The year around it closes the page. Wealth
 * moves and goals are the "and also" of the month; they stay on the full page.
 */
export function MobileReview() {
    const { t } = useTranslation(['common', 'dashboard']);
    const { isAuthenticated, isDemo, isLoading: authLoading } = useAppMode();
    const router = useRouter();
    const [monthKey, setMonthKey] = useState(() => defaultReviewMonth());
    const { review, context, contextLoading, contextError, isLoading, isError } = useMonthReview(monthKey);
    const [side, setSide] = useState<'expense' | 'income'>('expense');

    useEffect(() => {
        if (!authLoading && !isAuthenticated && !isDemo) router.replace('/auth/signin');
    }, [authLoading, isAuthenticated, isDemo, router]);

    const showSpinner = authLoading || ((isAuthenticated || isDemo) && isLoading);

    return (
        <DashboardLayout>
            <div className="max-w-md mx-auto space-y-4 pb-4">
                <PageHeader variant="flat" />

                <BiggerScreenHint />

                <div data-tour="rev-month"><MonthPicker range={review.range} onChange={setMonthKey} /></div>

                {showSpinner ? (
                    <div className="flex items-center justify-center py-24"><LoadingSpinner /></div>
                ) : isError ? (
                    <EmptyState
                        icon="⚠️"
                        title={t('common:review.errorTitle', "This month wouldn't load")}
                        description={t('common:review.errorBody', 'The figures for this month could not be fetched. Try again, or pick another month.')}
                    />
                ) : review.isEmpty ? (
                    <EmptyState
                        icon="📭"
                        title={t('common:review.emptyTitle', 'Nothing recorded this month')}
                        description={t('common:review.emptyBody', 'No income or spending was logged in this month, so there is nothing to review yet.')}
                        action={
                            <Link href="/transactions/add"
                                className="inline-flex items-center justify-center px-4 py-2 rounded-lg bg-prosperity-700 hover:bg-prosperity-800 text-white text-sm font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-prosperity-500">
                                {t('common:review.addTransaction', 'Add a transaction')}
                            </Link>
                        }
                    />
                ) : (
                    <>
                        <div data-tour="rev-hero"><ReviewHero review={review} /></div>
                        <NextMonthCard review={review} context={contextLoading || contextError ? undefined : context} />

                        <div data-tour="rev-breakdown" className="space-y-4">
                            <div role="group" aria-label={t('common:review.sideSwitch', 'Spending or income')} className="grid grid-cols-2 gap-1 p-1 rounded-full bg-gray-100 dark:bg-gray-800">
                                {(['expense', 'income'] as const).map((value) => (
                                    <button
                                        key={value}
                                        type="button"
                                        aria-pressed={side === value}
                                        onClick={() => setSide(value)}
                                        className={cn(
                                            'min-h-[44px] rounded-full text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400',
                                            side === value
                                                ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-white shadow-sm'
                                                : 'text-gray-600 dark:text-gray-300',
                                        )}
                                    >
                                        {value === 'expense'
                                            ? t('common:review.expenses', 'Spending')
                                            : t('common:review.income', 'Income')}
                                    </button>
                                ))}
                            </div>

                            {side === 'expense' ? (
                                <>
                                    <SpendingBreakdown review={review} />
                                    <TopTransactionsCard range={review.range} kind="expense" />
                                </>
                            ) : (
                                <>
                                    <IncomeBreakdown review={review} />
                                    <TopTransactionsCard range={review.range} kind="income" />
                                </>
                            )}
                        </div>

                        <MonthContextCard context={context} loading={contextLoading} error={contextError} />
                    </>
                )}

                <p className="text-center px-4 pt-1 text-xs font-semibold leading-relaxed text-gray-500 dark:text-gray-400">
                    {t('dashboard:mobile.fullReviewRest', 'Wealth moves & goals')}
                    <br />
                    <span className="text-primary-700 dark:text-primary-400">→ {t('dashboard:mobile.onLargerScreen', 'on tablet / desktop')}</span>
                </p>
            </div>
        </DashboardLayout>
    );
}
