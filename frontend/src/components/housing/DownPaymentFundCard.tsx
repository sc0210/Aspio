'use client';

/**
 * 買房基金進度: what your house-down-payment goal(s) hold against the cash this
 * house needs at purchase, and whether your monthly saving gets the rest there
 * by the goal's date. "Holds" is the goal card's own figure: cash reserved for
 * it plus the holdings it bought, at market value. With no such goal yet, it
 * offers one, sized to this house.
 */
import Link from 'next/link';
import { useTranslation } from 'react-i18next';
import { BanknotesIcon } from '@heroicons/react/24/outline';
import { Card } from '@/components/ui/Card';
import { QueryErrorCard } from '@/components/ui/QueryErrorCard';
import { usePrivacy } from '@/contexts/PrivacyContext';
import { useGoals, type Goal } from '@/hooks/useGoals';
import { isRetirementGoal } from '@/utils/goalMatchers';
import { daysUntilTarget, goalProgressAmount } from '@/lib/goals/goalMoney';
import { fundProgress } from '@/lib/housing/downPaymentFund';
import type { LoanTerms } from '@/lib/housing/buyVsRent';
import { cn } from '@/utils/cn';
import { useWanAmount } from './MoneyFields';

/** Money a goal still holds: reserved cash plus its holdings at market value. */
const held = (g: Goal) => (Number(g.reservedAmount) || 0) + (Number(g.investedAmount) || 0);

interface Props {
    housePrice: number;
    terms: Pick<LoanTerms, 'downPaymentPct' | 'buyingCostPct'>;
    /** Income − spending a month, from the page's trailing averages. */
    monthlySaving: number;
}

