import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { EditPaymentModal } from '@/components/loans/EditPaymentModal';
import type { LoanPaymentRecord } from '@/services/loanService';

const mockMutateAsync = jest.fn().mockResolvedValue({});
jest.mock('@/hooks/useLoans', () => ({
  useUpdatePayment: () => ({ mutateAsync: mockMutateAsync, isPending: false }),
}));

const payment: LoanPaymentRecord = {
  transaction_id: 'txn-1',
  loan_id: 'loan-1',
  payment_date: '2026-02-15',
  total_amount: 110,
  principal_portion: 100,
  interest_portion: 10,
  notes: 'Paid late',
  created_at: '2026-02-15T00:00:00Z',
};

it('sends null for an emptied note', async () => {
  const onClose = jest.fn();
  render(<EditPaymentModal loanId="loan-1" payment={payment} onClose={onClose} />);
  const notes = screen.getByLabelText('Notes');
  fireEvent.change(notes, { target: { value: '' } });
  fireEvent.submit(notes.closest('form')!);

  await waitFor(() => expect(onClose).toHaveBeenCalled());
  expect(mockMutateAsync.mock.calls[0][0]).toStrictEqual({
    loanId: 'loan-1',
    transactionId: 'txn-1',
    data: {
      payment_date: '2026-02-15', total_amount: 110, principal_portion: 100, interest_portion: 10, notes: null,
    },
  });
});
