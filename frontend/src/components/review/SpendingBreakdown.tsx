'use client';

import { useTranslation } from 'react-i18next';
import Link from 'next/link';
import { Card } from '@/components/ui/Card';
import { usePrivacy } from '@/contexts/PrivacyContext';
import { formatTWD } from '@/utils/formatters';
import {
    lineDelta,
    PASS_THROUGH_SLICE,
    transactionsHref,
    type CategoryLine,
    type IncomeSource,
    type MonthReview,
} from '@/lib/review';
import { categoryLabel } from '@/lib/transactions/categoryLabel';
import { ChangeChip } from './ChangeChip';

/** Rows past this are a long tail nobody reads; the total below accounts for them. */
const SHOWN = 6;

interface BreakdownProps {
    review: MonthReview;
}

/**
 * Where the month's money went, and what moved since the month before.
 *
 * The two questions share one card on purpose. Split across a "top categories"
 * list and a "biggest changes" list they duplicate most rows and force the
 * reader to match them up by name; together, the change is simply a column.
 */
export function SpendingBreakdown({ review }: BreakdownProps) {
    const { t } = useTranslation('common');
    const label = useCategoryLabel();

    return (
        <CategoryBreakdownCard
            title={t('review.whereItWent', 'Where it went')}
            lines={review.categories}
            mover={review.biggestMover}
            hasPrevious={review.hasPrevious}
            moreIsBetter={false}
            emptyText={t('review.noSpending', 'No spending recorded in this month.')}
            labelFor={(line) => label(line.category)}
            hrefFor={(line) =>
                line.category === PASS_THROUGH_SLICE
                    ? undefined
                    : transactionsHref(review.range, { type: 'expense', categories: [line.category] })
            }
            allHref={transactionsHref(review.range, { type: 'expense' })}
        />
    );
}

/**
 * Where the month's money came from, by kind: work, investments, sales, money
 * moved in from the other wallet, money paid back. The total counts all of it
 * (it is what arrived); the line above the rows says how much of it was earned.
 * A source that rose is good news, so its chip is green rather than red.
 */
export function IncomeBreakdown({ review }: BreakdownProps) {
    const { t } = useTranslation('common');
    const { maskValue } = usePrivacy();
    const label = useCategoryLabel();

    return (
        <CategoryBreakdownCard
            title={t('review.whereItCameFrom', 'Where it came from')}
            lines={review.incomeSources}
            mover={review.biggestIncomeMover}
            hasPrevious={review.hasPrevious}
            moreIsBetter
            emptyText={t('review.noIncome', 'No income recorded in this month.')}
            lead={
                review.income > 0
                    ? t('review.earned', 'Earned from work: {{amount}}', { amount: maskValue(formatTWD(review.earned)) })
                    : undefined
            }
            labelFor={(line) => t(`review.source.${line.source}`, SOURCE_FALLBACK[line.source])}
            detailFor={(line) => line.categories.map(label).join('、')}
            hrefFor={(line) =>
                line.source === 'passThrough' || line.categories.length === 0
                    ? undefined
                    : transactionsHref(review.range, { type: 'income', categories: line.categories })
            }
            allHref={transactionsHref(review.range, { type: 'income' })}
        />
    );
}

const SOURCE_FALLBACK: Record<IncomeSource, string> = {
    work: 'Work',
    investment: 'Investment income',
    sale: 'Sale proceeds',
    other: 'Other income',
    loan: 'Borrowed',
    transfer: 'Moved in from your wallets',
    passThrough: 'Paid back to you',
};

/** A stored category name in the reader's language; the pass-through slice included. */
function useCategoryLabel(): (category: string) => string {
    const { t } = useTranslation('common');
    return (category) =>
        category === PASS_THROUGH_SLICE
            ? t('transactions:passThrough.badge', 'Not mine')
            : categoryLabel(category, t);
}

interface CategoryBreakdownCardProps<L extends CategoryLine> {
    title: string;
    lines: L[];
    mover: L | undefined;
    hasPrevious: boolean;
    /** Spending: a rise is bad news. Income: a rise is good news. */
    moreIsBetter: boolean;
    emptyText: string;
    /** A sentence above the rows. */
    lead?: string;
    labelFor: (line: L) => string;
    /** A second line under the label. */
    detailFor?: (line: L) => string;
    /** Where the row opens: the month's transactions behind it. */
    hrefFor: (line: L) => string | undefined;
    allHref: string;
}

