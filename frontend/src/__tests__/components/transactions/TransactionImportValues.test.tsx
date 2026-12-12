/**
 * What a CSV file says is what gets imported: an amount with thousands
 * separators used to be cut at its first comma ("1,500" came in as 1).
 */

import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import i18next from 'i18next';
import { I18nextProvider, initReactI18next } from 'react-i18next';
import { TransactionImportExportModal } from '@/components/transactions/TransactionImportExportModal';
import txEn from '@/locales/en/transactions.json';
import commonEn from '@/locales/en/common.json';

jest.mock('react-hot-toast', () => {
  const toast = Object.assign(jest.fn(), { success: jest.fn(), error: jest.fn() });
  return { __esModule: true, default: toast };
});

const i18n = i18next.createInstance();
i18n.use(initReactI18next).init({
  lng: 'en',
  ns: ['transactions', 'common'],
  defaultNS: 'transactions',
  resources: { en: { transactions: txEn, common: commonEn } },
  interpolation: { escapeValue: false },
  react: { useSuspense: false },
});

const importFile = async (lines: string[], button: RegExp, errorShown?: RegExp) => {
  const onImport = jest.fn().mockResolvedValue(undefined);
  render(
    <I18nextProvider i18n={i18n}>
      <TransactionImportExportModal transactions={[]} onClose={jest.fn()} onImport={onImport} />
    </I18nextProvider>,
  );
  const input = document.body.querySelector('input[type="file"]') as HTMLInputElement;
  fireEvent.change(input, { target: { files: [new File([lines.join('\n')], 'tx.csv', { type: 'text/csv' })] } });
  const importButton = await screen.findByRole('button', { name: button });
  if (errorShown) expect(screen.getByText(errorShown)).toBeInTheDocument();
  fireEvent.click(importButton);
  await waitFor(() => expect(onImport).toHaveBeenCalledTimes(1));
  return onImport.mock.calls[0][0];
};

const HEADER = 'Date,Type,Amount,Currency,Category,Description,Payment Method,Tags';

describe('TransactionImportExportModal imported values', () => {
  it('imports an amount with thousands separators whole', async () => {
    const rows = await importFile(
      [HEADER, '2026-10-01,expense,"1,500",TWD,Food,Dinner,Cash,', '2026-10-02,income,"NT$50,000.00",TWD,Salary,Pay,,'],
      /Import 2 Transactions/,
    );
    expect(rows.map((r: { amount: number }) => r.amount)).toEqual([1500, 50000]);
  });

  it('leaves out a row whose amount is ambiguous and says which', async () => {
    const rows = await importFile(
      [HEADER, '2026-10-01,expense,"1.500,00",TWD,Food,Dinner,Cash,', '2026-10-02,expense,80,TWD,Food,Lunch,Cash,'],
      /Import 1 Transaction\b/,
      /Row 2: Amount must be a positive number/,
    );
    expect(rows.map((r: { amount: number }) => r.amount)).toEqual([80]);
  });

  it('splits tags written by the template (;) and by our own export (,)', async () => {
    const rows = await importFile(
      [HEADER, '2026-10-01,expense,80,TWD,Food,Lunch,Cash,work;meals', '2026-10-02,expense,90,TWD,Food,Lunch,Cash,"trip,kyoto"'],
      /Import 2 Transactions/,
    );
    expect(rows.map((r: { tags: string[] }) => r.tags)).toEqual([['work', 'meals'], ['trip', 'kyoto']]);
  });
});
