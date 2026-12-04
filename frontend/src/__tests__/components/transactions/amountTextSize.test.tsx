/**
 * The amount input sits beside the currency picker, about 134px wide on a 360px
 * phone. Below sm its font steps down as the amount grows so it never clips; from
 * sm it keeps text-4xl, which must also override ENTRY_INPUT's sm:text-sm (losing
 * that override once shrank every amount to 14px on tablets and desktops).
 */

import React from 'react';
import { render } from '@testing-library/react';
import { CashFields, amountTextSize, type CashFormData } from '@/components/transactions/TransactionFormFields';

jest.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => {} },
  useTranslation: () => ({ t: (key: string, fallback?: string) => fallback ?? key }),
}));

describe('amountTextSize', () => {
  it.each([
    [undefined, 'text-4xl'],
    ['', 'text-4xl'],
    ['280000', 'text-4xl'],
    ['2800.00', 'text-3xl'],
    ['28000.00', 'text-2xl'],
    ['128000.00', 'text-2xl'],
    ['1280000.00', 'text-xl'],
  ])('%p -> %s', (amount, size) => {
    expect(amountTextSize(amount)).toBe(size);
  });
});

describe('amount input classes', () => {
  const form = (amount: string): CashFormData => ({
    type: 'expense', amount, currency: 'TWD', description: '', category: '',
    paymentMethod: '', walletType: 'life', fromWallet: 'life', toWallet: 'emergency',
    date: '2026-12-04', tags: [], loanId: '',
  });

  it('steps down on phones and keeps text-4xl from sm', () => {
    const { container } = render(
      <CashFields idPrefix="t" formData={form('2800.00')} errors={{}} onChange={jest.fn()} onTagsChange={jest.fn()} activeLoans={[]} />,
    );
    const input = container.querySelector('#t-amount') as HTMLInputElement;
    expect(input).toHaveClass('text-3xl', 'sm:text-4xl');
    expect(input).not.toHaveClass('sm:text-sm');
    expect(input).not.toHaveClass('text-base');
  });
});
