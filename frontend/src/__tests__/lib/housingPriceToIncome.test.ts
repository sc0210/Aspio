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
