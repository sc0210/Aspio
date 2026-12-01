import type { SplitOut } from '@/shared/types';
import {
  EMPTY_FILTER, NO_CATEGORY, byCategory, isFiltered, byMonth, currenciesByUse, filterOptions, filterSplits, frontedByPartner, partnerLabels, shiftMonth,
  monthLabel, owedByBill, splitsCsv, summarize,
} from '@/components/savings/sharedSpendingStats';

let n = 0;
const split = (over: Partial<SplitOut>): SplitOut => ({
  id: `s${++n}`, connection_id: 'c1', description: 'Dinner', total_amount: 1000, currency: 'TWD',
  split_date: '2026-11-06', category_id: 'cat', category_name: 'Dining', method: 'equal', status: 'active',
  payer_is_me: true, created_by_me: true, partner_name: 'Bob', my_share: 500, partner_share: 500,
  my_share_status: 'accepted', partner_share_status: 'accepted', my_transaction_id: null, ...over,
});

const SPLITS = [
  split({}),
  split({ total_amount: 3000, my_share: 1000, partner_share: 2000, category_name: 'Groceries', payer_is_me: false }),
  split({ split_date: '2026-10-20', total_amount: 600, my_share: 300, partner_share: 300 }),
  split({ status: 'proposed', total_amount: 9999, my_share: 5000, partner_share: 4999 }), // not counted yet
  split({ status: 'voided', total_amount: 7777, my_share: 3888, partner_share: 3889 }),   // cancelled
  split({ currency: 'USD', total_amount: 40, my_share: 20, partner_share: 20 }),
];

