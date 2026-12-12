'use client';

/**
 * One goal's entries and investments in one place: correct or delete what was
 * set aside (date, amount), and link or unlink the holdings that count toward
 * it. Opened from the goal's card, so neither hides inside another form.
 */
import { useTranslation } from 'react-i18next';
import { Modal } from '@/components/ui/Modal';
import { GoalContributionHistory } from './GoalContributionHistory';
import { GoalHoldings } from './GoalHoldings';

interface Props {
  isOpen: boolean;
  onClose: () => void;
  goalId: string;
  goalTitle: string;
  currency: string;
  /** An emergency fund follows its wallet and holds no investments. */
  tracksEmergency?: boolean;
}

export function GoalDetailsModal({ isOpen, onClose, goalId, goalTitle, currency, tracksEmergency }: Props) {
  const { t } = useTranslation(['goals']);
  return (
    <Modal isOpen={isOpen} onClose={onClose} size="md" title={t('goals:details.title')} description={goalTitle}>
      <GoalContributionHistory goalId={goalId} currency={currency} />
      {!tracksEmergency && <GoalHoldings goalId={goalId} />}
    </Modal>
  );
}
