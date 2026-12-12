import { fundProgress } from '@/lib/housing/downPaymentFund';

const base = { fund: 1_000_000, cashNeeded: 5_000_000, months: 24, monthlySaving: 150_000 };

it('scores the fund against the cash the house needs and prices the target date', () => {
  const p = fundProgress(base);
  expect(p.pct).toBe(20);
  expect(p.gap).toBe(4_000_000);
  expect(p.perMonth).toBeCloseTo(166_667, 0);
  expect(p.onPace).toBe(false); // 15萬 a month vs the 16.7萬 the date asks for
  expect(p.monthsAtPace).toBeCloseTo(26.67, 1);
});

it('on pace when today’s saving covers the monthly need', () => {
  expect(fundProgress({ ...base, monthlySaving: 200_000 }).onPace).toBe(true);
});

it('with no target date there is no monthly need, only the pace', () => {
  const p = fundProgress({ ...base, months: null });
  expect(p.perMonth).toBeNull();
  expect(p.onPace).toBeNull();
  expect(p.monthsAtPace).toBeCloseTo(26.67, 1);
});

it('a date under a month away asks for the whole gap, not more', () => {
  expect(fundProgress({ ...base, months: 0.25 }).perMonth).toBe(4_000_000);
});

it('a passed date with money left is overdue', () => {
  const p = fundProgress({ ...base, months: -2 });
  expect(p.overdue).toBe(true);
  expect(p.perMonth).toBeNull();
});

it('the target day itself (0 months) is not overdue', () => {
  expect(fundProgress({ ...base, months: 0 }).overdue).toBe(false);
  expect(fundProgress({ ...base, months: 0 }).perMonth).toBe(4_000_000); // still due: the whole gap
});

it('a full fund is reached: 100%, nothing left, never overdue', () => {
  const p = fundProgress({ ...base, fund: 6_000_000, months: -1 });
  expect(p).toMatchObject({ pct: 100, gap: 0, reached: true, overdue: false, perMonth: null, monthsAtPace: 0 });
});

it('not saving at all means no pace, not "never" as a number', () => {
  expect(fundProgress({ ...base, monthlySaving: -5_000 }).monthsAtPace).toBeNull();
});
