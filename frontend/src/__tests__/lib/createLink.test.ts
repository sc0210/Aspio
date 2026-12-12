import { createLinkDefaults } from '@/lib/goals/createLink';

describe('createLinkDefaults (/goals?create=…)', () => {
  it("opens Create for '1' and a prefilled retirement goal for 'retirement'", () => {
    expect(createLinkDefaults('1')).toEqual({ open: true });
    const retirement = createLinkDefaults('retirement');
    expect(retirement.open).toBe(true);
    expect(retirement.returnToPortfolio).toBe(true);
    expect(retirement.defaults?.category).toBe('retirement');
  });

  it("opens a down-payment goal for 'house:<TWD>', sized when the amount is valid", () => {
    expect(createLinkDefaults('house:4950000').defaults).toMatchObject({ category: 'house_down_payment', target_amount: 4_950_000 });
    expect(createLinkDefaults('house').defaults?.target_amount).toBeUndefined();
    expect(createLinkDefaults('house:abc').defaults?.target_amount).toBeUndefined();
    expect(createLinkDefaults('house:-5').defaults?.target_amount).toBeUndefined();
  });

  it('opens nothing otherwise', () => {
    expect(createLinkDefaults(null).open).toBe(false);
    expect(createLinkDefaults('0').open).toBe(false);
  });
});
