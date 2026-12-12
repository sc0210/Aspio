'use client';

/**
 * The phone home's net-worth hero: the figure, a chart you can drag along to
 * read any day (the figure follows your finger), a 本月 / 3個月 / 1年 switch,
 * and the next round figure to aim for. A dashed line marks where the period
 * started, so above or below it reads at a glance.
 */
import { useMemo, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useWalletTrends, useWalletTrendBaseline } from '@/hooks/useWalletTrends';
import { demoNetWorthSeries } from '@/hooks/useDashboardSummary';
import { netWorthOf } from '@/lib/dashboard/periodChange';
import { nextMilestone } from '@/lib/dashboard/milestone';
import { useAppMode } from '@/hooks/useAppMode';
import { usePrivacy } from '@/contexts/PrivacyContext';
import { formatTWD, formatTWDCompact } from '@/utils/formatters';
import { cn } from '@/utils/cn';
import { ARROW, DIRECTION_TEXT, SIGN, direction } from './direction';

type Range = 'month' | '90d' | '1y';
const RANGES: readonly Range[] = ['month', '90d', '1y'];
// Demo only: how far below today each range's synthetic series starts.
const DEMO_START: Record<Range, number> = { month: 0.92, '90d': 0.85, '1y': 0.72 };
// prosperity-500 / error-500 / gray-400: the direction colours as SVG paint.
const STROKE = { up: '#10b981', down: '#ef4444', flat: '#9ca3af' } as const;
const W = 300;
const H = 110;
const PAD = 6;

interface Point { date: string | null; value: number }