function CategoryBreakdownCard<L extends CategoryLine>({
    title,
    lines,
    mover,
    hasPrevious,
    moreIsBetter,
    emptyText,
    lead,
    labelFor,
    detailFor,
    hrefFor,
    allHref,
}: CategoryBreakdownCardProps<L>) {
    const { t } = useTranslation('common');
    const { maskValue } = usePrivacy();

    const recorded = lines.filter((line) => line.amount > 0);
    const shown = recorded.slice(0, SHOWN);
    const rest = recorded.slice(SHOWN);
    const restTotal = rest.reduce((sum, line) => sum + line.amount, 0);

    return (
        <Card padding="none" className="flex flex-col">
            <div className="p-5 pb-3 flex items-center justify-between gap-2">
                <h2 className="text-base font-semibold text-gray-900 dark:text-white">{title}</h2>
                <Link
                    href={allHref}
                    className="inline-block py-3.5 -my-3.5 sm:py-1 sm:-my-1 text-xs font-medium text-primary-700 dark:text-primary-400 hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 rounded"
                >
                    {t('review.allTransactions', 'All transactions')}
                </Link>
            </div>

            {lead && <p className="px-5 pb-3 text-sm font-medium text-gray-700 dark:text-gray-200">{lead}</p>}

            {mover && (
                <p className="px-5 pb-3 text-sm text-gray-600 dark:text-gray-300">
                    {mover.change > 0
                        ? t('review.moverUp', '{{category}} rose the most against last month.', {
                              category: labelFor(mover),
                          })
                        : t('review.moverDown', '{{category}} fell the most against last month.', {
                              category: labelFor(mover),
                          })}{' '}
                    <ChangeChip change={lineDelta(mover)} moreIsBetter={moreIsBetter} />
                </p>
            )}

            <ul className="px-5 pb-5 space-y-3 flex-1">
                {shown.map((line) => (
                    <Row
                        key={line.category}
                        line={line}
                        label={labelFor(line)}
                        detail={detailFor?.(line)}
                        href={hrefFor(line)}
                        hasPrevious={hasPrevious}
                        moreIsBetter={moreIsBetter}
                    />
                ))}

                {recorded.length === 0 && (
                    <li className="text-sm text-gray-500 dark:text-gray-400 py-6 text-center">{emptyText}</li>
                )}
            </ul>

            {rest.length > 0 && (
                <div className="px-5 py-3 border-t border-gray-100 dark:border-gray-800 flex items-center justify-between text-xs text-gray-500 dark:text-gray-400">
                    <span>
                        {t('review.otherCategories', '{{count}} more categories', { count: rest.length })}
                    </span>
                    <span>{maskValue(formatTWD(restTotal))}</span>
                </div>
            )}
        </Card>
    );
}

function Row({
    line,
    label,
    detail,
    href,
    hasPrevious,
    moreIsBetter,
}: {
    line: CategoryLine;
    label: string;
    detail?: string;
    href?: string;
    hasPrevious: boolean;
    moreIsBetter: boolean;
}) {
    const { maskValue } = usePrivacy();

    return (
        <li>
            <div className="flex items-center justify-between gap-2 mb-1">
                <div className="flex items-center gap-2 min-w-0">
                    <span
                        className="w-2 h-2 rounded-full flex-shrink-0"
                        style={{ backgroundColor: line.color || '#94a3b8' }}
                        aria-hidden="true"
                    />
                    {href ? (
                        <Link
                            href={href}
                            className="text-sm text-gray-700 dark:text-gray-200 truncate hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-500 rounded"
                        >
                            {label}
                        </Link>
                    ) : (
                        <span className="text-sm text-gray-700 dark:text-gray-200 truncate">{label}</span>
                    )}
                    <ChangeChip
                        change={lineDelta(line)}
                        moreIsBetter={moreIsBetter}
                        unavailable={!hasPrevious}
                    />
                </div>
                <span className="text-sm font-medium text-gray-900 dark:text-white whitespace-nowrap">
                    {maskValue(formatTWD(line.amount))}
                </span>
            </div>
            <div className="flex items-center gap-2">
                <div className="flex-1 h-1.5 bg-gray-100 dark:bg-gray-700 rounded-full overflow-hidden">
                    {/* The bar carries the category's own colour, the same one the
                        dot and the dashboard's category charts use — two greys and
                        a legend would be a third spelling of one mapping. */}
                    <div
                        className="h-full rounded-full"
                        style={{
                            width: `${Math.max(2, Math.min(100, line.share))}%`,
                            backgroundColor: line.color || '#94a3b8',
                        }}
                    />
                </div>
                <span className="text-xs text-gray-500 dark:text-gray-400 w-10 text-right">
                    {line.share.toFixed(0)}%
                </span>
            </div>
            {detail && <p className="mt-1 text-xs text-gray-500 dark:text-gray-400 truncate">{detail}</p>}
        </li>
    );
}
