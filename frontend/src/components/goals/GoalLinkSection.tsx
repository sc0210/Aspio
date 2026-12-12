'use client';

/**
 * On a holding's edit page: count a lot the user already owns toward a goal, or
 * stop counting it. No cash moves (goals/service.py link_holding); the goal's
 * value follows the lot's market value, and a sale returns its proceeds to the
 * goal. A lot the goal bought with its own money is unlinked by selling it,
 * which the server says if tried.
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useGoals, useLinkHolding } from '@/hooks/useGoals';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';

interface Props {
  holdingId: string;
  goalId?: string | null;
  walletType?: string;
  onChange?: (goalId: string | null) => void;
}

export function GoalLinkSection({ holdingId, goalId, walletType, onChange }: Props) {
  const { t } = useTranslation(['goals']);
  const { data: goals = [] } = useGoals();
  const link = useLinkHolding();
  const [choice, setChoice] = useState('');

  // The Emergency wallet is the emergency fund, never a goal's investment.
  if (walletType === 'emergency') return null;
  const linkable = goals.filter((g) => g.status !== 'cancelled' && !g.tracksEmergency);
  const current = goals.find((g) => g.id === goalId);

  const run = async (target: string, linking: boolean) => {
    await link.mutateAsync({ goalId: target, holdingId, link: linking });
    onChange?.(linking ? target : null);
    setChoice('');
  };

  return (
    <Card shadow="none" className="mb-6">
      <h2 className="text-base font-semibold text-gray-900 dark:text-white">{t('goals:link.title')}</h2>
      <p className="mt-1 text-xs text-gray-600 dark:text-gray-400">{t('goals:link.hint')}</p>
      {goalId ? (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <span className="text-sm text-gray-900 dark:text-white">🎯 {current?.title ?? t('goals:invest.goalLot')}</span>
          <Button size="sm" variant="outline" isLoading={link.isPending} disabled={link.isPending}
            onClick={() => run(goalId, false).catch(() => undefined)}>
            {t('goals:link.unlink')}
          </Button>
        </div>
      ) : linkable.length === 0 ? (
        <p className="mt-3 text-xs text-gray-500 dark:text-gray-400">{t('goals:link.noGoals')}</p>
      ) : (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <label className="sr-only" htmlFor="goal-link-select">{t('goals:link.title')}</label>
          <select
            id="goal-link-select"
            value={choice}
            onChange={(e) => setChoice(e.target.value)}
            className="input min-h-[48px] w-auto flex-1 sm:flex-none sm:min-w-[14rem]"
          >
            <option value="">{t('goals:link.choose')}</option>
            {linkable.map((g) => <option key={g.id} value={g.id}>{g.title}</option>)}
          </select>
          <Button size="sm" isLoading={link.isPending} disabled={!choice || link.isPending}
            onClick={() => run(choice, true).catch(() => undefined)}>
            {t('goals:link.link')}
          </Button>
        </div>
      )}
    </Card>
  );
}