export function NetWorthHero({ netWorth }: { netWorth: number }) {
    const { t, i18n } = useTranslation(['dashboard']);
    const { isDemo } = useAppMode();
    const { isValueVisible } = usePrivacy();
    const [range, setRange] = useState<Range>('month');
    const [at, setAt] = useState<number | null>(null);
    const { data: trend = [] } = useWalletTrends(range);
    const { data: baseline } = useWalletTrendBaseline(range);

    const points: Point[] = useMemo(() => {
        const rows = baseline ? [baseline, ...trend] : trend;
        const real = rows.map((r) => ({ date: r.date, value: netWorthOf(r) }));
        if (real.length >= 2 || !isDemo || netWorth <= 0) return real;
        return demoNetWorthSeries(netWorth, DEMO_START[range]).map((value) => ({ date: null, value }));
    }, [trend, baseline, isDemo, netWorth, range]);

    const n = points.length;
    const geo = useMemo(() => {
        if (n < 2) return null;
        const vals = points.map((p) => p.value);
        const min = Math.min(...vals);
        const span = Math.max(...vals) - min || 1;
        const xy = vals.map((v, i) => [PAD + (i * (W - PAD * 2)) / (n - 1), PAD + (1 - (v - min) / span) * (H - PAD * 2)] as const);
        const line = xy.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
        return { xy, line, area: `${line} L${xy[n - 1][0].toFixed(1)},${H} L${PAD},${H} Z` };
    }, [points, n]);

    const shown = at ?? n - 1;
    const scrubbing = at !== null && n >= 2;
    const change = n >= 2 ? points[shown].value - points[0].value : 0;
    const changePct = n >= 2 && points[0].value > 0 ? (change / points[0].value) * 100 : 0;
    const dir = direction(change);
    // The line keeps the colour of the whole period while a finger scrubs it.
    const lineDir = n >= 2 ? direction(points[n - 1].value - points[0].value) : 'flat';
    const stroke = STROKE[lineDir];

    const dateLabel = (d: string | null) => d
        ? new Date(`${d.slice(0, 10)}T00:00:00`).toLocaleDateString(i18n.language, range === '1y'
            ? { year: 'numeric', month: 'short', day: 'numeric' }
            : { month: 'short', day: 'numeric' })
        : null;
    const figure = scrubbing ? points[shown].value : netWorth;
    const hidden = '••••';
    const money = (v: number) => (isValueVisible ? formatTWD(v) : hidden);

    const pick = (e: PointerEvent<HTMLDivElement>) => {
        if (n < 2) return;
        const r = e.currentTarget.getBoundingClientRect();
        const x = ((e.clientX - r.left) / r.width) * W;
        setAt(Math.min(n - 1, Math.max(0, Math.round(((x - PAD) / (W - PAD * 2)) * (n - 1)))));
    };
    const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
        const step = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0;
        if (e.key === 'Escape') setAt(null);
        if (!step) return;
        e.preventDefault();
        setAt(Math.min(n - 1, Math.max(0, shown + step)));
    };

    const goal = nextMilestone(netWorth);
    const pct = (i: number, axis: 0 | 1) => `${((geo!.xy[i][axis]) / (axis ? H : W)) * 100}%`;

    return (
        <section className="rounded-3xl bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 shadow-sm pt-5 pb-4 overflow-hidden">
            <div className="px-5">
                <p className="text-xs font-bold tracking-wide text-gray-500 dark:text-gray-400 tabular-nums">
                    {scrubbing && dateLabel(points[shown].date) || t('wallet.netWorth', 'Net Worth')}
                </p>
                <p className="mt-1.5 text-[40px] leading-none font-extrabold tracking-tight tabular-nums text-gray-900 dark:text-white">
                    {money(figure)}
                </p>
                <p className={cn('mt-2 text-[13.5px] font-bold tabular-nums', DIRECTION_TEXT[dir])}>
                    {ARROW[dir]}{isValueVisible ? formatTWDCompact(Math.abs(change)) : '•••'}
                    <span className="text-gray-500 dark:text-gray-400 font-semibold ml-1.5">
                        {SIGN[dir]}{Math.abs(changePct).toFixed(1)}% · {scrubbing ? t('mobile.fromStart', 'since the start') : t(`mobile.rangeLabel.${range}`)}
                    </span>
                </p>
            </div>

            {geo && (
                <div
                    role="slider"
                    tabIndex={0}
                    aria-label={t('mobile.chartLabel', 'Net worth over time: drag or use the arrow keys to read a day')}
                    aria-valuemin={0}
                    aria-valuemax={n - 1}
                    aria-valuenow={shown}
                    aria-valuetext={`${dateLabel(points[shown].date) ?? ''} ${money(points[shown].value)}`.trim()}
                    onPointerDown={pick}
                    onPointerMove={(e) => { if (e.pointerType === 'mouse' || e.buttons) pick(e); }}
                    onPointerUp={(e) => { if (e.pointerType !== 'mouse') setAt(null); }}
                    onPointerLeave={() => setAt(null)}
                    onPointerCancel={() => setAt(null)}
                    onKeyDown={onKey}
                    onBlur={() => setAt(null)}
                    // pan-y: a vertical swipe still scrolls the page; a sideways drag scrubs.
                    className="relative mt-4 h-[112px] touch-pan-y select-none cursor-crosshair focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary-400"
                >
                    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="absolute inset-0 w-full h-full" aria-hidden="true">
                        <defs>
                            <linearGradient id="nw-hero-fill" x1="0" y1="0" x2="0" y2="1">
                                <stop offset="0" stopColor={stroke} stopOpacity="0.28" />
                                <stop offset="1" stopColor={stroke} stopOpacity="0" />
                            </linearGradient>
                        </defs>
                        <path d={geo.area} fill="url(#nw-hero-fill)" />
                        <path d={geo.line} fill="none" stroke={stroke} strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
                    </svg>
                    {/* Where the period opened. HTML, not SVG: a stretched viewBox stretches dashes and dots. */}
                    <div aria-hidden="true" className="absolute inset-x-0 border-t border-dashed border-gray-300 dark:border-gray-600" style={{ top: pct(0, 1) }} />
                    {scrubbing && (
                        <div aria-hidden="true" className="absolute inset-y-0 w-px bg-gray-400/70 dark:bg-gray-500" style={{ left: pct(shown, 0) }} />
                    )}
                    <span aria-hidden="true" className="absolute -translate-x-1/2 -translate-y-1/2" style={{ left: pct(shown, 0), top: pct(shown, 1) }}>
                        {!scrubbing && <span className="absolute inset-0 rounded-full motion-safe:animate-ping opacity-60" style={{ backgroundColor: stroke }} />}
                        <span className="relative block w-3 h-3 rounded-full border-2 border-white dark:border-gray-800 shadow" style={{ backgroundColor: stroke }} />
                    </span>
                </div>
            )}

            <div className="px-5">
                <div role="group" aria-label={t('mobile.rangeGroup', 'Chart period')} className="mt-3 grid grid-cols-3 gap-1 p-1 rounded-xl bg-gray-100 dark:bg-gray-700/60">
                    {RANGES.map((r) => (
                        <button
                            key={r}
                            type="button"
                            aria-pressed={range === r}
                            onClick={() => { setRange(r); setAt(null); }}
                            className={cn(
                                'min-h-[44px] rounded-lg text-xs font-bold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400',
                                range === r
                                    ? 'bg-white dark:bg-gray-800 text-gray-900 dark:text-white shadow-sm'
                                    : 'text-gray-600 dark:text-gray-300 hover:text-gray-900 dark:hover:text-white',
                            )}
                        >
                            {t(`mobile.range.${r}`)}
                        </button>
                    ))}
                </div>

                {goal && (
                    <div className="mt-4">
                        <p className="flex items-baseline justify-between gap-2 text-xs font-semibold text-gray-500 dark:text-gray-400">
                            <span>
                                {t('mobile.milestone', 'Next milestone')}{' '}
                                <span className="font-extrabold text-gray-900 dark:text-white tabular-nums">
                                    {isValueVisible ? formatTWDCompact(goal.next) : '•••'}
                                </span>
                            </span>
                            <span className="tabular-nums">
                                {t('mobile.milestoneLeft', { amount: isValueVisible ? formatTWDCompact(goal.remaining) : '•••', defaultValue: '{{amount}} to go' })}
                            </span>
                        </p>
                        <div
                            role="progressbar"
                            aria-label={t('mobile.milestone', 'Next milestone')}
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-valuenow={Math.round(goal.pct)}
                            className="mt-2 h-2 rounded-full bg-gray-100 dark:bg-gray-700 overflow-hidden"
                        >
                            <div className="h-full rounded-full bg-gradient-to-r from-prosperity-400 to-prosperity-600" style={{ width: `${Math.max(3, goal.pct)}%` }} />
                        </div>
                    </div>
                )}
            </div>
        </section>
    );
}
