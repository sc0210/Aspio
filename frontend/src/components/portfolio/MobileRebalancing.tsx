'use client';

import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { BiggerScreenHint } from '@/components/dashboard/BiggerScreenHint';
import { usePrivacy } from '@/contexts/PrivacyContext';
import type { AssetAllocation, RebalancingAction } from '@/services/rebalancingService';
import { formatCurrency } from '@/utils/formatters';

import { isNearTarget, isOffTarget } from '@/lib/portfolio/rebalanceThreshold';
import { PageHeader } from '@/components/layout/PageHeader';

function fmt(value: number) {
    return formatCurrency(value, 'TWD', value >= 100000 ? { compact: true } : { precision: 0 });
}

/** "0050 (Yuanta Taiwan 50)" → ["0050", "Yuanta Taiwan 50"]. */
function splitLabel(asset: string): [string, string | null] {
    const m = asset.match(/^(.*?)\s*\((.*)\)\s*$/);
    return m ? [m[1], m[2]] : [asset, null];
}

function driftTone(points: number) {
    if (isOffTarget(points)) return { bar: 'bg-rose-500', text: 'text-rose-600 dark:text-rose-400' };
    if (isNearTarget(points)) return { bar: 'bg-amber-500', text: 'text-amber-700 dark:text-amber-400' };
    return { bar: 'bg-emerald-500', text: 'text-emerald-700 dark:text-emerald-400' };
}

/** Only what this view reads, so the demo fixtures (no assetName) fit too. */
type Allocation = Pick<AssetAllocation, 'asset' | 'currentPct' | 'targetPct' | 'currentValue'>
    & Partial<Pick<AssetAllocation, 'assetName' | 'assetType'>>;
type TargetUpdate = { asset: string; targetPct: number; assetName?: string; assetType?: string };
type Action = Pick<RebalancingAction, 'asset' | 'action' | 'amount' | 'shares' | 'currentPrice'>;

interface MobileRebalancingProps {
    allocations: Allocation[];
    actions: Action[];
    onBack: () => void;
    /** Saves new targets (the whole set); absent in demo mode, which cannot save. */
    onTargetUpdate?: (updates: TargetUpdate[]) => Promise<void>;
}

/**
 * Phones get one question answered: is my portfolio where I want it, and if not,
 * what do I trade? A drift bar per asset (current fill, target tick) replaces the
 * donut and the seven-column table; the trades follow. Targets are edited in
 * place (a % field per asset); adding an asset, the FX tracker and the What-If
 * simulator stay on the full page.
 */
