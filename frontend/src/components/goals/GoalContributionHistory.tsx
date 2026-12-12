'use client';

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PencilSquareIcon, TrashIcon } from '@heroicons/react/24/outline';
import { useEditContribution, useGoalContributions, type GoalContribution } from '@/hooks/useGoals';
import { usePrivacy } from '@/contexts/PrivacyContext';
import { formatCashAmount } from '@/utils/formatters';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { Input } from '@/components/ui/Input';
import { cn } from '@/utils/cn';

interface Props {
    goalId: string;
    currency: string;
}

/**
 * A goal's rows, newest first, each correctable: its amount or date, or the
 * whole row. A sale's gain or loss follows the sale, so it is shown, not edited;
 * so is a linked holding, undone by unlinking it. Rendered inside the reserve
 * modal, so its delete confirm is too (a dialog beside it would be inert).
 */
export function GoalContributionHistory({ goalId, currency }: Props) {
    const { t } = useTranslation(['goals']);
    const { isValueVisible } = usePrivacy();
    const { data: rows = [] } = useGoalContributions(goalId);
    const edit = useEditContribution();
    const [editing, setEditing] = useState<{ id: string; amount: string; date: string } | null>(null);
    const [deleting, setDeleting] = useState<GoalContribution | null>(null);

    const money = (n: number) => (isValueVisible ? formatCashAmount(n, currency) : '•••••');
    // The date the row was entered with: the create form sends a bare YYYY-MM-DD.
    const day = (r: GoalContribution) => r.contributionDate.slice(0, 10);

    const save = async () => {
        if (!editing) return;
        const amount = Number(editing.amount);
        if (!(amount > 0)) return;
        // A refusal is toasted by the hook; the form stays open to correct it.
        await edit.mutateAsync({ goalId, id: editing.id, data: { amount, contributionDate: editing.date } })
            .then(() => setEditing(null), () => undefined);
    };

    const remove = async () => {
        if (!deleting) return;
        await edit.mutateAsync({ goalId, id: deleting.id, data: null }).catch(() => undefined);
        setDeleting(null);
    };

    return (
        <section aria-labelledby={`history-${goalId}`}>
            <h3 id={`history-${goalId}`} className="text-sm font-semibold text-gray-900 dark:text-white mb-2">
                {t('goals:history.title')}
            </h3>
            {rows.length === 0 && (
                <p className="text-sm text-gray-500 dark:text-gray-400">{t('goals:history.empty')}</p>
            )}
            <ul className="max-h-72 overflow-y-auto divide-y divide-gray-100 dark:divide-gray-700">
                {rows.map((r) => {
                    const kind = r.kind ?? 'reserve';
                    const isEditing = editing?.id === r.id;
                    const editable = kind !== 'gain' && kind !== 'assign';
                    return (
                        <li key={r.id} className="py-2">
                            {isEditing ? (
                                <div className="grid grid-cols-2 gap-2">
                                    <Input
                                        label={t('goals:reserve.amount')}
                                        type="number" inputMode="decimal" min="0.01" step="0.01"
                                        value={editing.amount}
                                        onWheel={(e) => e.currentTarget.blur()}
                                        onChange={(e) => setEditing({ ...editing, amount: e.target.value })}
                                    />
                                    <Input
                                        label={t('goals:reserve.date')}
                                        type="date"
                                        value={editing.date}
                                        onChange={(e) => setEditing({ ...editing, date: e.target.value })}
                                    />
                                    <div className="col-span-2 flex justify-end gap-2">
                                        <Button size="sm" variant="ghost" onClick={() => setEditing(null)}>
                                            {t('goals:reserve.cancel')}
                                        </Button>
                                        <Button size="sm" onClick={save} isLoading={edit.isPending}
                                            disabled={edit.isPending || !(Number(editing.amount) > 0)}>
                                            {t('goals:history.save')}
                                        </Button>
                                    </div>
                                </div>
                            ) : (
                                <div className="flex items-center gap-2">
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
                                    {editable && (
                                        <span className="flex items-center">
                                            <Button size="sm" variant="ghost" className="px-2"
                                                onClick={() => setEditing({ id: r.id, amount: String(Math.abs(r.amount)), date: day(r) })}
                                                aria-label={t('goals:history.editAria', { date: day(r) })}>
                                                <PencilSquareIcon className="w-4 h-4" aria-hidden="true" />
                                            </Button>
                                            <Button size="sm" variant="ghost" className="px-2 hover:text-error-700 dark:hover:text-error-400"
                                                onClick={() => { setEditing(null); setDeleting(r); }}
                                                aria-label={t('goals:history.deleteAria', { date: day(r) })}>
                                                <TrashIcon className="w-4 h-4" aria-hidden="true" />
                                            </Button>
                                        </span>
                                    )}
                                </div>
                            )}
                        </li>
                    );
                })}
            </ul>
            <ConfirmDialog
                isOpen={deleting !== null}
                title={deleting ? t('goals:history.deleteAria', { date: day(deleting) }) : ''}
                message={deleting ? `${day(deleting)} · ${deleting.amount > 0 ? '+' : '−'}${money(Math.abs(deleting.amount))}` : ''}
                confirmLabel={t('goals:history.confirmDelete')}
                busy={edit.isPending}
                onCancel={() => setDeleting(null)}
                onConfirm={remove}
            />
        </section>
    );
}
