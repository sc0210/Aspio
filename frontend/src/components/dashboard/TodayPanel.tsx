'use client';

import Link from 'next/link';
import { useTranslation } from 'react-i18next';
import { CheckCircleIcon, ChevronRightIcon, FireIcon } from '@heroicons/react/24/outline';
import { Card } from '@/components/ui/Card';
import { usePrivacy } from '@/contexts/PrivacyContext';
import { useTodayStatus } from '@/hooks/useTodayStatus';
import { cn } from '@/utils/cn';
import { formatCurrency, formatTWDCompact } from '@/utils/formatters';

const ROW = 'flex items-center gap-2 min-h-[44px] -mx-2 px-2 rounded-xl text-sm font-semibold text-gray-800 dark:text-gray-100 hover:bg-gray-50 dark:hover:bg-gray-700/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400';
const MUTED = 'text-xs font-semibold text-gray-500 dark:text-gray-400';

/**
 * The home page's reason to open it today: what can still be spent today, the
 * pace against last month, the logging streak, and what is waiting on you.
 * Signed in only; renders nothing in demo mode.
 */
export function TodayPanel() {
    const { t } = useTranslation('dashboard');
    const { isValueVisible } = usePrivacy();
    const s = useTodayStatus();
    if (!s.enabled) return null;

    const money = (n: number) => (isValueVisible ? formatTWDCompact(n) : '•••');
    const a = s.allowance;
    const w = s.waiting;
    const loading = s.waitingLoading;
    const rows: { key: string; href: string; text: string; sub?: string }[] = [
        ...(w.splits > 0 ? [{ key: 'splits', href: '/savings?tab=splits', text: t('today.waiting.splits', { count: w.splits }) }] : []),
        ...w.loans.map((l) => ({
            key: `loan-${l.id}`, href: '/loans',
            text: t('today.waiting.loan', { name: l.name, amount: isValueVisible ? formatCurrency(l.amount, l.currency, { compact: true }) : '•••' }),
            sub: l.days === 0 ? t('today.dueToday') : t('today.dueIn', { count: l.days }),
        })),
        ...(w.bills.length > 0 ? [{ key: 'bills', href: '/transactions/recurring', text: t('today.waiting.bills', { count: w.bills.length }) }] : []),
        ...(w.goalsBehind > 0 ? [{ key: 'goals', href: '/goals', text: t('today.waiting.goals', { count: w.goalsBehind }) }] : []),
        ...(w.rebalance != null ? [{ key: 'rebalance', href: '/rebalancing', text: t('today.waiting.rebalance', { pts: w.rebalance.toFixed(1) }) }] : []),
    ];

    return (
        <section className="grid gap-2.5 md:grid-cols-2 md:gap-4 items-start" aria-label={t('today.title')}>
            <Card padding="none" shadow="none" className="px-4 py-3.5">
                <div className="flex items-start justify-between gap-2">
                    <p className="text-[12.5px] font-bold text-gray-500 dark:text-gray-400">{t('today.canSpend')}</p>
                    {s.streak && (s.streak.logged_today ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-warning-50 dark:bg-warning-900/30 px-2 py-0.5 text-xs font-bold text-warning-700 dark:text-warning-300">
                            <FireIcon className="w-3.5 h-3.5" aria-hidden="true" />
                            {t('today.streak', { count: s.streak.current_streak })}
                        </span>
                    ) : (
                        <Link href="/transactions/add" className="-my-2 inline-flex items-center min-h-[44px] gap-1 text-xs font-bold text-primary-700 dark:text-primary-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400 rounded-lg">
                            <FireIcon className="w-3.5 h-3.5" aria-hidden="true" />
                            {s.streak.current_streak > 0
                                ? t('today.keepStreak', { count: s.streak.current_streak })
                                : t('today.startStreak')}
                        </Link>
                    ))}
                </div>
                {a === undefined ? (
                    <p className={cn('mt-2', MUTED)}>{s.spendingFailed ? t('today.loadFailed') : t('today.loading')}</p>
                ) : a === null ? (
                    <p className={cn('mt-2', MUTED)}>{t('today.needAMonth')}</p>
                ) : (<>
                    <p className={cn('mt-1 text-[22px] font-extrabold tracking-tight tabular-nums',
                        a.left > 0 ? 'text-gray-900 dark:text-white' : 'text-error-600 dark:text-error-400')}>
                        {a.left > 0
                            ? <>{money(a.perDay)}<span className="ml-1 text-sm font-bold text-gray-500 dark:text-gray-400">{t('today.perDay')}</span></>
                            : t('today.overBy', { amount: money(-a.left) })}
                    </p>
                    <p className={MUTED}>
                        {t('today.basis', { usual: money(a.usual), spent: money(a.spent), count: a.daysLeft })}
                        {a.committed > 0 && <> · {t('today.committed', { amount: money(a.committed) })}</>}
                    </p>
                    {s.pace != null && Math.abs(s.pace) >= 0.005 && (
                        <p className={cn('mt-1.5 text-xs font-bold', s.pace < 0 ? 'text-success-700 dark:text-success-400' : 'text-error-600 dark:text-error-400')}>
                            {t(s.pace < 0 ? 'today.lessThanLastMonth' : 'today.moreThanLastMonth', { pct: Math.round(Math.abs(s.pace) * 100) })}
                        </p>
                    )}
                </>)}
            </Card>

            <Card padding="none" shadow="none" className="px-4 py-3">
                <p className="text-[12.5px] font-bold text-gray-500 dark:text-gray-400">{t('today.waiting.title')}</p>
                {rows.length > 0 && (
                    <ul className="mt-1">
                        {rows.map((r) => (
                            <li key={r.key}>
                                <Link href={r.href} className={ROW}>
                                    <span className="min-w-0 flex-1">{r.text}</span>
                                    {r.sub && <span className={cn('shrink-0', MUTED)}>{r.sub}</span>}
                                    <ChevronRightIcon className="w-4 h-4 shrink-0 text-gray-400" aria-hidden="true" />
                                </Link>
                            </li>
                        ))}
                    </ul>
                )}
                {s.waitingFailed ? (
                    <p className={cn('mt-1.5', MUTED)}>{t('today.waiting.someFailed')}</p>
                ) : loading ? (
                    rows.length === 0 && <p className={cn('mt-1.5', MUTED)}>{t('today.loading')}</p>
                ) : rows.length === 0 && (
                    <p className="mt-1.5 flex items-center gap-1.5 text-sm font-semibold text-success-700 dark:text-success-400">
                        <CheckCircleIcon className="w-4 h-4" aria-hidden="true" />{t('today.waiting.none')}
                    </p>
                )}
            </Card>
        </section>
    );
}
