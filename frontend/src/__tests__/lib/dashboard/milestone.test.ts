import { nextMilestone } from '@/lib/dashboard/milestone';

it('aims for the next round figure, with steps that grow with the total', () => {
  expect(nextMilestone(1_255_000)).toEqual({ next: 1_500_000, prev: 1_000_000, remaining: 245_000, pct: 51 });
  expect(nextMilestone(420_000)).toMatchObject({ next: 500_000, prev: 400_000 });
  expect(nextMilestone(7_300_000)).toMatchObject({ next: 8_000_000 });
  expect(nextMilestone(25_000_000)).toMatchObject({ next: 30_000_000 });
});

it('a figure exactly on a milestone aims at the one after it', () => {
  expect(nextMilestone(1_000_000)).toMatchObject({ next: 1_500_000, pct: 0 });
});

it('has nothing to aim for at zero or in debt', () => {
  expect(nextMilestone(0)).toBeNull();
  expect(nextMilestone(-50_000)).toBeNull();
});
