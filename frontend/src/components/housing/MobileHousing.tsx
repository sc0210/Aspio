'use client';

import { QueryErrorCard } from '@/components/ui/QueryErrorCard';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { BiggerScreenHint } from '@/components/dashboard/BiggerScreenHint';
import { AffordabilityPanel } from '@/components/housing/AffordabilityPanel';
import { ReadinessScorecard } from '@/components/housing/ReadinessScorecard';
import { useHousingModel, INITIAL_DERIVED } from '@/components/housing/useHousingModel';
import { PriceToIncomePanel } from '@/components/housing/PriceToIncomePanel';
import dynamic from 'next/dynamic';

// The map brings its own data (52 KB of outlines and prices): load it with the card.
const HousingPriceMap = dynamic(
    () => import('@/components/housing/HousingPriceMap').then((m) => ({ default: m.HousingPriceMap })),
    { ssr: false },
);
import { DownPaymentFundCard } from '@/components/housing/DownPaymentFundCard';
import { PageHeader } from '@/components/layout/PageHeader';

/**
 * The house plan on a phone (#344): what you could pay today (the affordability
 * headline), then how ready you are (the four-condition scorecard). The simulator,
 * the car-impact panel and the principles are for sitting down with — they stay on
 * the full page. Without the simulator the plan uses its default loan terms.
 */
export function MobileHousing() {
    const { t } = useTranslation(['common', 'dashboard']);
    const { seed, affordability, cashFlowBasisMonths, showSpinner, loadFailed, retry, startingDerived } = useHousingModel(INITIAL_DERIVED);
    const [ceiling, setCeiling] = useState<{ maxPrice: number; cashPct: number } | null>(null);

    return (
        <DashboardLayout>
            <div className="max-w-md mx-auto space-y-4 pb-4">
                <PageHeader variant="flat" />

                <BiggerScreenHint />

                {showSpinner ? (
                    <div className="flex items-center justify-center py-24"><LoadingSpinner /></div>
                ) : loadFailed ? (
                    <QueryErrorCard onRetry={retry} />
                ) : (
                    <>
                        <AffordabilityPanel inputs={affordability} cashFlowBasisMonths={cashFlowBasisMonths} onCeiling={setCeiling} />
                        <PriceToIncomePanel housePrice={startingDerived.housePrice} monthlyIncome={seed.monthlyIncome} cashFlowBasisMonths={cashFlowBasisMonths}
                            terms={startingDerived.terms} monthlyExpenses={seed.monthlyExpenses} saved={seed.liquidFunds} />
                        <DownPaymentFundCard housePrice={startingDerived.housePrice} terms={startingDerived.terms} monthlySaving={seed.monthlyIncome - seed.monthlyExpenses} />
                        {ceiling && <HousingPriceMap buyingPower={ceiling.maxPrice} cashPct={ceiling.cashPct} />}
                        <ReadinessScorecard
                            seed={seed}
                            cashNeededAtPurchase={startingDerived.upfrontCash}
                            monthlyHousingCost={startingDerived.monthlyHousingCost}
                            housePrice={startingDerived.housePrice}
                            cashFlowBasisMonths={cashFlowBasisMonths}
                        />
                    </>
                )}

                <p className="text-center px-4 pt-1 text-xs font-semibold leading-relaxed text-gray-500 dark:text-gray-400">
                    {t('dashboard:mobile.fullHousing', 'Buy-vs-rent simulator, loan terms & car impact')}
                    <br />
                    <span className="text-primary-700 dark:text-primary-400">→ {t('dashboard:mobile.onLargerScreen', 'on tablet / desktop')}</span>
                </p>
            </div>
        </DashboardLayout>
    );
}