describe('sharedSpendingStats', () => {
  it('steps months across a year boundary', () => {
    expect(shiftMonth('2026-01', -1)).toBe('2025-12');
    expect(shiftMonth('2026-12', 1)).toBe('2027-01');
  });

  it('counts only accepted bills, in one currency, for the month', () => {
    expect(summarize(SPLITS, 'TWD', '2026-11')).toEqual({
      count: 2, total: 4000, mine: 1500, partner: 2500, iFronted: 1000, partnerFronted: 3000,
    });
    expect(summarize(SPLITS, 'TWD', null).total).toBe(4600);
    expect(summarize(SPLITS, 'USD', null).total).toBe(40);
  });

  it('orders currencies by use', () => {
    expect(currenciesByUse(SPLITS)).toEqual(['TWD', 'USD']);
  });

  it('totals categories largest first, with your part', () => {
    expect(byCategory(SPLITS, 'TWD', null)).toEqual([
      { name: 'Groceries', total: 3000, mine: 1000 },
      { name: 'Dining', total: 1600, mine: 800 },
    ]);
    expect(byCategory([split({ category_name: null })], 'TWD', null)[0].name).toBeNull();
  });

  it('gives every month in the window, empty ones as 0', () => {
    expect(byMonth(SPLITS, 'TWD', '2026-11', 3)).toEqual([
      { month: '2026-09', mine: 0, partner: 0 },
      { month: '2026-10', mine: 300, partner: 300 },
      { month: '2026-11', mine: 1500, partner: 2500 },
    ]);
  });

  it('sums cents without float drift', () => {
    const tiny = [split({ total_amount: 0.1, my_share: 0.1, partner_share: 0 }), split({ total_amount: 0.2, my_share: 0.2, partner_share: 0 })];
    expect(summarize(tiny, 'TWD', null).total).toBe(0.3);
  });

  it('filters by month, category, status, payer and text', () => {
    const ids = (f: Partial<typeof EMPTY_FILTER>) => filterSplits(SPLITS, { ...EMPTY_FILTER, ...f }).map((s) => s.total_amount);
    expect(ids({})).toHaveLength(SPLITS.length);
    expect(ids({ month: '2026-10' })).toEqual([600]);
    expect(ids({ category: 'Groceries' })).toEqual([3000]);
    expect(ids({ status: 'voided' })).toEqual([7777]);
    expect(ids({ payer: 'partner' })).toEqual([3000]);
    expect(ids({ query: 'BOB', month: '2026-10' })).toEqual([600]);
    expect(filterSplits([split({ category_name: null }), split({})], { ...EMPTY_FILTER, category: NO_CATEGORY })).toHaveLength(1);
  });

  it('offers the months newest first and the categories in order', () => {
    expect(filterOptions(SPLITS)).toEqual({
      months: ['2026-11', '2026-10'], categories: ['Dining', 'Groceries'], uncategorised: false,
      partners: [{ connectionId: 'c1', name: 'Bob' }],
    });
  });

  it('writes CSV that quotes and defuses what a spreadsheet would misread', () => {
    const csv = splitsCsv([split({ description: '=HYPERLINK("x"), dinner', partner_name: '小明' })]);
    const [header, row] = csv.split('\n');
    expect(header).toBe('Date,Description,Category,Partner,Paid by,Status,Currency,Total,My share,Partner share');
    expect(row).toBe(`2026-11-06,"'=HYPERLINK(""x""), dinner",Dining,小明,Me,active,TWD,1000,500,500`);
  });

  it('defuses formulas hidden behind spaces, tabs or a carriage return', () => {
    for (const description of ['  =1+1', '\t=1+1', '\rcmd', '@SUM(A1)', '-2+3']) {
      const cell = splitsCsv([split({ description })]).split('\n')[1].split(',')[1];
      expect(cell.replace(/^"/, '').startsWith("'")).toBe(true);
    }
    expect(splitsCsv([split({ description: 'Dinner - Tokyo' })]).split('\n')[1]).toContain(',Dinner - Tokyo,');
  });

  it('writes the status and category through the labels it is given', () => {
    const row = splitsCsv([split({ status: 'voided' })], undefined, {
      me: '我', partner: '夥伴', status: (s) => (s === 'voided' ? '已取消' : s), category: (n) => (n === 'Dining' ? '餐飲' : n),
    }).split('\n')[1];
    expect(row).toBe('2026-11-06,Dinner,餐飲,Bob,我,已取消,TWD,1000,500,500');
  });

  it('keeps a chosen month and category in the menus after their bills are gone', () => {
    const opts = filterOptions([split({})], { month: '2025-01', category: 'Utilities' });
    expect(opts.months).toEqual(['2026-11', '2025-01']);
    expect(opts.categories).toEqual(['Dining', 'Utilities']);
    expect(filterOptions([split({})], { month: '', category: NO_CATEGORY }).uncategorised).toBe(true);
  });

  it('names a month in the reader\'s language', () => {
    expect(monthLabel('2026-11', 'en')).toBe('November 2026');
    expect(monthLabel('2026-11', 'en', 'short')).toBe('Nov');
  });

  describe('more than one partner', () => {
    const BOB = { connection_id: 'c1', partner_name: 'Bob' };
    const AMY = { connection_id: 'c2', partner_name: 'Amy' };
    // A second partner who shares Bob's name: told apart by connection, not by name.
    const BOB2 = { connection_id: 'c3', partner_name: 'Bob' };
    const MIXED = [
      split({ ...BOB, total_amount: 1000, payer_is_me: false }),
      split({ ...AMY, total_amount: 400, payer_is_me: false }),
      split({ ...AMY, total_amount: 250, payer_is_me: true }),
      split({ ...BOB2, total_amount: 80, payer_is_me: false }),
      split({ ...AMY, total_amount: 9999, payer_is_me: false, status: 'proposed' }), // not accepted yet
    ];

    it('filters to one partner by connection, even when two share a name', () => {
      const amounts = (partner: string) => filterSplits(MIXED, { ...EMPTY_FILTER, partner }).map((s) => s.total_amount);
      expect(amounts('c2')).toEqual([400, 250, 9999]);
      expect(amounts('c1')).toEqual([1000]);
      expect(amounts('c3')).toEqual([80]);
    });

    it('lists each partner once, by name, and keeps a chosen one whose bills are gone', () => {
      expect(filterOptions(MIXED).partners).toEqual([
        { connectionId: 'c2', name: 'Amy' }, { connectionId: 'c1', name: 'Bob' }, { connectionId: 'c3', name: 'Bob (2)' },
      ]);
      expect(filterOptions([split(BOB)], { ...EMPTY_FILTER, partner: 'gone' }).partners)
        .toEqual([{ connectionId: 'c1', name: 'Bob' }, { connectionId: 'gone', name: null }]);
    });

    it('splits what partners paid up front by partner, largest first, accepted bills only', () => {
      expect(frontedByPartner(MIXED, 'TWD', '2026-11')).toEqual([
        { connectionId: 'c1', name: 'Bob', amount: 1000 },
        { connectionId: 'c2', name: 'Amy', amount: 400 },
        { connectionId: 'c3', name: 'Bob (2)', amount: 80 },
      ]);
      expect(frontedByPartner(MIXED, 'TWD', '2026-10')).toEqual([]);
    });

    it('numbers partners who share a name, in connection order', () => {
      const labels = partnerLabels([...MIXED, split({ connection_id: 'c0', partner_name: 'Bob' })]);
      expect([...labels].sort(([a], [b]) => a.localeCompare(b))).toEqual([
        ['c0', 'Bob'], ['c1', 'Bob (2)'], ['c2', 'Amy'], ['c3', 'Bob (3)'],
      ]);
    });

    it('keeps a partner\'s label when the list is narrowed to them', () => {
      const labels = partnerLabels(MIXED);
      const onlyC3 = filterSplits(MIXED, { ...EMPTY_FILTER, partner: 'c3' });
      // Numbered from the narrowed list alone, Bob (2) would read plain "Bob".
      expect(frontedByPartner(onlyC3, 'TWD', '2026-11', labels)).toEqual([{ connectionId: 'c3', name: 'Bob (2)', amount: 80 }]);
      expect(filterOptions(onlyC3, { ...EMPTY_FILTER, partner: 'c3' }, labels).partners)
        .toEqual([{ connectionId: 'c3', name: 'Bob (2)' }]);
      // A chosen partner with no bill on a narrowed list keeps their name too.
      expect(filterOptions([], { ...EMPTY_FILTER, partner: 'c2' }, labels).partners).toEqual([{ connectionId: 'c2', name: 'Amy' }]);
    });

    it('counts a partner choice as a filter', () => {
      expect(isFiltered({ ...EMPTY_FILTER, partner: 'c2' })).toBe(true);
    });
  });
});

describe('owedByBill', () => {
  const bal = (net: number, currency = 'TWD', connection_id = 'c1') => ({ connection_id, partner_name: 'Bob', balances: [{ currency, net }] });
  // Bob owes me 500 on each of these (I paid, equal split), oldest first.
  const oct = split({ split_date: '2026-10-01' });
  const nov = split({ split_date: '2026-11-01' });
  const dec = split({ split_date: '2026-12-01' });

  it('puts the balance on the newest bills, so repayments pay off the oldest', () => {
    // 1,500 owed, 700 paid back: October is clear, November part paid, December untouched.
    const owed = owedByBill([dec, nov, oct], [bal(800)]);
    expect(owed.get(oct.id)).toBe(0);
    expect(owed.get(nov.id)).toBe(300);
    expect(owed.get(dec.id)).toBe(500);
  });

  it('clears every bill once the balance is square, and lists only accepted bills that owe something', () => {
    const proposed = split({ status: 'proposed' });
    const nothingOwed = split({ my_share: 1000, partner_share: 0 });
    // Square: the partner is listed with no balance in that currency.
    const owed = owedByBill([dec, nov, oct, proposed, nothingOwed], [{ connection_id: 'c1', partner_name: 'Bob', balances: [] }]);
    expect([...owed.values()]).toEqual([0, 0, 0]);
    expect(owed.has(proposed.id)).toBe(false);
    expect(owed.has(nothingOwed.id)).toBe(false);
  });

  it('says nothing about a partner the balances leave out, rather than "paid back"', () => {
    expect(owedByBill([dec, nov, oct], []).size).toBe(0);
  });

  it('counts bills the other way as paid off, and keeps partners and currencies apart', () => {
    const iOwe = split({ split_date: '2026-11-15', payer_is_me: false, my_share: 200, partner_share: 200 });
    const usd = split({ currency: 'USD', my_share: 20, partner_share: 20 });
    const otherPartner = split({ connection_id: 'c2' });
    const owed = owedByBill([dec, iOwe, nov, usd, otherPartner], [bal(800), bal(20, 'USD'), bal(-100, 'TWD', 'c2')]);
    expect(owed.get(iOwe.id)).toBe(0);        // the balance runs Bob's way
    expect(owed.get(dec.id)).toBe(500);
    expect(owed.get(nov.id)).toBe(300);
    expect(owed.get(usd.id)).toBe(20);
    expect(owed.get(otherPartner.id)).toBe(0); // with c2 I'm the one who owes
  });
});

