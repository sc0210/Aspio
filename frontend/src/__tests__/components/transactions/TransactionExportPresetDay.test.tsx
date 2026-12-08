/**
 * The export presets end on the app day (Asia/Taipei). They used the UTC day,
 * which lags it until 08:00, so "Last 30 days" exported before then left out
 * everything recorded today.
 */

import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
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

describe('TransactionImportExportModal export presets', () => {
  // 01:00 on 8 Dec in Taipei; still 7 Dec in UTC.
  beforeEach(() => jest.useFakeTimers().setSystemTime(new Date('2026-12-07T17:00:00Z')));
  afterEach(() => jest.useRealTimers());

  it('ends "Last 30 days" on the app day, not the UTC day', () => {
    render(
      <I18nextProvider i18n={i18n}>
        <TransactionImportExportModal transactions={[]} onClose={jest.fn()} onImport={jest.fn()} />
      </I18nextProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Last 30 days' }));
    expect(screen.getByText('2026-11-08 → 2026-12-08')).toBeInTheDocument();
  });
});
