'use client';

/**
 * 房價所得比: a home's price over a year of household income, the yardstick that
 * turns "a house" into a number. Your own income comes from the same trailing
 * average as the rest of the page; a partner's or family's is typed in, since
 * the app only knows yours. 5–8× is reasonable, past 8 a strain, past 12 out
 * of reach, and the card says which price and which income would fit.
 */
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ScaleIcon } from '@heroicons/react/24/outline';
import { Card } from '@/components/ui/Card';
import { usePrivacy } from '@/contexts/PrivacyContext';
import { cn } from '@/utils/cn';
import {
    priceToIncome, mortgageBurden, catchUp, PIR_REASONABLE, PIR_UNREACHABLE, BURDEN_EDGES,
    type PirBand, type BurdenBand,
} from '@/lib/housing/priceToIncome';
import type { LoanTerms } from '@/lib/housing/buyVsRent';
import { formatTWD } from '@/utils/formatters';
import { WanField, useWanAmount } from './MoneyFields';

// The gauge runs 0–20×; anything past it pins to the end.
const SCALE = 20;
const BAND_STYLE: Record<PirBand, { text: string; bar: string }> = {
    easy: { text: 'text-prosperity-700 dark:text-prosperity-400', bar: 'bg-prosperity-500' },
    reasonable: { text: 'text-prosperity-700 dark:text-prosperity-400', bar: 'bg-prosperity-300 dark:bg-prosperity-600' },
    strained: { text: 'text-amber-700 dark:text-amber-400', bar: 'bg-amber-400' },
    unreachable: { text: 'text-error-700 dark:text-error-400', bar: 'bg-error-400' },
};
const SEGMENTS: { band: PirBand; from: number; to: number }[] = [
    { band: 'easy', from: 0, to: PIR_REASONABLE.low },
    { band: 'reasonable', from: PIR_REASONABLE.low, to: PIR_REASONABLE.high },
    { band: 'strained', from: PIR_REASONABLE.high, to: PIR_UNREACHABLE },
    { band: 'unreachable', from: PIR_UNREACHABLE, to: SCALE },
];

// 房貸負擔率 runs 0–80%; the official bands break at 30, 40 and 50.
const BURDEN_SCALE = 80;
const BURDEN_STYLE: Record<BurdenBand, { text: string; bar: string }> = {
    reasonable: { text: 'text-prosperity-700 dark:text-prosperity-400', bar: 'bg-prosperity-400' },
    slightlyHard: { text: 'text-amber-700 dark:text-amber-400', bar: 'bg-amber-300' },
    hard: { text: 'text-amber-800 dark:text-amber-300', bar: 'bg-amber-500' },
    veryHard: { text: 'text-error-700 dark:text-error-400', bar: 'bg-error-400' },
};
const BURDEN_SEGMENTS: { band: BurdenBand; from: number; to: number }[] = [
    { band: 'reasonable', from: 0, to: BURDEN_EDGES[0] },
    { band: 'slightlyHard', from: BURDEN_EDGES[0], to: BURDEN_EDGES[1] },
    { band: 'hard', from: BURDEN_EDGES[1], to: BURDEN_EDGES[2] },
    { band: 'veryHard', from: BURDEN_EDGES[2], to: BURDEN_SCALE },
];
const APPRECIATION_CHOICES = [0, 2, 4] as const;

