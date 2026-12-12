import { unlocks } from '@/lib/housing/priceMap';
import map from '@/data/housingMap.json';

const r = (id: string, median: number | null, n = 100) => ({ id, name: id, median, n });

it('unlocks every region priced within your buying power, and names the next one', () => {
  const u = unlocks([r('A', 24e6), r('C', 6.15e6), r('G', 7.35e6), r('Z', null, 0)], 7.5e6);
  expect(u.unlocked.map((x) => x.id)).toEqual(['G', 'C']); // dearest first
  expect(u.locked.map((x) => x.id)).toEqual(['A']);
  expect(u.next).toEqual({ region: expect.objectContaining({ id: 'A' }), gap: 16.5e6 });
});

it('a region priced exactly at your buying power is unlocked', () => {
  expect(unlocks([r('X', 7e6)], 7e6).unlocked).toHaveLength(1);
});

it('with no buying power, everything priced is locked and the cheapest is next', () => {
  const u = unlocks([r('A', 24e6), r('C', 6.15e6)], 0);
  expect(u.unlocked).toHaveLength(0);
  expect(u.next!.region.id).toBe('C');
});

it('leaves thin regions out of the score: a few odd sales are no home price', () => {
  const u = unlocks([{ ...r('峨眉鄉', 1.5e6, 9), sparse: true }, { ...r('橫山鄉', 6.4e6, 8), sparse: true }, r('竹東鎮', 9.42e6)], 3e6);
  expect(u.unlocked).toHaveLength(0);
  expect(u.next!.region.id).toBe('竹東鎮');
  expect(u.thin.map((x) => x.id)).toEqual(['峨眉鄉', '橫山鄉']);
});

describe('the built map data', () => {
  it('has all 22 counties drawn, priced from real sales, and 新竹縣 townships', () => {
    expect(map.counties).toHaveLength(22);
    expect(map.counties.every((c) => c.d.startsWith('M'))).toBe(true);
    expect(map.counties.filter((c) => c.median).length).toBeGreaterThanOrEqual(20);
    expect(map.towns.J.length).toBe(13);
    expect(map.sales).toBeGreaterThan(10_000);
  });
});
