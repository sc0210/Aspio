/**
 * House price-to-income ratio (房價所得比): the price over a year of household
 * income, i.e. how many years of the whole income the home costs. 5–8 is the
 * reasonable band; past 8 the loan becomes a strain, past 12 out of reach.
 */
export type PirBand = 'easy' | 'reasonable' | 'strained' | 'unreachable';

export const PIR_REASONABLE = { low: 5, high: 8 } as const;
export const PIR_UNREACHABLE = 12;

export interface PriceToIncome {
    ratio: number;
    band: PirBand;
    /** The price range a 5–8× ratio allows on this income. */
    reasonableLow: number;
    reasonableHigh: number;
    /** Household income that would bring this price to 8×. */
    incomeFor8x: number;
}

export function bandOf(ratio: number): PirBand {
    if (ratio <= PIR_REASONABLE.low) return 'easy';
    if (ratio <= PIR_REASONABLE.high) return 'reasonable';
    if (ratio <= PIR_UNREACHABLE) return 'strained';
    return 'unreachable';
}

/** Null without both a price and an income: a ratio over nothing means nothing. */
export function priceToIncome(price: number, annualIncome: number): PriceToIncome | null {
    if (!(price > 0) || !(annualIncome > 0)) return null;
    const ratio = price / annualIncome;
    return {
        ratio,
        band: bandOf(ratio),
        reasonableLow: annualIncome * PIR_REASONABLE.low,
        reasonableHigh: annualIncome * PIR_REASONABLE.high,
        incomeFor8x: price / PIR_REASONABLE.high,
    };
}