/** Bands on a bar, with the value marked. Shared by both ratios on the card. */
function BandMeter({ label, value, scale, segments, ticks, valueText }: {
    label: string;
    value: number;
    scale: number;
    segments: { key: string; width: number; bar: string; active: boolean }[];
    ticks: readonly number[];
    valueText: string;
}) {
    const at = (v: number) => `${(Math.min(scale, Math.max(0, v)) / scale) * 100}%`;
    return (
        <div role="meter" aria-label={label} aria-valuemin={0} aria-valuemax={scale}
            aria-valuenow={Math.min(scale, Number(value.toFixed(1)))} aria-valuetext={valueText} className="relative mt-3">
            <div className="flex h-2.5 rounded-full overflow-hidden gap-0.5">
                {segments.map((s) => (
                    <span key={s.key} className={cn('h-full', s.bar, !s.active && 'opacity-40')} style={{ width: `${s.width}%` }} />
                ))}
            </div>
            <span aria-hidden="true" className="absolute -top-1 h-[18px] w-1 -translate-x-1/2 rounded-full bg-gray-900 dark:bg-white ring-2 ring-white dark:ring-gray-800" style={{ left: at(value) }} />
            <div aria-hidden="true" className="relative mt-1.5 h-4 text-xs text-gray-500 dark:text-gray-400 tabular-nums">
                {ticks.map((v) => <span key={v} className="absolute -translate-x-1/2" style={{ left: at(v) }}>{v}</span>)}
            </div>
        </div>
    );
}

// Per-viewer conveniences, kept in this browser only (like the loans payoff
// planner): a target home and a partner's income are typed once, not per visit.
const PRICE_KEY = 'aspiro-pir-price';
const OTHER_INCOME_KEY = 'aspiro-pir-other-income';

function readStored(key: string): number | null {
    try {
        const n = Number(window.localStorage.getItem(key));
        return Number.isFinite(n) && n > 0 ? n : null;
    } catch {
        return null;
    }
}
function writeStored(key: string, value: number | null) {
    try {
        if (value && value > 0) window.localStorage.setItem(key, String(value));
        else window.localStorage.removeItem(key);
    } catch {
        /* private window — the card still works for this visit */
    }
}

interface Props {
    /** The page's current price, followed until a price is typed here. */
    housePrice: number;
    /** Your own monthly income: the page's trailing average. */
    monthlyIncome: number;
    cashFlowBasisMonths?: number;
    /** The loan the page is pricing (the simulator's terms on desktop). */
    terms: Pick<LoanTerms, 'downPaymentPct' | 'buyingCostPct' | 'mortgageRatePct' | 'mortgageTermYears'>;
    /** Your own monthly spending, the page's average: income − this is what you save. */
    monthlyExpenses: number;
    /** What is already put by: the page's liquid funds, net of debt. */
    saved: number;
}