export function MobileRebalancing({ allocations, actions, onBack, onTargetUpdate }: MobileRebalancingProps) {
    const { t } = useTranslation(['dashboard', 'common']);
    const { isValueVisible } = usePrivacy();
    const hide = (s: string) => (isValueVisible ? s : '••••');
    // Editing: one text field per asset, kept as typed so "12." survives a keystroke.
    // Fields open at two decimals; one left as it opened keeps its exact stored
    // target, so 33.33/33.33/33.34 still totals 100 and an untouched asset is
    // saved unrounded.
    const [draft, setDraft] = useState<Record<string, string> | null>(null);
    const [saving, setSaving] = useState(false);
    const [saveError, setSaveError] = useState<string | null>(null);
    const shown = (a: Allocation) => String(Number((a.targetPct || 0).toFixed(2)));
    const byAsset = new Map(allocations.map((a) => [a.asset, a]));
    const draftPct = (asset: string) => {
        const a = byAsset.get(asset);
        return a && draft?.[asset] === shown(a) ? a.targetPct || 0 : Number(draft?.[asset]) || 0;
    };
    const draftTotal = draft ? allocations.reduce((s, a) => s + draftPct(a.asset), 0) : 0;
    // Within 0.05 pp: default targets are each holding's share rounded on its own
    // (3 × 33.33 = 99.99), and the server allows 0.1 pp.
    const draftValid = !!draft && Math.abs(draftTotal - 100) <= 0.05 + 1e-9
        && allocations.every((a) => { const v = Number(draft[a.asset]); return Number.isFinite(v) && v >= 0 && v <= 100; });
    const startEdit = () => {
        setDraft(Object.fromEntries(allocations.map((a) => [a.asset, shown(a)])));
        setSaveError(null);
    };
    const save = async () => {
        if (!draft || !draftValid || !onTargetUpdate) return;
        setSaving(true);
        setSaveError(null);
        try {
            await onTargetUpdate(allocations.map((a) => ({
                asset: a.asset, targetPct: draftPct(a.asset),
                assetName: a.assetName || a.asset, assetType: a.assetType || 'unknown',
            })));
            setDraft(null);
        } catch {
            setSaveError(t('allocation.error.saveFailed'));
        } finally {
            setSaving(false);
        }
    };

    const cur = (a: Allocation) => a.currentPct || 0;
    const tgt = (a: Allocation) => a.targetPct || 0;
    const drift = (a: Allocation) => cur(a) - tgt(a);
    const offTarget = allocations.filter((a) => isOffTarget(Math.abs(drift(a))));
    // Scale every bar to the largest share on the page, so 60% vs 10% reads at a glance.
    const scale = Math.max(1, ...allocations.map((a) => Math.max(cur(a), tgt(a)))) * 1.1;
    const sorted = [...allocations].sort((a, b) => Math.abs(drift(b)) - Math.abs(drift(a)));
    const trades = [...actions].sort((a, b) => (a.action === b.action ? b.amount - a.amount : a.action === 'SELL' ? -1 : 1));
    // What the trades below actually move: the larger of the two sides, so a plan
    // funded partly by idle cash (buys > sells) still shows its full size.
    const sum = (side: 'BUY' | 'SELL') => trades.filter((a) => a.action === side).reduce((s, a) => s + (a.amount || 0), 0);
    const toMove = Math.max(sum('SELL'), sum('BUY'));

    return (
        <DashboardLayout>
            <div className="max-w-md mx-auto space-y-4 pb-4">
                <PageHeader variant="flat" onBack={onBack} backLabel={t('rebalancing.page.back')} />

                <BiggerScreenHint />

                {/* HERO — on target or not, and how much has to move */}
                <section className="rounded-3xl bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 shadow-sm p-5">
                    {allocations.length === 0 ? (
                        <>
                            <p className="text-sm font-bold text-gray-500 dark:text-gray-400">{t('allocation.title')}</p>
                            <p className="mt-2 text-sm text-gray-500 dark:text-gray-400">
                                {t('mobile.rebalance.noTargets', 'No target allocation yet. Set your targets on a tablet or desktop.')}
                            </p>
                        </>
                    ) : offTarget.length > 0 ? (
                        <>
                            <p className="text-sm font-bold text-rose-600 dark:text-rose-400">⚠️ {t('allocation.needsRebalancing')}</p>
                            <p className="mt-1 text-[32px] leading-none font-extrabold tracking-tight text-gray-900 dark:text-white">
                                {t('mobile.rebalance.offTarget', { count: offTarget.length, defaultValue: '{{count}} off target' })}
                            </p>
                            <p className="mt-2 text-[12.5px] font-semibold text-gray-500 dark:text-gray-400">
                                {t('allocation.overThreshold')}
                            </p>
                            {toMove > 0 && (
                                <div className="mt-4 rounded-2xl bg-gray-50 dark:bg-gray-900/40 px-4 py-3 flex items-center justify-between">
                                    <span className="text-[12.5px] font-bold text-gray-600 dark:text-gray-300">
                                        {t('mobile.rebalance.toMove', 'To move')}
                                    </span>
                                    <span className="text-lg font-extrabold tabular-nums text-gray-900 dark:text-white">
                                        {hide(fmt(toMove))}
                                    </span>
                                </div>
                            )}
                        </>
                    ) : (
                        <>
                            <p className="text-sm font-bold text-emerald-700 dark:text-emerald-400">✓ {t('rebalancing.balanced.title')}</p>
                            <p className="mt-2 text-sm text-gray-500 dark:text-gray-400">{t('rebalancing.balanced.description')}</p>
                        </>
                    )}
                </section>

                {/* Drift per asset: bar = current share, tick = target */}
                {allocations.length > 0 && <section className="rounded-3xl bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 shadow-sm p-5">
                    <div className="flex items-center justify-between gap-2">
                        <h2 className="text-base font-extrabold text-gray-900 dark:text-white">{t('allocation.title')}</h2>
                        {!draft && onTargetUpdate && (
                            <button type="button" onClick={startEdit}
                                className="min-h-[44px] -my-2 px-3 rounded-xl text-sm font-bold text-primary-700 dark:text-primary-400 hover:bg-primary-50 dark:hover:bg-primary-900/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400">
                                {t('allocation.editTargets')}
                            </button>
                        )}
                    </div>
                    {!draft && (
                        <p className="mt-0.5 text-xs font-semibold text-gray-500 dark:text-gray-400">
                            {t('mobile.rebalance.legend', 'Bar = now · Line = target')}
                        </p>
                    )}
                    {draft ? (
                        <form className="mt-3" onSubmit={(e) => { e.preventDefault(); void save(); }}>
                            <ul className="space-y-2">
                                {allocations.map((a) => {
                                    const [code, name] = splitLabel(a.asset);
                                    const id = `target-${a.asset}`;
                                    return (
                                        <li key={a.asset} className="flex items-center gap-3">
                                            <label htmlFor={id} className="min-w-0 flex-1">
                                                <span className="block truncate text-sm font-bold text-gray-900 dark:text-white">{code}</span>
                                                <span className="block truncate text-xs font-semibold text-gray-500 dark:text-gray-400">
                                                    {name ? `${name} · ` : ''}{t('mobile.rebalance.now', { pct: cur(a).toFixed(1), defaultValue: 'Now {{pct}}%' })}
                                                </span>
                                            </label>
                                            <div className="relative shrink-0">
                                                <input id={id} type="text" inputMode="decimal" autoComplete="off"
                                                    value={draft[a.asset] ?? ''}
                                                    onChange={(e) => setDraft((d) => d && { ...d, [a.asset]: e.target.value.replace(/[^\d.]/g, '') })}
                                                    className="w-24 min-h-[44px] rounded-xl border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-900 pl-3 pr-7 text-right text-base font-bold tabular-nums text-gray-900 dark:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-400" />
                                                <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-sm font-semibold text-gray-500 dark:text-gray-400">%</span>
                                            </div>
                                        </li>
                                    );
                                })}
                            </ul>
                            <p role="status" className={`mt-3 text-sm font-bold tabular-nums ${draftValid ? 'text-success-700 dark:text-success-400' : 'text-amber-700 dark:text-amber-400'}`}>
                                {draftValid
                                    ? t('mobile.rebalance.total', { total: draftTotal.toFixed(1), defaultValue: 'Total {{total}}%' })
                                    : t('allocation.error.mustTotal100', { total: draftTotal.toFixed(1) })}
                            </p>
                            {saveError && <p role="alert" className="mt-1 text-sm font-semibold text-error-600 dark:text-error-400">{saveError}</p>}
                            <div className="mt-3 grid grid-cols-2 gap-2">
                                <button type="button" onClick={() => setDraft(null)} disabled={saving}
                                    className="min-h-[44px] rounded-xl border border-gray-300 dark:border-gray-600 text-sm font-bold text-gray-700 dark:text-gray-200 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400">
                                    {t('allocation.cancel')}
                                </button>
                                <button type="submit" disabled={!draftValid || saving}
                                    className="min-h-[44px] rounded-xl bg-primary-600 text-sm font-bold text-white disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400">
                                    {saving ? t('allocation.saving') : t('allocation.save')}
                                </button>
                            </div>
                        </form>
                    ) : <ul className="mt-3 space-y-4">
                        {sorted.map((a) => {
                            const d = drift(a);
                            const tone = driftTone(Math.abs(d));
                            const [code, name] = splitLabel(a.asset);
                            return (
                                <li key={a.asset}>
                                    <div className="flex items-baseline justify-between gap-3">
                                        <p className="min-w-0 truncate text-sm font-bold text-gray-900 dark:text-white">
                                            {code}
                                            {name && <span className="ml-1.5 text-xs font-semibold text-gray-500 dark:text-gray-400">{name}</span>}
                                        </p>
                                        <span className={`shrink-0 text-[12.5px] font-extrabold tabular-nums ${tone.text}`}>
                                            {d > 0 ? '+' : ''}{d.toFixed(1)} {t('mobile.rebalance.points', 'pp')}
                                        </span>
                                    </div>
                                    <div className="relative mt-1.5 h-2.5 rounded-full bg-gray-100 dark:bg-gray-700" role="img"
                                        aria-label={t('mobile.rebalance.barLabel', {
                                            current: cur(a).toFixed(1), target: tgt(a).toFixed(1),
                                            defaultValue: 'Now {{current}}%, target {{target}}%',
                                        })}>
                                        <div className={`absolute inset-y-0 left-0 rounded-full ${tone.bar}`}
                                            style={{ width: `${Math.min(100, (cur(a) / scale) * 100)}%` }} />
                                        <div className="absolute -top-1 -bottom-1 w-0.5 rounded bg-gray-900 dark:bg-white"
                                            style={{ left: `${Math.min(100, (tgt(a) / scale) * 100)}%` }} />
                                    </div>
                                    <div className="mt-1 flex justify-between text-xs font-semibold tabular-nums text-gray-500 dark:text-gray-400">
                                        <span>{cur(a).toFixed(1)}% · {hide(fmt(a.currentValue || 0))}</span>
                                        <span>{t('mobile.rebalance.target', { pct: tgt(a).toFixed(1), defaultValue: 'Target {{pct}}%' })}</span>
                                    </div>
                                </li>
                            );
                        })}
                    </ul>}
                </section>}

                {/* The trades that close the gap: sells first, they fund the buys */}
                {trades.length > 0 && (
                    <section className="rounded-3xl bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 shadow-sm p-5">
                        <h2 className="text-base font-extrabold text-gray-900 dark:text-white">{t('mobile.rebalance.trades', 'Suggested trades')}</h2>
                        <ul className="mt-2 divide-y divide-gray-100 dark:divide-gray-700">
                            {trades.map((a) => {
                                const sell = a.action === 'SELL';
                                const [code] = splitLabel(a.asset);
                                return (
                                    <li key={`${a.action}-${a.asset}`} className="flex items-center gap-3 py-3">
                                        <span className={`shrink-0 rounded-lg px-2 py-1 text-xs font-extrabold ${sell
                                            ? 'bg-rose-50 text-rose-700 dark:bg-rose-900/30 dark:text-rose-300'
                                            : 'bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300'}`}>
                                            {sell ? t('allocation.action.sell') : t('allocation.action.buy')}
                                        </span>
                                        <div className="min-w-0 flex-1">
                                            <p className="truncate text-sm font-bold text-gray-900 dark:text-white">{code}</p>
                                            {/* Hidden with the amount: shares × price gives it back.
                                                Formatted as RebalancingPlanCard does on desktop. */}
                                            {isValueVisible && a.shares != null && a.shares > 0 && a.currentPrice != null && a.currentPrice > 0 ? (
                                                <p className="text-xs font-semibold text-gray-500 dark:text-gray-400 tabular-nums">
                                                    {t('rebalancing.plan.shareEstimate', {
                                                        shares: a.shares.toFixed(0),
                                                        price: fmt(a.currentPrice),
                                                    })}
                                                </p>
                                            ) : null}
                                        </div>
                                        <span className="shrink-0 text-base font-extrabold tabular-nums text-gray-900 dark:text-white">
                                            {hide(fmt(a.amount))}
                                        </span>
                                    </li>
                                );
                            })}
                        </ul>
                    </section>
                )}

                <p className="text-center px-4 pt-1 text-xs font-semibold leading-relaxed text-gray-500 dark:text-gray-400">
                    {t('mobile.fullRebalancing', 'Add assets, FX tracker & What-If')}
                    <br />
                    <span className="text-primary-700 dark:text-primary-400">→ {t('mobile.onLargerScreen', 'on tablet / desktop')}</span>
                </p>
            </div>
        </DashboardLayout>
    );
}
