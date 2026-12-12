'use client';

/**
 * The holdings that count toward one goal, from the goal's side: unlink one, or
 * link a Portfolio holding the user already owns (goals/service.py link_holding).
 * No cash moves either way. A lot the goal bought with its own money is freed by
 * selling it, which the server says if unlinking is tried.
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { usePortfolio } from '@/hooks/usePortfolio';
import { useLinkHolding } from '@/hooks/useGoals';
import { usePrivacy } from '@/contexts/PrivacyContext';
import { formatCashAmount } from '@/utils/formatters';
import { Button } from '@/components/ui/Button';
import type { PortfolioHolding } from '@/shared/types';

// Two lots of one symbol differ by quantity and the day they were bought.
const lotLabel = (h: PortfolioHolding) =>
  [h.symbol, h.name !== h.symbol ? h.name : null, `× ${Number(h.quantity)}`, h.purchaseDate?.slice(0, 10)]
    .filter(Boolean).join(' · ');

export function GoalHoldings({ goalId }: { goalId: string }) {
  const { t } = useTranslation(['goals']);
  const { isValueVisible } = usePrivacy();
  const { holdings } = usePortfolio();
  const link = useLinkHolding();
  const [choice, setChoice] = useState('');

  // The Emergency wallet is the emergency fund, never a goal's investment.
  const own = holdings.filter((h) => (h.walletType ?? 'portfolio') === 'portfolio');
  const linked = own.filter((h) => h.goalId === goalId);
  const free = own.filter((h) => !h.goalId);

  const run = (holdingId: string, linking: boolean) =>
    link.mutateAsync({ goalId, holdingId, link: linking }).then(() => setChoice('')).catch(() => undefined);

  return (
    <section className="mt-6 pt-4 border-t border-gray-200 dark:border-gray-700" aria-labelledby={`goal-holdings-${goalId}`}>
      <h3 id={`goal-holdings-${goalId}`} className="text-sm font-semibold text-gray-900 dark:text-white">
        {t('goals:details.holdingsTitle')}
      </h3>
      <p className="mt-1 text-xs text-gray-600 dark:text-gray-400">{t('goals:link.hint')}</p>

      {linked.length > 0 ? (
        <ul className="mt-2 divide-y divide-gray-100 dark:divide-gray-700">
          {linked.map((h) => (
            <li key={h.id} className="flex items-center gap-2 py-2">
              <div className="min-w-0 flex-1">
                <p className="text-sm text-gray-900 dark:text-white truncate">{lotLabel(h)}</p>
                <p className="text-xs text-gray-500 dark:text-gray-400 tabular-nums">
                  {isValueVisible ? formatCashAmount(Number(h.totalValue) || 0, h.currency) : '•••••'}
                </p>
              </div>
              <Button size="sm" variant="outline" disabled={link.isPending} onClick={() => run(h.id, false)}>
                {t('goals:link.unlink')}
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-sm text-gray-500 dark:text-gray-400">{t('goals:details.noHoldings')}</p>
      )}

      {free.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <label className="sr-only" htmlFor={`goal-link-${goalId}`}>{t('goals:link.choose')}</label>
          <select
            id={`goal-link-${goalId}`}
            value={choice}
            onChange={(e) => setChoice(e.target.value)}
            className="input min-h-[48px] flex-1 min-w-0"
          >
            <option value="">{t('goals:details.chooseHolding')}</option>
            {free.map((h) => <option key={h.id} value={h.id}>{lotLabel(h)}</option>)}
          </select>
          <Button size="sm" isLoading={link.isPending} disabled={!choice || link.isPending} onClick={() => run(choice, true)}>
            {t('goals:link.link')}
          </Button>
        </div>
      )}
    </section>
  );
}
