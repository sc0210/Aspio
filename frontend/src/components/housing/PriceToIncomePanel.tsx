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
import { priceToIncome, PIR_REASONABLE, PIR_UNREACHABLE, type PirBand } from '@/lib/housing/priceToIncome';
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
}

export function PriceToIncomePanel({ housePrice, monthlyIncome, cashFlowBasisMonths = 0 }: Props) {
    const { t } = useTranslation('common');
    const { isValueVisible } = usePrivacy();
    const [price, setPrice] = useState<number | null>(null);
    const [otherIncome, setOtherIncome] = useState(0);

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
                    <div
                        role="meter"
                        aria-label={t('housing.pir.title', 'Price-to-income ratio')}
                        aria-valuemin={0}
                        aria-valuemax={SCALE}
                        aria-valuenow={Math.min(SCALE, Number(pir.ratio.toFixed(1)))}
                        aria-valuetext={`${pir.ratio.toFixed(1)} · ${t(`housing.pir.band.${pir.band}`)}`}
                        className="relative mt-3"
                    >
                        <div className="flex h-2.5 rounded-full overflow-hidden gap-0.5">
                            {SEGMENTS.map((s) => (
                                <span key={s.band} className={cn('h-full', BAND_STYLE[s.band].bar, s.band !== pir.band && 'opacity-40')} style={{ width: `${((s.to - s.from) / SCALE) * 100}%` }} />
                            ))}
                        </div>
                        <span
                            aria-hidden="true"
                            className="absolute -top-1 h-[18px] w-1 -translate-x-1/2 rounded-full bg-gray-900 dark:bg-white ring-2 ring-white dark:ring-gray-800"
                            style={{ left: `${(Math.min(SCALE, pir.ratio) / SCALE) * 100}%` }}
                        />
                        <div aria-hidden="true" className="relative mt-1.5 h-4 text-xs text-gray-500 dark:text-gray-400 tabular-nums">
                            {[PIR_REASONABLE.low, PIR_REASONABLE.high, PIR_UNREACHABLE].map((v) => (
                                <span key={v} className="absolute -translate-x-1/2" style={{ left: `${(v / SCALE) * 100}%` }}>{v}</span>
                            ))}
                        </div>
                    </div>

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
        </Card>
    );
}