export function DownPaymentFundCard({ housePrice, terms, monthlySaving }: Props) {
    const { t } = useTranslation('common');
    const { isValueVisible } = usePrivacy();
    const wan = useWanAmount();
    const money = (v: number) => (isValueVisible ? wan(v).replace(' ', ' ') : '•••');
    const { data, isPlaceholderData, isError, refetch } = useGoals();

    if (isError) return <QueryErrorCard onRetry={() => refetch()} title={t('housing.fund.title', 'House fund')} />;
    // Until goals arrive, say nothing: an empty list would read as "no fund yet".
    if (isPlaceholderData) return null;

    const cashNeeded = Math.round((housePrice * (terms.downPaymentPct + terms.buyingCostPct)) / 100);
    if (!(cashNeeded > 0)) return null; // no price on the page yet: nothing to measure against
    // A completed goal still counts while it holds money: reaching its target
    // completes it, with the cash still reserved. A renamed retirement goal is
    // retirement everywhere else, so not here either. TWD only: the amounts are
    // compared with a TWD price as they stand.
    const goals = (data ?? []).filter((g) => g.category === 'house_down_payment' && !isRetirementGoal(g)
        && (g.currency || 'TWD').toUpperCase() === 'TWD'
        && (g.status === 'active' || g.status === 'paused' || (g.status === 'completed' && held(g) > 0)));
    const createHref = `/goals?create=house:${cashNeeded}`;
    const title = (
        <h3 className="flex items-center gap-1.5 text-sm font-semibold text-gray-700 dark:text-gray-300">
            <BanknotesIcon className="w-4 h-4 shrink-0 text-primary-700 dark:text-primary-400" />
            {t('housing.fund.title', 'House fund')}
        </h3>
    );

    if (goals.length === 0) {
        return (
            <Card padding="md">
                {title}
                <p className="mt-2 text-sm text-gray-700 dark:text-gray-300">
                    {t('housing.fund.none', { cash: money(cashNeeded), defaultValue: 'No house fund goal yet. This house needs {{cash}} in cash; a goal tracks how much of it you have set aside.' })}
                </p>
                <Link href={createHref}
                    className="mt-3 inline-flex min-h-[44px] items-center rounded-lg bg-primary-600 px-4 text-sm font-semibold text-white hover:bg-primary-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400">
                    {t('housing.fund.create', 'Start a house fund')}
                </Link>
            </Card>
        );
    }

    // A completed goal's spent cash is gone: count what it still holds.
    const fund = goals.reduce((s, g) => s + (g.status === 'completed' ? held(g) : goalProgressAmount(g)), 0);
    const target = goals.reduce((s, g) => s + (Number(g.targetAmount) || 0), 0);
    // The earliest active date is the one the money has to be ready by.
    const dated = goals.filter((g) => g.status === 'active' && g.targetDate)
        .sort((a, b) => String(a.targetDate).localeCompare(String(b.targetDate)));
    const targetDate = dated[0]?.targetDate;
    // Calendar days, as the goals page counts them: the target day itself is not overdue.
    const months = targetDate ? daysUntilTarget(targetDate) / 30.44 : null;
    const p = fundProgress({ fund, cashNeeded, months, monthlySaving });
    const when = (m: number) => m <= 12
        ? t('housing.fund.months', { n: Math.max(1, Math.ceil(m)), defaultValue: '{{n}} months' })
        : t('housing.fund.years', { n: (m / 12).toFixed(1), defaultValue: '{{n}} years' });

    return (
        <Card padding="md">
            {title}
            <div className="mt-2 flex items-baseline gap-2">
                <span className="text-3xl font-extrabold tabular-nums text-gray-900 dark:text-white">{Math.floor(p.pct)}%</span>
                <span className="text-sm text-gray-600 dark:text-gray-400">{t('housing.fund.rate', 'of the cash this house needs')}</span>
            </div>
            <div role="progressbar" aria-label={t('housing.fund.rateLabel', 'Down payment saved')}
                aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.floor(p.pct)}
                className="mt-2 h-2.5 rounded-full bg-gray-100 dark:bg-gray-700 overflow-hidden">
                <div className={cn('h-full rounded-full', p.reached ? 'bg-success-500' : 'bg-prosperity-500')} style={{ width: `${p.pct}%` }} />
            </div>
            <p className="mt-2 text-sm text-gray-700 dark:text-gray-300 tabular-nums">
                {t('housing.fund.held', {
                    fund: money(fund), cash: money(cashNeeded), down: terms.downPaymentPct, costs: terms.buyingCostPct,
                    defaultValue: 'Set aside {{fund}} of {{cash}} ({{down}}% down + {{costs}}% costs)',
                })}
            </p>

            <p className={cn('mt-3 rounded-lg px-3 py-2 text-sm font-medium',
                p.reached || p.onPace ? 'bg-prosperity-50 text-prosperity-800 dark:bg-prosperity-900/20 dark:text-prosperity-300'
                    : p.overdue || p.onPace === false ? 'bg-amber-50 text-amber-800 dark:bg-amber-900/20 dark:text-amber-300'
                        : 'bg-gray-50 text-gray-700 dark:bg-gray-900/40 dark:text-gray-300')}>
                {p.reached
                    ? t('housing.fund.reached', 'Your house fund covers the cash for this house.')
                    : p.overdue
                        ? t('housing.fund.overdue', { gap: money(p.gap), defaultValue: "The goal's date has passed with {{gap}} to go." })
                        : p.perMonth != null
                            ? (p.onPace
                                ? t('housing.fund.onPace', {
                                    date: String(targetDate).slice(0, 7), need: money(p.perMonth), save: money(monthlySaving),
                                    defaultValue: 'By {{date}} you need {{need}} a month; you save {{save}}, so you are on pace.',
                                })
                                : t('housing.fund.behind', {
                                    date: String(targetDate).slice(0, 7), need: money(p.perMonth), save: money(Math.max(0, monthlySaving)),
                                    short: money(p.perMonth - Math.max(0, monthlySaving)),
                                    defaultValue: 'By {{date}} you need {{need}} a month; you save {{save}}, {{short}} short.',
                                }))
                            : p.monthsAtPace != null
                                ? t('housing.fund.pace', { save: money(monthlySaving), when: when(p.monthsAtPace), defaultValue: 'Saving {{save}} a month, you get there in about {{when}}.' })
                                : t('housing.fund.noSaving', 'You are not saving each month yet, so the fund will not grow on its own.')}
            </p>

            {!p.reached && target > 0 && target < cashNeeded && (
                <p className="mt-2 text-xs text-gray-600 dark:text-gray-400">
                    {t('housing.fund.targetLow', { target: money(target), cash: money(cashNeeded), defaultValue: 'Your goal is set to {{target}}; this house needs {{cash}}.' })}{' '}
                    <Link href="/goals" className="font-semibold text-primary-700 dark:text-primary-400 underline-offset-2 hover:underline">
                        {t('housing.fund.editGoal', 'Adjust the goal')}
                    </Link>
                </p>
            )}
            <p className="mt-2 text-xs text-gray-500 dark:text-gray-400">
                {t('housing.fund.note', "Counts cash reserved for your house fund goal and the holdings it bought, at market value; today's price.")}
            </p>
        </Card>
    );
}