export function PriceToIncomePanel({ housePrice, monthlyIncome, cashFlowBasisMonths = 0, terms, monthlyExpenses, saved }: Props) {
    const { t } = useTranslation('common');
    const { isValueVisible } = usePrivacy();
    const [price, setPrice] = useState<number | null>(null);
    const [otherIncome, setOtherIncome] = useState(0);
    const [appreciation, setAppreciation] = useState<number>(2);

    // Restore after mount: reading storage during render would differ from the server pass.
    useEffect(() => {
        // eslint-disable-next-line react-hooks/set-state-in-effect
        setPrice(readStored(PRICE_KEY));
        setOtherIncome(readStored(OTHER_INCOME_KEY) ?? 0);
    }, []);
    const changePrice = (n: number) => { setPrice(n); writeStored(PRICE_KEY, n); };
    const changeOtherIncome = (n: number) => { setOtherIncome(n); writeStored(OTHER_INCOME_KEY, n); };
    const resetPrice = () => { setPrice(null); writeStored(PRICE_KEY, null); };

    const shownPrice = price ?? housePrice;
    const ownAnnual = Math.max(0, monthlyIncome) * 12;
    const household = ownAnnual + otherIncome;
    const pir = priceToIncome(shownPrice, household);
    const burden = mortgageBurden({ price: shownPrice, annualIncome: household, ...terms });
    const annualSavings = Math.max(0, monthlyIncome - monthlyExpenses) * 12;
    const race = catchUp({ price: shownPrice, ...terms, appreciationPct: appreciation, annualSavings, saved });
    const wan = useWanAmount();
    // "378 萬", the unit housing is quoted in; the space doesn't break, or 萬 wraps alone.
    const money = (v: number) => (isValueVisible ? wan(v).replace(' ', '\u00a0') : '•••');

    return (
        <Card padding="md" clip>
            <h3 className="flex items-center gap-1.5 text-sm font-semibold text-gray-700 dark:text-gray-300">
                <ScaleIcon className="w-4 h-4 shrink-0 text-primary-700 dark:text-primary-400" />
                {t('housing.pir.title', 'Price-to-income ratio')}
            </h3>
            <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
                {t('housing.pir.intro', 'How many years of your whole household income the home costs. 5–8× is reasonable; past that it becomes a pressure.')}
            </p>

            <div className="mt-3 grid grid-cols-2 gap-3">
                <WanField label={t('housing.pir.price', 'House price')} value={shownPrice} onChange={changePrice} isValueVisible={isValueVisible} />
                <WanField label={t('housing.pir.otherIncome', "Partner / family's yearly income")} value={otherIncome} onChange={changeOtherIncome} isValueVisible={isValueVisible} />
            </div>
            {price !== null && price !== housePrice && housePrice > 0 && (
                <button
                    type="button"
                    onClick={resetPrice}
                    className="mt-1 inline-flex items-center min-h-[44px] text-xs font-medium text-primary-700 dark:text-primary-400 hover:underline focus-visible:outline-none focus-visible:underline"
                >
                    {t('housing.pir.usePagePrice', { price: money(housePrice), defaultValue: 'Use the page price ({{price}})' })}
                </button>
            )}
            <p className="mt-2 text-xs text-gray-500 dark:text-gray-400 tabular-nums">
                {t('housing.pir.household', {
                    defaultValue: 'Household income {{total}} a year (yours {{own}}, {{months}}-month average)',
                    total: money(household), own: money(ownAnnual), months: cashFlowBasisMonths || 1,
                })}
            </p>

            {pir ? (
                <div className="mt-4">
                    <div className="flex items-baseline gap-2">
                        <span className={cn('text-4xl font-extrabold tracking-tight tabular-nums', BAND_STYLE[pir.band].text)}>
                            {pir.ratio.toFixed(1)}
                        </span>
                        <span className="text-sm font-semibold text-gray-500 dark:text-gray-400">{t('housing.pir.times', '×')}</span>
                        <span className={cn('ml-auto text-sm font-bold', BAND_STYLE[pir.band].text)}>
                            {t(`housing.pir.band.${pir.band}`)}
                        </span>
                    </div>

                    {/* The four bands, with this home's ratio marked on them. */}
                    <BandMeter
                        label={t('housing.pir.title', 'Price-to-income ratio')}
                        value={pir.ratio}
                        scale={SCALE}
                        segments={SEGMENTS.map((s) => ({ key: s.band, width: ((s.to - s.from) / SCALE) * 100, bar: BAND_STYLE[s.band].bar, active: s.band === pir.band }))}
                        ticks={[PIR_REASONABLE.low, PIR_REASONABLE.high, PIR_UNREACHABLE]}
                        valueText={`${pir.ratio.toFixed(1)} · ${t(`housing.pir.band.${pir.band}`)}`}
                    />

                    <ul className="mt-3 space-y-1.5 text-sm text-gray-700 dark:text-gray-300">
                        <li>
                            {t('housing.pir.fitPrice', {
                                defaultValue: 'On this income a reasonable home costs {{low}}–{{high}}.',
                                low: money(pir.reasonableLow), high: money(pir.reasonableHigh),
                            })}
                        </li>
                        {pir.ratio > PIR_REASONABLE.high && (
                            <li>
                                {t('housing.pir.fitIncome', {
                                    defaultValue: 'To bring this home to 8×, the household needs {{income}} a year.',
                                    income: money(pir.incomeFor8x),
                                })}
                            </li>
                        )}
                    </ul>
                </div>
            ) : (
                <p className="mt-4 text-sm text-gray-500 dark:text-gray-400">
                    {t('housing.pir.noIncome', 'Record some income, or type a household income, to see the ratio.')}
                </p>
            )}

            {burden && (
                <section className="mt-5 pt-4 border-t border-gray-200 dark:border-gray-700" aria-labelledby="pir-burden">
                    <h4 id="pir-burden" className="text-sm font-semibold text-gray-700 dark:text-gray-300">
                        {t('housing.burden.title', 'Mortgage burden')}
                    </h4>
                    <p className="mt-1 text-xs text-gray-500 dark:text-gray-400 tabular-nums">
                        {t('housing.burden.basis', {
                            defaultValue: '{{down}}% down, {{rate}}% over {{years}} years: {{payment}} a month, against household income',
                            down: terms.downPaymentPct, rate: terms.mortgageRatePct, years: terms.mortgageTermYears,
                            payment: isValueVisible ? formatTWD(burden.payment) : '•••',
                        })}
                    </p>
                    <div className="mt-3 flex items-baseline gap-2">
                        <span className={cn('text-4xl font-extrabold tracking-tight tabular-nums', BURDEN_STYLE[burden.band].text)}>
                            {burden.pct.toFixed(1)}
                        </span>
                        <span className="text-sm font-semibold text-gray-500 dark:text-gray-400">%</span>
                        <span className={cn('ml-auto text-sm font-bold', BURDEN_STYLE[burden.band].text)}>
                            {t(`housing.burden.band.${burden.band}`)}
                        </span>
                    </div>
                    <BandMeter
                        label={t('housing.burden.title', 'Mortgage burden')}
                        value={burden.pct}
                        scale={BURDEN_SCALE}
                        segments={BURDEN_SEGMENTS.map((s) => ({ key: s.band, width: ((s.to - s.from) / BURDEN_SCALE) * 100, bar: BURDEN_STYLE[s.band].bar, active: s.band === burden.band }))}
                        ticks={BURDEN_EDGES}
                        valueText={`${burden.pct.toFixed(1)}% · ${t(`housing.burden.band.${burden.band}`)}`}
                    />
                    <p className="mt-2 text-xs text-gray-500 dark:text-gray-400">
                        {t('housing.burden.standard', 'Ministry of the Interior: up to 30% is reasonably affordable, past 50% very hard.')}
                    </p>
                    {burden.grace && (
                        <p className="mt-2 text-sm text-gray-700 dark:text-gray-300 tabular-nums">
                            {t('housing.burden.grace', {
                                defaultValue: 'With a {{years}}-year interest-only start: {{first}} a month ({{firstPct}}%), then {{after}} ({{afterPct}}%, {{band}}).',
                                years: burden.grace.years,
                                first: isValueVisible ? formatTWD(burden.grace.payment) : '•••',
                                firstPct: burden.grace.pct.toFixed(1),
                                after: isValueVisible ? formatTWD(burden.grace.after) : '•••',
                                afterPct: burden.grace.afterPct.toFixed(1),
                                band: t(`housing.burden.band.${burden.grace.afterBand}`),
                            })}
                        </p>
                    )}
                </section>
            )}

            {race && (
                <section className="mt-5 pt-4 border-t border-gray-200 dark:border-gray-700" aria-labelledby="pir-race">
                    <h4 id="pir-race" className="text-sm font-semibold text-gray-700 dark:text-gray-300">
                        {t('housing.race.title', 'Can your saving keep up with prices?')}
                    </h4>
                    <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                        {t('housing.race.cash', {
                            defaultValue: 'Cash needed at purchase ({{down}}% down + {{costs}}% buying costs): {{cash}}. It grows with the price.',
                            down: terms.downPaymentPct, costs: terms.buyingCostPct, cash: money(race.cashNeeded),
                        })}
                    </p>
                    <div role="group" aria-label={t('housing.race.growth', 'House prices rise a year')} className="mt-3 flex items-center gap-2">
                        <span className="text-xs font-medium text-gray-600 dark:text-gray-400">{t('housing.race.growth', 'House prices rise a year')}</span>
                        <div className="ml-auto grid grid-cols-3 gap-1 p-1 rounded-xl bg-gray-100 dark:bg-gray-700/60">
                            {APPRECIATION_CHOICES.map((g) => (
                                <button key={g} type="button" aria-pressed={appreciation === g} onClick={() => setAppreciation(g)}
                                    className={cn('min-h-[44px] min-w-[52px] rounded-lg text-xs font-bold tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400',
                                        appreciation === g ? 'bg-white dark:bg-gray-800 text-gray-900 dark:text-white shadow-sm' : 'text-gray-600 dark:text-gray-300')}>
                                    {g}%
                                </button>
                            ))}
                        </div>
                    </div>
                    <dl className="mt-3 grid grid-cols-2 gap-3 text-sm">
                        <div className="rounded-xl bg-gray-50 dark:bg-gray-900/40 px-3 py-2">
                            <dt className="text-xs text-gray-500 dark:text-gray-400">{t('housing.race.youSave', 'You save a year')}</dt>
                            <dd className="font-bold tabular-nums text-gray-900 dark:text-white">{money(race.annualSavings)}</dd>
                        </div>
                        <div className="rounded-xl bg-gray-50 dark:bg-gray-900/40 px-3 py-2">
                            <dt className="text-xs text-gray-500 dark:text-gray-400">{t('housing.race.targetGrows', 'The target grows a year')}</dt>
                            <dd className="font-bold tabular-nums text-gray-900 dark:text-white">{money(race.targetGrowth)}</dd>
                        </div>
                    </dl>
                    <div
                        role="progressbar"
                        aria-label={t('housing.race.savedLabel', 'Liquid funds against the cash needed')}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={Math.round(Math.min(100, (Math.max(0, saved) / race.cashNeeded) * 100))}
                        className="mt-3 h-2 rounded-full bg-gray-100 dark:bg-gray-700 overflow-hidden"
                    >
                        <div className="h-full rounded-full bg-prosperity-500" style={{ width: `${Math.min(100, (Math.max(0, saved) / race.cashNeeded) * 100)}%` }} />
                    </div>
                    <p className="mt-1 text-xs text-gray-500 dark:text-gray-400 tabular-nums">
                        {t('housing.race.saved', {
                            defaultValue: 'Liquid funds {{saved}} of {{cash}} ({{pct}}%)',
                            saved: money(Math.max(0, saved)), cash: money(race.cashNeeded),
                            pct: Math.round(Math.min(100, (Math.max(0, saved) / race.cashNeeded) * 100)),
                        })}
                    </p>
                    <p className={cn('mt-3 text-sm font-semibold',
                        race.years === null ? 'text-error-700 dark:text-error-400' : 'text-prosperity-700 dark:text-prosperity-400')}>
                        {race.years === 0
                            ? t('housing.race.done', 'You already hold the cash needed.')
                            : race.years !== null
                                ? t('housing.race.years', {
                                    defaultValue: 'At this pace you have it in about {{years}} years (the target is {{future}} by then).',
                                    years: race.years, future: money(race.cashNeeded * Math.pow(1 + appreciation / 100, race.years)),
                                })
                                : t('housing.race.never', 'At this pace the target moves away faster than you approach it: save more, or aim for a lower price.')}
                    </p>
                    <p className="mt-2 text-xs text-gray-500 dark:text-gray-400">
                        {t('housing.race.note', 'Saved = your liquid funds net of debt; saving = your own income minus spending, no investment return. A partner’s saving is not counted.')}
                    </p>
                </section>
            )}
        </Card>
    );
}
