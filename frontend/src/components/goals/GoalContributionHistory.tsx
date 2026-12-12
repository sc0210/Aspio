'use client';

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PencilSquareIcon, TrashIcon } from '@heroicons/react/24/outline';
import { useEditContribution, useGoalContributions, type GoalContribution } from '@/hooks/useGoals';
import { usePrivacy } from '@/contexts/PrivacyContext';
import { formatCurrency } from '@/utils/formatters';
import { cn } from '@/utils/cn';

interface Props {
    goalId: string;
    currency: string;
}

const inputClass =
    'w-full px-3 py-2 border border-gray-300 dark:border-gray-600 rounded-lg bg-white dark:bg-gray-700 text-sm text-gray-900 dark:text-white focus-visible:ring-2 focus-visible:ring-primary-500 focus-visible:border-transparent';

/**
 * A goal's rows, newest first, each correctable: its amount or date, or the
 * whole row. A sale's gain or loss follows the sale, so it is shown, not edited; so is a linked holding, undone by unlinking it.
 */
export function GoalContributionHistory({ goalId, currency }: Props) {
    const { t } = useTranslation(['goals']);
    const { isValueVisible } = usePrivacy();
    const { data: rows = [] } = useGoalContributions(goalId);
    const edit = useEditContribution();
    const [editing, setEditing] = useState<{ id: string; amount: string; date: string } | null>(null);
    const [deleting, setDeleting] = useState<string | null>(null);

    if (rows.length === 0) return null;

    const money = (n: number) => (isValueVisible ? formatCurrency(n, currency) : '•••••');
    // The date the row was entered with: the create form sends a bare YYYY-MM-DD.
    const day = (r: GoalContribution) => r.contributionDate.slice(0, 10);

    const save = async () => {
        if (!editing) return;
        const amount = Number(editing.amount);
        if (!(amount > 0)) return;
        await edit.mutateAsync({ goalId, id: editing.id, data: { amount, contributionDate: editing.date } });
        setEditing(null);
    };

    return (
        <section className="mt-6 pt-4 border-t border-gray-200 dark:border-gray-700" aria-labelledby={`history-${goalId}`}>
            <h3 id={`history-${goalId}`} className="text-sm font-semibold text-gray-900 dark:text-white mb-2">
                {t('goals:history.title')}
            </h3>
            <ul className="max-h-64 overflow-y-auto divide-y divide-gray-100 dark:divide-gray-700">
                {rows.map((r) => {
                    const kind = r.kind ?? 'reserve';
                    const isEditing = editing?.id === r.id;
                    return (
                        <li key={r.id} className="py-2">
                            {isEditing ? (
                                <div className="grid grid-cols-2 gap-2">
                                    <label className="text-xs text-gray-600 dark:text-gray-400">
                                        {t('goals:reserve.amount')}
                                        <input
                                            type="number" inputMode="decimal" min="0.01" step="0.01"
                                            value={editing.amount}
                                            onWheel={(e) => e.currentTarget.blur()}
                                            onChange={(e) => setEditing({ ...editing, amount: e.target.value })}
                                            className={cn(inputClass, 'mt-1')}
                                        />
                                    </label>
                                    <label className="text-xs text-gray-600 dark:text-gray-400">
                                        {t('goals:reserve.date')}
                                        <input
                                            type="date"
                                            value={editing.date}
                                            onChange={(e) => setEditing({ ...editing, date: e.target.value })}
                                            className={cn(inputClass, 'mt-1')}
                                        />
                                    </label>
                                    <div className="col-span-2 flex justify-end gap-2">
                                        <button type="button" onClick={() => setEditing(null)}
                                            className="px-3 py-1.5 min-h-[36px] text-sm text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-lg">
                                            {t('goals:reserve.cancel')}
                                        </button>
                                        <button type="button" onClick={save}
                                            disabled={edit.isPending || !(Number(editing.amount) > 0)}
                                            className="px-3 py-1.5 min-h-[36px] text-sm font-medium bg-primary-700 hover:bg-primary-800 text-white rounded-lg disabled:opacity-50">
                                            {edit.isPending ? t('goals:reserve.working') : t('goals:history.save')}
                                        </button>
                                    </div>
                                </div>
                            ) : (
                                <div className="flex items-center gap-3">
                                    <div className="min-w-0 flex-1">
                                        <p className="text-sm text-gray-900 dark:text-white">
                                            <span className="tabular-nums">{day(r)}</span>
                                            <span className="ml-2 text-xs text-gray-500 dark:text-gray-400">{t(`goals:history.kind.${kind}`)}</span>
                                        </p>
                                        {r.notes && <p className="text-xs text-gray-500 dark:text-gray-400 truncate">{r.notes}</p>}
                                    </div>
                                    <span className={cn('text-sm font-semibold tabular-nums',
                                        r.amount < 0 ? 'text-gray-600 dark:text-gray-300' : 'text-gray-900 dark:text-white')}>
                                        {r.amount > 0 ? '+' : '−'}{money(Math.abs(r.amount))}
                                    </span>
                                    {kind !== 'gain' && kind !== 'assign' && (deleting === r.id ? (
                                        <span className="flex items-center gap-1">
                                            <button type="button"
                                                onClick={async () => { await edit.mutateAsync({ goalId, id: r.id, data: null }); setDeleting(null); }}
                                                disabled={edit.isPending}
                                                className="px-2 py-1 min-h-[32px] text-xs font-medium text-white bg-error-600 hover:bg-error-700 rounded-md disabled:opacity-50">
                                                {t('goals:history.confirmDelete')}
                                            </button>
                                            <button type="button" onClick={() => setDeleting(null)}
                                                className="px-2 py-1 min-h-[32px] text-xs text-gray-700 dark:text-gray-300 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-md">
                                                {t('goals:reserve.cancel')}
                                            </button>
                                        </span>
                                    ) : (
                                        <span className="flex items-center">
                                            <button type="button"
                                                onClick={() => { setDeleting(null); setEditing({ id: r.id, amount: String(Math.abs(r.amount)), date: day(r) }); }}
                                                aria-label={t('goals:history.editAria', { date: day(r) })}
                                                className="p-2 min-h-[36px] min-w-[36px] text-gray-500 hover:text-primary-700 dark:text-gray-400 dark:hover:text-primary-400 rounded-md focus-visible:ring-2 focus-visible:ring-primary-500">
                                                <PencilSquareIcon className="w-4 h-4" />
                                            </button>
                                            <button type="button"
                                                onClick={() => { setEditing(null); setDeleting(r.id); }}
                                                aria-label={t('goals:history.deleteAria', { date: day(r) })}
                                                className="p-2 min-h-[36px] min-w-[36px] text-gray-500 hover:text-error-700 dark:text-gray-400 dark:hover:text-error-400 rounded-md focus-visible:ring-2 focus-visible:ring-primary-500">
                                                <TrashIcon className="w-4 h-4" />
                                            </button>
                                        </span>
                                    ))}
                                </div>
                            )}
                        </li>
                    );
                })}
            </ul>
        </section>
    );
}
