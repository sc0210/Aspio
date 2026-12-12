import { bandOf, priceToIncome } from '@/lib/housing/priceToIncome';

it('divides the price by a year of household income', () => {
  const r = priceToIncome(15_000_000, 1_500_000)!;
  expect(r.ratio).toBe(10);
  expect(r.band).toBe('strained');
  expect(r.reasonableLow).toBe(7_500_000);
  expect(r.reasonableHigh).toBe(12_000_000);
  expect(r.incomeFor8x).toBe(1_875_000);
});

it('bands at 5, 8 and 12, each edge inside the lower band', () => {
  expect([3, 5, 5.1, 8, 8.1, 12, 12.1].map(bandOf))
    .toEqual(['easy', 'easy', 'reasonable', 'reasonable', 'strained', 'strained', 'unreachable']);
});

it('has no ratio without a price or an income', () => {
  expect(priceToIncome(0, 1_000_000)).toBeNull();
  expect(priceToIncome(10_000_000, 0)).toBeNull();
});

import { burdenBandOf, catchUp, mortgageBurden } from '@/lib/housing/priceToIncome';

describe('房貸負擔率', () => {
  it("uses the official bands, each edge inside the lower band", () => {
    expect([20, 30, 30.1, 40, 40.1, 50, 50.1].map(burdenBandOf))
      .toEqual(['reasonable', 'reasonable', 'slightlyHard', 'slightlyHard', 'hard', 'hard', 'veryHard']);
  });

  it('divides the monthly payment by monthly household income', () => {
    // 1000萬, 30% down → 700萬 loan; 2.1% over 30 years ≈ 26,225/month; income 100萬/yr.
    const b = mortgageBurden({ price: 10_000_000, annualIncome: 1_000_000, downPaymentPct: 30, mortgageRatePct: 2.1, mortgageTermYears: 30 })!;
    expect(b.loan).toBe(7_000_000);
    expect(b.payment).toBeCloseTo(26_225, 0);
    expect(b.pct).toBeCloseTo(31.46, 1);
    expect(b.band).toBe('slightlyHard');
  });

  it('shows the interest-only start and the larger payment after it', () => {
    const b = mortgageBurden({ price: 10_000_000, annualIncome: 1_000_000, downPaymentPct: 30, mortgageRatePct: 2.1, mortgageTermYears: 30 })!;
    expect(b.grace!.payment).toBeCloseTo(12_250, 0); // 700萬 × 2.1% / 12
    expect(b.grace!.after).toBeGreaterThan(b.payment); // 25 years left to repay the same loan
    expect(b.grace!.afterPct).toBeGreaterThan(b.pct);
  });

  it('has nothing to say without a loan or an income', () => {
    expect(mortgageBurden({ price: 10_000_000, annualIncome: 0, downPaymentPct: 30, mortgageRatePct: 2, mortgageTermYears: 30 })).toBeNull();
    expect(mortgageBurden({ price: 10_000_000, annualIncome: 1e6, downPaymentPct: 100, mortgageRatePct: 2, mortgageTermYears: 30 })).toBeNull();
  });
});

describe('追得上房價嗎', () => {
  const base = { price: 25_000_000, downPaymentPct: 30, buyingCostPct: 3, appreciationPct: 2 };

  it('the cash needed grows with the price', () => {
    const c = catchUp({ ...base, annualSavings: 0, saved: 0 })!;
    expect(c.cashNeeded).toBe(8_250_000);
    expect(c.targetGrowth).toBe(165_000);
  });

  it('counts the years until savings overtake a rising target', () => {
    // 100萬 a year from 300萬 toward 825萬 growing 2%: year 7 is the first to cover it.
    expect(catchUp({ ...base, annualSavings: 1_000_000, saved: 3_000_000 })!.years).toBe(7);
  });

  it('never catches up when savings trail the growth', () => {
    expect(catchUp({ ...base, annualSavings: 100_000, saved: 1_000_000 })!.years).toBeNull();
  });

  it('is already there when the money is saved', () => {
    expect(catchUp({ ...base, annualSavings: 0, saved: 9_000_000 })!.years).toBe(0);
  });
});
