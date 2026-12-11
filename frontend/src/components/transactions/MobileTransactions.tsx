'use client';

import { useDebounce } from '@/hooks/useDebounce';
import { categoryLabel, subcategoryLabel } from '@/lib/transactions/categoryLabel';
import { useEffect, useMemo, useRef, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { useTranslation } from 'react-i18next';
import { CameraIcon, PlusIcon, CalendarDaysIcon, ChevronLeftIcon, ChevronRightIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { BiggerScreenHint } from '@/components/dashboard/BiggerScreenHint';
import { QueryErrorCard } from '@/components/ui/QueryErrorCard';
import { useTransactions } from '@/hooks/useTransactions';
import { usePrivacy } from '@/contexts/PrivacyContext';
import { getCategoryIcon } from '@/utils/categoryIcon';
import { formatTWD, formatTWDCompact, localDateString, toTWD } from '@/utils/formatters';
import { cn } from '@/utils/cn';
import type { Transaction } from '@/shared/types';
import { Card } from '@/components/ui/Card';
import { isWalletTransfer } from '@/utils/expenseGroups';
import { useAddHref, useEditHref } from '@/lib/transactions/returnTo';
import { PageHeader } from '@/components/layout/PageHeader';
import { DueBillsBanner } from '@/components/transactions/DueBillsBanner';
import { monthKeyOf, monthLabel, monthRange, shiftMonth } from '@/lib/review/monthRange';


const PAGE = 40;
/** The backend's page cap (le=200); past it the list loads page by page. */
const BACKEND_MAX_LIMIT = 200;
/** Categories the "where it went" card lists; the rest are a tail. */
const TOP_CATEGORIES = 5;

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
type TypeFilter = '' | 'expense' | 'income' | 'transfer';
const TYPES: readonly TypeFilter[] = ['', 'expense', 'income', 'transfer'];

/**
 * The view a URL asks for: the month, type, categories and search.
 *
 * The same parameters the desktop list writes (`range=custom&from&to`, `type`,
 * `category`, `q`), so a link from /review lands on the month it was about, and
 * a return from an edit lands back where it left. A custom range opens on the
 * month it starts in; a month that has not happened yet opens as this one.
 */
function viewFromParams(params: URLSearchParams, today: Date) {
    const current = monthKeyOf(today);
    const from = params.get('from');
    const asked = params.get('range') === 'custom' && from && ISO_DAY.test(from) ? from.slice(0, 7) : current;
    const type = params.get('type') ?? '';
    return {
        month: asked > current ? current : asked,
        type: (TYPES as readonly string[]).includes(type) ? (type as TypeFilter) : '',
        category: params.get('category') ?? '',
        search: params.get('q') ?? '',
    };
}

const toDate = (day: string) => {
    const [y, m, d] = day.split('-').map(Number);
    return new Date(y, m - 1, d);
};

export function MobileTransactions() {
    // Edit links carry the list view they were opened from, so saving comes back to it.
    const editHref = useEditHref();
    const addHref = useAddHref();
    const router = useRouter();
    const pathname = usePathname();
    const searchParams = useSearchParams();
    const { t, i18n } = useTranslation(['transactions', 'dashboard', 'common']);
    const { isValueVisible } = usePrivacy();

    // Read once, on mount; after that the state is written to the URL (below).
    const [initial] = useState(() => viewFromParams(new URLSearchParams(searchParams.toString()), new Date()));
    const [month, setMonth] = useState(initial.month);
    const [type, setType] = useState<TypeFilter>(initial.type);
    const [category, setCategory] = useState(initial.category);
    const [search, setSearch] = useState(initial.search);
    const [limit, setLimit] = useState(PAGE);
    const debouncedSearch = useDebounce(search.trim(), 400);
    const searching = debouncedSearch !== '';

    const currentMonth = monthKeyOf(new Date());
    const isCurrent = month === currentMonth;
    const range = useMemo(() => monthRange(month), [month]);
    const monthDates = useMemo(() => ({ start: toDate(range.from), end: toDate(range.to) }), [range.from, range.to]);

    // The month in full: the hero's totals, the category card and (unless
    // searching) the list are all read off these rows, so a type or category
    // filter is applied on the phone, instantly, with no refetch. The bare query
    // was the backend's default page of 20, so the totals once counted only the
    // newest 20 rows.
    const { transactions, isLoading, isFetching, error, refetch } = useTransactions({ dateRange: monthDates, fetchAll: true });
    const rows = useMemo(() => (transactions ?? []) as Transaction[], [transactions]);

    // A search looks through every month, on the server: "where did I buy that"
    // rarely knows which month it was.
    const list = useTransactions({
        search: debouncedSearch || undefined,
        type: type || undefined,
        category: category || undefined,
        // Within one backend page, ask for exactly what is shown; past the cap a
        // bigger `limit` is a 422, so fetch every page and show the next slice.
        ...(limit > BACKEND_MAX_LIMIT ? { fetchAll: true } : { limit }),
        sortBy: 'date',
        sortOrder: 'desc',
        enabled: searching,
    });

    // The view lives in the URL, as the desktop list's does, so it survives an
    // edit, a refresh and the back button. Defaults are left out.
    //
    // `lastWritten` is the query this page last put there. A URL that differs
    // came from outside — the nav's Transactions item (a bare /transactions), a
    // link from /review — and the view follows it; otherwise the write below
    // would put the old view straight back and the tap would do nothing.
    const incoming = searchParams.toString();
    const lastWritten = useRef(incoming);
    useEffect(() => {
        if (incoming === lastWritten.current) return;
        lastWritten.current = incoming;
        const view = viewFromParams(new URLSearchParams(incoming), new Date());
        setMonth(view.month);
        setType(view.type);
        setCategory(view.category);
        setSearch(view.search);
        setLimit(PAGE);
    }, [incoming]);

    useEffect(() => {
        const next = new URLSearchParams();
        if (!isCurrent) {
            next.set('range', 'custom');
            next.set('from', range.from);
            next.set('to', range.to);
        }
        if (type) next.set('type', type);
        if (category) next.set('category', category);
        if (debouncedSearch) next.set('q', debouncedSearch);
        const query = next.toString();
        if (query === lastWritten.current) return;
        lastWritten.current = query;
        router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
    }, [isCurrent, range.from, range.to, type, category, debouncedSearch, pathname, router]);

    const selectedCategories = useMemo(() => category.split(',').filter(Boolean), [category]);
    const monthMatches = useMemo(
        () =>
            rows.filter(
                (tx) =>
                    (type === '' || (type === 'transfer' ? isWalletTransfer(tx) : tx.type === type)) &&
                    (selectedCategories.length === 0 || selectedCategories.includes(tx.category)),
            ),
        [rows, type, selectedCategories],
    );

    const source = useMemo(
        () => (searching ? ((list.transactions ?? []) as Transaction[]) : monthMatches),
        [searching, list.transactions, monthMatches],
    );
    const listRows = useMemo(() => {
        // Demo returns everything, unsorted (it paginates client-side elsewhere): sort
        // newest-first before capping, or the cap keeps the wrong rows.
        const time = (tx: Transaction) => new Date(typeof tx.date === 'string' ? tx.date : tx.date).getTime();
        return [...source].sort((a, b) => time(b) - time(a)).slice(0, limit);
    }, [source, limit]);
    const fetched = source.length;
    const canLoadMore = searching
        ? limit > BACKEND_MAX_LIMIT ? fetched > limit : fetched >= limit
        : fetched > limit;
    // While the next batch loads the old rows are still shown (fewer than the new
    // limit), so keep the button up to say "Loading…" instead of vanishing.
    const loadingMore = searching && list.isFetching && limit > PAGE;
    const listFetching = searching ? list.isFetching && !list.isLoading : false;

    const model = useMemo(() => {
        let income = 0;
        let expense = 0;
        const spent = new Map<string, number>();
        for (const tx of rows) {
            // Every row counts, transfer legs and pass-through money included, so
            // this hero matches the desktop tiles: each one moved a wallet.
            const twd = toTWD(tx.amount || 0, tx.currency || 'TWD');
            if (tx.type === 'income') income += twd;
            else if (tx.type === 'expense') {
                expense += twd;
                spent.set(tx.category, (spent.get(tx.category) ?? 0) + twd);
            }
        }
        const net = income - expense;
        const total = income + expense;
        const expenseShare = total > 0 ? (expense / total) * 100 : 0;
        const categories = [...spent.entries()]
            .sort((a, b) => b[1] - a[1])
            .slice(0, TOP_CATEGORIES)
            .map(([name, amount]) => ({ name, amount, share: expense > 0 ? (amount / expense) * 100 : 0 }));

        // Most-recent first, grouped by day for a scannable list.
        const sorted = [...listRows].sort((a, b) => {
            const da = new Date(typeof a.date === 'string' ? a.date : a.date).getTime();
            const db = new Date(typeof b.date === 'string' ? b.date : b.date).getTime();
            return db - da;
        });
        const groups = new Map<string, Transaction[]>();
        for (const tx of sorted) {
            // The calendar day the row is dated. A string is the backend's date
            // already; a Date (demo, a fresh optimistic row) is read in local time,
            // since toISOString gave the UTC day and put a row dated the 1st at
            // midnight Taipei under the last day of the month before.
            const key = typeof tx.date === 'string' ? tx.date.slice(0, 10) : localDateString(tx.date);
            if (!groups.has(key)) groups.set(key, []);
            groups.get(key)!.push(tx);
        }
        return { income, expense, net, expenseShare, categories, groups: Array.from(groups.entries()) };
    }, [rows, listRows]);

    const goToMonth = (key: string) => {
        setMonth(key);
        setLimit(PAGE);
    };
    const pickCategory = (name: string) => {
        const active = selectedCategories.length === 1 && selectedCategories[0] === name;
        setCategory(active ? '' : name);
        if (!active && type !== 'expense') setType('expense');
        setLimit(PAGE);
    };

    if (isLoading && rows.length === 0) {
        return (
            <DashboardLayout>
                <div className="flex items-center justify-center py-24"><LoadingSpinner size="lg" /></div>
            </DashboardLayout>
        );
    }

    const netUp = model.net >= 0;
    const hidden = '••••';

    const dayLabel = (iso: string) => {
        const d = toDate(iso);
        const today = new Date(); today.setHours(0, 0, 0, 0);
        const that = new Date(d); that.setHours(0, 0, 0, 0);
        const diff = Math.round((today.getTime() - that.getTime()) / 86400000);
        if (diff === 0) return t('dashboard:mobile.today', 'Today');
        if (diff === 1) return t('dashboard:mobile.yesterday', 'Yesterday');
        return d.toLocaleDateString(i18n.language, { month: 'short', day: 'numeric', weekday: 'short' });
    };

    return (
        <DashboardLayout>
            <div className="max-w-md mx-auto space-y-4 pb-4">
                <PageHeader variant="flat"
                    actions={<>
                        <div className="flex items-center gap-2">
                            <Link href="/transactions/recurring" aria-label={t('transactions:bills.link', 'Bills')}
                                className="grid place-items-center w-11 h-11 rounded-full bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400">
                                <CalendarDaysIcon className="w-5 h-5" />
                            </Link>
                            {/* The phone is where a receipt gets photographed; the desktop toolbar was its only link. */}
                            <Link href="/transactions/scan" aria-label={t('transactions:scan.title', 'Scan Receipt')}
                                className="grid place-items-center w-11 h-11 rounded-full bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400">
                                <CameraIcon className="w-5 h-5" />
                            </Link>
                            <Link href={addHref} aria-label={t('transactions:add', 'Add transaction')}
                                className="grid place-items-center w-11 h-11 rounded-full bg-primary-700 hover:bg-primary-800 text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400">
                                <PlusIcon className="w-5 h-5" />
                            </Link>
                        </div>
                    </>}
                />

                <BiggerScreenHint />

                <DueBillsBanner />

                {/* The totals come from the same rows: on a failed fetch they would read NT$0,
                    so say it failed and offer a retry instead of dropping the card silently. */}
                {error && rows.length === 0 ? (
                    <QueryErrorCard onRetry={() => refetch()} />
                ) : (<>
                {/* HERO — spent vs income this month */}
                {/* Dimmed, not blanked, while another month loads over this one. */}
                <section data-tour="tx-m-hero" className={cn('rounded-3xl bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 shadow-sm p-5 transition-opacity', isFetching && !isLoading && 'opacity-60')}>
                    <div className="-mx-2 -mt-2 mb-2 flex items-center justify-between">
                        <button type="button" onClick={() => goToMonth(shiftMonth(month, -1))}
                            aria-label={t('transactions:mobile.previousMonth', 'Previous month')}
                            className="grid place-items-center w-11 h-11 rounded-full text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400">
                            <ChevronLeftIcon className="w-5 h-5" />
                        </button>
                        <div className="text-center">
                            <p className="text-sm font-extrabold text-gray-900 dark:text-white">{monthLabel(month, i18n.language)}</p>
                            {!isCurrent && (
                                <button type="button" onClick={() => goToMonth(currentMonth)}
                                    className="text-xs font-semibold text-primary-700 dark:text-primary-400 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400 rounded">
                                    {t('transactions:mobile.backToThisMonth', 'Back to this month')}
                                </button>
                            )}
                        </div>
                        <button type="button" onClick={() => goToMonth(shiftMonth(month, 1))} disabled={isCurrent}
                            aria-label={t('transactions:mobile.nextMonth', 'Next month')}
                            className="grid place-items-center w-11 h-11 rounded-full text-gray-600 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 disabled:opacity-30 disabled:hover:bg-transparent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400">
                            <ChevronRightIcon className="w-5 h-5" />
                        </button>
                    </div>
                    <p className="text-xs font-bold tracking-wide text-gray-500 dark:text-gray-400">
                        {isCurrent ? t('dashboard:mobile.cashFlow', 'Cash flow this month') : t('transactions:mobile.cashFlow', 'Cash flow')}
                    </p>
                    <p className={cn('mt-1.5 text-[34px] leading-none font-extrabold tracking-tight tabular-nums', netUp ? 'text-prosperity-700 dark:text-prosperity-400' : 'text-error-700 dark:text-error-500')}>
                        {netUp ? '+' : '−'}{isValueVisible ? formatTWD(Math.abs(model.net)) : hidden}
                    </p>
                    <p className="mt-1 text-xs font-semibold text-gray-500 dark:text-gray-400">
                        {isCurrent ? t('dashboard:mobile.netThisMonth', 'net this month') : t('transactions:mobile.net', 'net')}
                    </p>

                    <div className="mt-4 h-2.5 rounded-full bg-gray-100 dark:bg-gray-700 overflow-hidden flex">
                        <span className="h-full bg-error-400" style={{ width: `${model.expenseShare}%` }} />
                        <span className="h-full bg-prosperity-500" style={{ width: `${100 - model.expenseShare}%` }} />
                    </div>
                    <div className="mt-3 grid grid-cols-2 gap-3">
                        <div className="flex items-center gap-2">
                            <span className="w-2.5 h-2.5 rounded-sm bg-prosperity-500 flex-shrink-0" />
                            <div className="min-w-0">
                                <p className="text-sm font-semibold text-gray-500 dark:text-gray-400">{t('dashboard:mobile.income', 'Income')}</p>
                                <p className="text-base font-extrabold tabular-nums text-gray-900 dark:text-white">{isValueVisible ? formatTWDCompact(model.income) : '•••'}</p>
                            </div>
                        </div>
                        <div className="flex items-center gap-2">
                            <span className="w-2.5 h-2.5 rounded-sm bg-error-400 flex-shrink-0" />
                            <div className="min-w-0">
                                <p className="text-sm font-semibold text-gray-500 dark:text-gray-400">{t('dashboard:mobile.expense', 'Spent')}</p>
                                <p className="text-base font-extrabold tabular-nums text-gray-900 dark:text-white">{isValueVisible ? formatTWDCompact(model.expense) : '•••'}</p>
                            </div>
                        </div>
                    </div>
                </section>

                {/* Where the month's money went. A tap narrows the list below to it;
                    the totals above stay the whole month's. */}
                {model.categories.length > 0 && (
                    <section data-tour="tx-m-categories" className="rounded-3xl bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 shadow-sm p-5">
                        <p className="text-xs font-bold tracking-wide text-gray-500 dark:text-gray-400">
                            {t('transactions:mobile.whereItWent', 'Where it went')}
                        </p>
                        <ul className="mt-2 -mx-2">
                            {model.categories.map((c) => {
                                const active = selectedCategories.length === 1 && selectedCategories[0] === c.name;
                                return (
                                    <li key={c.name}>
                                        <button type="button" aria-pressed={active} onClick={() => pickCategory(c.name)}
                                            className={cn('w-full min-h-[44px] px-2 py-2 rounded-xl text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400',
                                                active ? 'bg-primary-50 dark:bg-primary-900/30' : 'active:bg-gray-50 dark:active:bg-gray-700/40')}>
                                            <span className="flex items-center justify-between gap-2">
                                                <span className="flex items-center gap-2 min-w-0">
                                                    <span aria-hidden="true">{getCategoryIcon(c.name)}</span>
                                                    <span className="text-sm font-semibold text-gray-800 dark:text-gray-100 truncate">{categoryLabel(c.name, t)}</span>
                                                </span>
                                                <span className="text-sm font-bold tabular-nums text-gray-900 dark:text-white whitespace-nowrap">
                                                    {isValueVisible ? formatTWD(c.amount) : '•••'}
                                                    <span className="ml-1.5 text-xs font-medium text-gray-500 dark:text-gray-400">{c.share.toFixed(0)}%</span>
                                                </span>
                                            </span>
                                            <span className="mt-1.5 block h-1.5 rounded-full bg-gray-100 dark:bg-gray-700 overflow-hidden">
                                                <span className="block h-full rounded-full bg-error-400" style={{ width: `${Math.max(2, Math.min(100, c.share))}%` }} />
                                            </span>
                                        </button>
                                    </li>
                                );
                            })}
                        </ul>
                    </section>
                )}
                </>)}

                {/* Transactions — grouped by day */}
                <section data-tour="tx-m-recent">
                    <p className="px-1 mb-2.5 text-sm font-extrabold tracking-tight text-gray-900 dark:text-white">
                        {searching
                            ? t('transactions:mobile.searchAllMonths', 'Search results, every month')
                            : isCurrent
                              ? t('transactions:recent', 'Recent')
                              : t('transactions:mobile.inMonth', '{{month}}', { month: monthLabel(month, i18n.language) })}
                    </p>
                    <div className="mb-3 space-y-2">
                        <input
                            type="search"
                            value={search}
                            onChange={(e) => { setSearch(e.target.value); setLimit(PAGE); }}
                            placeholder={t('transactions:mobile.searchPlaceholder', 'Search transactions…')}
                            aria-label={t('transactions:mobile.searchLabel', 'Search transactions')}
                            className="w-full min-h-[44px] rounded-xl border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 px-3 text-sm text-gray-900 dark:text-white placeholder:text-gray-400 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400"
                        />
                        <div role="group" aria-label={t('transactions:mobile.typeFilter', 'Type')} className="flex gap-2 overflow-x-auto -mx-1 px-1">
                            {TYPES.map((v) => (
                                <button key={v || 'all'} type="button" aria-pressed={type === v}
                                    onClick={() => { setType(v); setLimit(PAGE); }}
                                    className={cn('min-h-[44px] px-4 shrink-0 rounded-full text-xs font-semibold border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400',
                                        type === v ? 'bg-primary-700 border-primary-700 text-white' : 'bg-white dark:bg-gray-800 border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-200')}>
                                    {v === '' ? t('common:common.all', 'All') : v === 'expense' ? t('transactions:types.expense', 'Expense') : v === 'income' ? t('transactions:types.income', 'Income') : t('transactions:types.transfer', 'Transfer')}
                                </button>
                            ))}
                        </div>
                        {selectedCategories.length > 0 && (
                            <div className="flex flex-wrap gap-2">
                                {selectedCategories.map((name) => (
                                    <button key={name} type="button"
                                        onClick={() => { setCategory(selectedCategories.filter((c) => c !== name).join(',')); setLimit(PAGE); }}
                                        aria-label={t('transactions:mobile.clearCategory', 'Stop filtering by {{category}}', { category: categoryLabel(name, t) })}
                                        className="inline-flex items-center gap-1 min-h-[36px] px-3 rounded-full bg-primary-50 dark:bg-primary-900/30 text-xs font-semibold text-primary-800 dark:text-primary-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400">
                                        {categoryLabel(name, t)}
                                        <XMarkIcon className="w-3.5 h-3.5" aria-hidden="true" />
                                    </button>
                                ))}
                            </div>
                        )}
                    </div>
                    {searching && list.error && model.groups.length === 0 ? (
                        <QueryErrorCard onRetry={() => list.refetch()} />
                    ) : searching && list.isLoading && model.groups.length === 0 ? (
                        <div className="flex justify-center py-8"><LoadingSpinner /></div>
                    ) : (searching || type || category) && model.groups.length === 0 ? (
                        <Card padding="xl" shadow="none" className="text-center">
                            <p className="text-sm text-gray-500 dark:text-gray-400">{t('transactions:mobile.noMatch', 'No transactions match')}</p>
                        </Card>
                    ) : model.groups.length === 0 ? (
                        <Card padding="xl" shadow="none" className="text-center">
                            <p className="text-sm text-gray-500 dark:text-gray-400">{t('transactions:empty.title', 'No transactions yet')}</p>
                        </Card>
                    ) : (
                        // Dimmed while a new search/filter loads over the previous rows.
                        <div className={cn('space-y-4 transition-opacity', listFetching && 'opacity-60')}>
                            {model.groups.map(([iso, txs]) => (
                                <div key={iso}>
                                    <p className="px-1 mb-1.5 text-xs font-bold uppercase tracking-wide text-gray-500 dark:text-gray-400">{dayLabel(iso)}</p>
                                    <Card padding="none" shadow="none" clip className="divide-y divide-gray-100 dark:divide-gray-700">
                                        {txs.map((tx) => {
                                            const isIncome = tx.type === 'income';
                                            // Legs are stored as expense/income rows, never type 'transfer':
                                            // checking the type coloured a Life → Emergency move as spending
                                            // and income. Neutral, with the wallet each leg moved.
                                            const isTransfer = isWalletTransfer(tx);
                                            const wallet = tx.walletType === 'emergency' ? 'emergency' : 'life';
                                            return (
                                                <Link key={tx.id} href={editHref(tx.id)} className="flex items-center gap-3 px-4 py-3 active:bg-gray-50 dark:active:bg-gray-700/40 focus-visible:outline-none focus-visible:bg-gray-50 dark:focus-visible:bg-gray-700/40">
                                                    <span className="grid place-items-center w-9 h-9 rounded-xl bg-gray-100 dark:bg-gray-700 text-lg flex-shrink-0" aria-hidden="true">
                                                        {getCategoryIcon(tx.category)}
                                                    </span>
                                                    <div className="min-w-0 flex-1">
                                                        <p className="text-sm font-bold text-gray-900 dark:text-white truncate">{tx.description || categoryLabel(tx.category, t)}</p>
                                                        <p className="text-xs font-medium text-gray-500 dark:text-gray-400 truncate">
                                                            {isTransfer ? `${categoryLabel(tx.category, t)} · ${t(`transactions:wallet.${wallet}`)}` : categoryLabel(tx.category, t)}
                                                            {!isTransfer && tx.subcategory && ` · ${subcategoryLabel(tx.subcategory, t)}`}
                                                            {tx.passThrough && ` · ${t('transactions:passThrough.badge', 'Not mine')}`}
                                                        </p>
                                                    </div>
                                                    <p className={cn('text-[14.5px] font-extrabold tabular-nums flex-shrink-0',
                                                        isTransfer || tx.passThrough ? 'text-gray-500 dark:text-gray-400' : isIncome ? 'text-prosperity-700 dark:text-prosperity-400' : 'text-gray-900 dark:text-white')}>
                                                        {/* Exact, not compact: a ledger row read "−NT$1.2K". */}
                                                        {isIncome ? '+' : '−'}{isValueVisible ? formatTWD(toTWD(tx.amount || 0, tx.currency || 'TWD')) : '•••'}
                                                    </p>
                                                </Link>
                                            );
                                        })}
                                    </Card>
                                </div>
                            ))}
                        </div>
                    )}
                </section>

                {(canLoadMore || loadingMore) && model.groups.length > 0 && (
                    <button type="button" onClick={() => setLimit((n) => n + PAGE)} disabled={loadingMore}
                        className="block mx-auto min-h-[44px] px-5 rounded-xl border border-gray-300 dark:border-gray-600 text-sm font-semibold text-gray-700 dark:text-gray-200 hover:bg-gray-50 dark:hover:bg-gray-700 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400">
                        {loadingMore ? t('transactions:mobile.loading', 'Loading…') : t('transactions:mobile.loadMore', 'Load more')}
                    </button>
                )}

                {/* Muted, not a link: what remains desktop-only is the heatmap and bulk import. */}
                <p className="text-center px-4 pt-1 text-xs font-semibold leading-relaxed text-gray-500 dark:text-gray-400">
                    {t('transactions:mobile.desktopOnly', 'Heatmap & bulk import on tablet / desktop')}
                </p>
            </div>
        </DashboardLayout>
    );
}
