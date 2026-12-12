/** Where an edit lands afterwards: an in-app transactions view, intact, and nothing else. */
import { safeReturnTo } from '@/lib/transactions/returnTo';

describe('safeReturnTo', () => {
  it('keeps an encoded & inside the list query, as searchParams.get() hands it over', () => {
    // The edit link carried returnTo=%2Ftransactions%3F...category%3DFood%2B%2526%2BDining;
    // get() decodes that once, to this. A second decode split the category at the &.
    const value = new URLSearchParams(
      `returnTo=${encodeURIComponent('/transactions?type=expense&category=Food+%26+Dining')}`,
    ).get('returnTo');
    const back = safeReturnTo(value);
    expect(back).toBe('/transactions?type=expense&category=Food+%26+Dining');
    expect(new URLSearchParams(back.split('?')[1]).get('category')).toBe('Food & Dining');
  });

  it('refuses anywhere but the transactions list', () => {
    expect(safeReturnTo('https://evil.example/transactions')).toBe('/transactions');
    expect(safeReturnTo('//evil.example/transactions')).toBe('/transactions');
    expect(safeReturnTo('/\\evil.example')).toBe('/transactions');
    expect(safeReturnTo('/settings')).toBe('/transactions');
    expect(safeReturnTo('%2F%2Fevil.example')).toBe('/transactions');
    expect(safeReturnTo(null)).toBe('/transactions');
  });
});
