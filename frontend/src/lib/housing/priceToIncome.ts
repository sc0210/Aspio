/**
 * House price-to-income ratio (房價所得比): the price over a year of household
 * income, i.e. how many years of the whole income the home costs. 5–8 is the
 * reasonable band; past 8 the loan becomes a strain, past 12 out of reach.
 */
import { calcAmortization } from '@/lib/finance/amortization';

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

/**
 * 房貸負擔率 (内政部): the monthly mortgage payment over household monthly income.
 * Its official bands: up to 30% reasonable, 30–40% slightly hard, 40–50% hard,
 * past 50% very hard.
 */
export type BurdenBand = 'reasonable' | 'slightlyHard' | 'hard' | 'veryHard';
export const BURDEN_EDGES = [30, 40, 50] as const;

export function burdenBandOf(pct: number): BurdenBand {
    if (pct <= BURDEN_EDGES[0]) return 'reasonable';
    if (pct <= BURDEN_EDGES[1]) return 'slightlyHard';
    if (pct <= BURDEN_EDGES[2]) return 'hard';
    return 'veryHard';
}

export interface MortgageBurden {
    loan: number;
    payment: number;
    pct: number;
    band: BurdenBand;
    /** With an interest-only start (青安: 5 years): what is paid during it and after it. */
    grace: { years: number; payment: number; pct: number; after: number; afterPct: number; afterBand: BurdenBand } | null;
}

interface BurdenInputs {
    price: number;
    annualIncome: number;
    downPaymentPct: number;
    mortgageRatePct: number;
    mortgageTermYears: number;
    graceYears?: number;
}

export function mortgageBurden({ price, annualIncome, downPaymentPct, mortgageRatePct, mortgageTermYears, graceYears = 5 }: BurdenInputs): MortgageBurden | null {
    const loan = price * (1 - downPaymentPct / 100);
    if (!(loan > 0) || !(annualIncome > 0)) return null;
    const monthlyIncome = annualIncome / 12;
    const share = (p: number) => (p / monthlyIncome) * 100;
    const payment = calcAmortization({ principal: loan, annualRatePct: mortgageRatePct, termYears: mortgageTermYears }).monthlyPayment;
    let grace: MortgageBurden['grace'] = null;
    if (graceYears > 0 && mortgageTermYears > graceYears) {
        const interestOnly = (loan * mortgageRatePct) / 100 / 12;
        const after = calcAmortization({ principal: loan, annualRatePct: mortgageRatePct, termYears: mortgageTermYears - graceYears }).monthlyPayment;
        grace = { years: graceYears, payment: interestOnly, pct: share(interestOnly), after, afterPct: share(after), afterBand: burdenBandOf(share(after)) };
    }
    return { loan, payment, pct: share(payment), band: burdenBandOf(share(payment)), grace };
}

/**
 * Can saving keep up with prices? The cash needed at purchase (down payment +
 * buying costs) grows with the home's price, so a goal can move away faster
 * than it is approached. Steps year by year: the target compounds at
 * `appreciationPct`, savings add up without investment return (the down
 * payment should sit somewhere safe as the date nears). Null years: not
 * within 50 years at this pace.
 */
export interface CatchUp {
    cashNeeded: number;
    /** How much the cash needed grows in the first year. */
    targetGrowth: number;
    annualSavings: number;
    gap: number;
    years: number | null;
}

export function catchUp({ price, downPaymentPct, buyingCostPct, appreciationPct, annualSavings, saved }: {
    price: number; downPaymentPct: number; buyingCostPct: number; appreciationPct: number; annualSavings: number; saved: number;
}): CatchUp | null {
    if (!(price > 0)) return null;
    const cashNeeded = (price * (downPaymentPct + buyingCostPct)) / 100;
    const g = appreciationPct / 100;
    const savings = Math.max(0, annualSavings);
    const have = Math.max(0, saved);
    let years: number | null = null;
    for (let t = 0; t <= 50; t++) {
        if (have + savings * t >= cashNeeded * Math.pow(1 + g, t)) { years = t; break; }
    }
    return { cashNeeded, targetGrowth: cashNeeded * g, annualSavings: savings, gap: Math.max(0, cashNeeded - have), years };
}
