'use client';

import { QueryErrorCard } from '@/components/ui/QueryErrorCard';
import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { PageHeader } from '@/components/layout/PageHeader';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { useIsMobile } from '@/hooks/useMediaQuery';
import { ReadinessScorecard } from '@/components/housing/ReadinessScorecard';
import { AffordabilityPanel } from '@/components/housing/AffordabilityPanel';
import { BuyVsRentSimulator, type SimulatorDerived } from '@/components/housing/BuyVsRentSimulator';
import { CarImpactPanel } from '@/components/housing/CarImpactPanel';
import { HousingPrinciples } from '@/components/housing/HousingPrinciples';
import { MobileHousing } from '@/components/housing/MobileHousing';
import { useHousingModel, INITIAL_DERIVED } from '@/components/housing/useHousingModel';
import { PriceToIncomePanel } from '@/components/housing/PriceToIncomePanel';
import dynamic from 'next/dynamic';

// The map brings its own data (52 KB of outlines and prices): load it with the card.
const HousingPriceMap = dynamic(
    () => import('@/components/housing/HousingPriceMap').then((m) => ({ default: m.HousingPriceMap })),
    { ssr: false },
);
import { DownPaymentFundCard } from '@/components/housing/DownPaymentFundCard';

function DesktopHousingPage() {
    const { t } = useTranslation('common');

    // The simulator reports what its current inputs imply; every panel reads it
    // through useHousingModel, which the phone view shares.
    const [derived, setDerived] = useState<SimulatorDerived>(INITIAL_DERIVED);
    const [ceiling, setCeiling] = useState<{ maxPrice: number; cashPct: number } | null>(null);
    const handleDerived = useCallback((d: SimulatorDerived) => setDerived(d), []);
    const { seed, affordability, houseContext, cashFlowBasisMonths, showSpinner, loadFailed, retry, startingPrice } = useHousingModel(derived);

    return (
        <DashboardLayout>
            <div className="max-w-6xl mx-auto space-y-5 pb-8">
                {/* Header */}
                <PageHeader
                    title={t('housing.pageTitle', 'Buy vs. Rent — House Plan')}
                    subtitle={t('housing.pageSubtitle', 'When can you buy — and stay financially calm afterwards? Plan it before you decide.')}
                    accent="indigo"
                />

                {showSpinner ? (
                    <div className="flex items-center justify-center py-24">
                        <LoadingSpinner />
                    </div>
                ) : loadFailed ? (
                    <QueryErrorCard onRetry={retry} />
                ) : (
                    <>
                        <AffordabilityPanel
                            inputs={affordability}
                            cashFlowBasisMonths={cashFlowBasisMonths}
                            termsOwnedBySimulator
                            onCeiling={setCeiling}
                        />
                        <PriceToIncomePanel housePrice={derived.housePrice} monthlyIncome={seed.monthlyIncome} cashFlowBasisMonths={cashFlowBasisMonths}
                            terms={derived.terms} monthlyExpenses={seed.monthlyExpenses} saved={seed.liquidFunds} />
                        <DownPaymentFundCard housePrice={derived.housePrice} terms={derived.terms} monthlySaving={seed.monthlyIncome - seed.monthlyExpenses} />
                        {ceiling && <HousingPriceMap buyingPower={ceiling.maxPrice} cashPct={ceiling.cashPct} />}
                        <ReadinessScorecard
                            seed={seed}
                            cashNeededAtPurchase={derived.upfrontCash}
                            monthlyHousingCost={derived.monthlyHousingCost}
                            cashFlowBasisMonths={cashFlowBasisMonths}
                            housePrice={derived.housePrice}
                        />
                        <CarImpactPanel context={houseContext} />
                        <BuyVsRentSimulator defaults={{ housePrice: startingPrice }} onDerivedChange={handleDerived} />
                        <HousingPrinciples />
                    </>
                )}
            </div>
        </DashboardLayout>
    );
}

/**
 * Breakpoint switch (#344): phones get MobileHousing — affordability and readiness;
 * tablet/desktop get the full planner with the simulator.
 */
export default function HousingPage() {
    const isMobile = useIsMobile();
    if (isMobile === null) {
        return (
            <DashboardLayout>
                <div className="flex items-center justify-center py-24"><LoadingSpinner /></div>
            </DashboardLayout>
        );
    }
    return isMobile ? <MobileHousing /> : <DesktopHousingPage />;
}
