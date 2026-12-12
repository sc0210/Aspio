'use client';

import { useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { QUERY_KEYS } from '@/hooks/useDataSynchronization';
import dynamic from 'next/dynamic';
import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { PageHeader } from '@/components/layout/PageHeader';
import { RebalancingSkeleton } from '@/components/dashboard/RebalancingSkeleton';

// AssetAllocationCard directly imports recharts PieChart — lazy-load so
// recharts is not pulled into the rebalancing page initial bundle.
const AssetAllocationCard = dynamic(
  () => import('@/components/dashboard/AssetAllocationCard').then(m => ({ default: m.AssetAllocationCard })),
  { ssr: false, loading: () => <div className="animate-pulse bg-gray-200 dark:bg-gray-700 rounded-xl h-64" role="status" aria-label="Loading allocation chart" /> }
);
import { RebalancingPlanCard } from '@/components/dashboard/RebalancingPlanCard';
import { WhatIfSimulator } from '@/components/dashboard/WhatIfSimulator';
import { MobileRebalancing } from '@/components/portfolio/MobileRebalancing';
import { useAppMode } from '@/hooks/useAppMode';
import { useIsMobile } from '@/hooks/useMediaQuery';
import { useDemo } from '@/contexts/DemoContext';
import { rebalancingService, RebalancingDashboardData } from '@/services/rebalancingService';
import {
  ChartBarIcon,
  ShoppingCartIcon,
  BeakerIcon
} from '@heroicons/react/24/outline';
import { DemoNotice } from '@/components/ui/DemoNotice';
import { log } from '@/utils/logger';
import { toast } from 'react-hot-toast';
import { useTranslation } from 'react-i18next';

export default function RebalancingPage() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const { t } = useTranslation(['dashboard', 'common']);
  const { isDemo } = useAppMode();
  const isMobile = useIsMobile();
  const { getDemoRebalancingData } = useDemo();
  const [activeTab, setActiveTab] = useState<'overview' | 'plan' | 'simulator'>('overview');
  // New money to invest; 0 is the usual sell-and-buy rebalance.
  const [contribution, setContribution] = useState(0);
  const [contributionInput, setContributionInput] = useState('');
  const [authRebalancingData, setAuthRebalancingData] = useState<RebalancingDashboardData | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Fetch auth mode rebalancing data
  // `quiet` keeps the page up while only the plan changes (a new contribution).
  // `keepOnError`: a refresh after a save that worked keeps what is shown if it
  // fails, rather than replacing the page with an error. A contribution refresh
  // does not: the old plan would sit under the new amount.
  const fetchRebalancingData = useCallback((amount = 0, quiet = false, keepOnError = false): Promise<void> => {
    if (isDemo) return Promise.resolve();
    if (!quiet) setIsLoading(true);
    if (!quiet) setError(null);

    return rebalancingService
      .getRebalancingDashboard(amount)
      .then((data) => {
        setAuthRebalancingData(data);
      })
      .catch((err) => {
        log.error('Failed to fetch rebalancing data:', err);
        if (keepOnError) toast.error(t('rebalancing.page.loadFailed'));
        else setError(t('rebalancing.page.loadFailed'));
      })
      .finally(() => {
        setIsLoading(false);
      });
  }, [isDemo, t]);

  useEffect(() => {
    fetchRebalancingData();
  }, [fetchRebalancingData]);

  // Get rebalancing data based on mode
  const demoData = isDemo ? getDemoRebalancingData() : null;
  const rebalancingData = isDemo ? demoData : authRebalancingData;

  // `isMobile` is null until resolved: hold the skeleton rather than flash desktop.
  if (isLoading || isMobile === null) {
    // Paint the page shell immediately instead of a centered spinner so the
    // route becomes contentful right away (improves LCP / perceived load).
    return <RebalancingSkeleton />;
  }

  if (error || !rebalancingData) {
    return (
      <DashboardLayout>
        <div className="flex items-center justify-center min-h-[60vh]">
          <div className="text-center">
            <h2 className="text-2xl font-semibold text-gray-900 dark:text-white mb-2">
              {error || t('rebalancing.page.noData')}
            </h2>
            <p className="text-gray-600 dark:text-gray-400">
              {error ? t('rebalancing.page.tryAgain') : t('rebalancing.page.signInToView')}
            </p>
          </div>
        </div>
      </DashboardLayout>
    );
  }

  const handleTargetUpdate = async (updates: { asset: string; targetPct: number }[]) => {
    try {
      await rebalancingService.updateTargetAllocations(updates);
      // The home page's waiting-on-you card reads the drift from these targets.
      void queryClient.invalidateQueries({ queryKey: [QUERY_KEYS.TODAY_STATUS] });
      // Refresh before the editor closes, so it reopens on the new targets.
      await fetchRebalancingData(contribution, true, true);
    } catch (error) {
      log.error('Failed to update target allocations:', error);
      throw error; // Re-throw to let the component handle the error
    }
  };

  if (isMobile) {
    return (
      <MobileRebalancing
        allocations={rebalancingData.allocations}
        actions={rebalancingData.actions}
        // Always the parent page, as the phone monthly summary goes to /transactions.
        // history.length cannot tell an in-app entry from Google or LINE before it,
        // so router.back() could leave Aspiro.
        onBack={() => router.push('/portfolio')}
        onTargetUpdate={!isDemo ? handleTargetUpdate : undefined}
      />
    );
  }

  const tabs = [
    { id: 'overview', label: t('rebalancing.tab.allocation'), icon: ChartBarIcon },
    { id: 'plan', label: t('rebalancing.tab.plan'), icon: ShoppingCartIcon },
    { id: 'simulator', label: t('whatIf.title'), icon: BeakerIcon },
  ] as const;


  return (
    <DashboardLayout>
      <div className="max-w-7xl mx-auto">
        {/* Header */}
        <PageHeader
            title={t('rebalancing.page.title')}
            subtitle={t('rebalancing.page.subtitle')}
            accent="indigo"
            onBack={() => router.back()}
            backLabel={t('rebalancing.page.back')}
            className="mb-6"
        />

        {/* Demo Alert */}
        {isDemo && (
          <DemoNotice className="mb-6">{t('common:demoAlert.rebalancing')}</DemoNotice>
        )}

        {/* Tab Navigation */}
        <div className="mb-6 border-b border-gray-200 dark:border-gray-700">
          <nav className="flex overflow-x-auto scrollbar-hide -mb-px" aria-label="Tabs">
            {tabs.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.id;

              return (
                <button
                  key={tab.id}
                  onClick={() => setActiveTab(tab.id)}
                  className={`
                    flex items-center py-3 px-3 sm:px-4 border-b-2 font-medium text-xs sm:text-sm transition-colors whitespace-nowrap flex-shrink-0 min-h-[48px] gap-1.5
                    ${isActive
                      ? 'border-blue-600 text-blue-600 dark:border-blue-400 dark:text-blue-400'
                      : 'border-transparent text-gray-600 dark:text-gray-400 hover:text-gray-700 dark:hover:text-gray-300 hover:border-gray-300 dark:hover:border-gray-600'
                    }
                  `}
                >
                  <Icon className="w-4 h-4 flex-shrink-0" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        {/* Tab Content */}
        <div className="space-y-6">
          {activeTab === 'overview' && (
            <AssetAllocationCard
              allocations={rebalancingData.allocations}
              totalAssets={rebalancingData.totalAssets}
              availableFunds={rebalancingData.availableFunds}
              lastUpdated={new Date()}
              onTargetUpdate={!isDemo ? handleTargetUpdate : undefined}
              isDemo={isDemo}
            />
          )}

          {activeTab === 'plan' && !isDemo && (
            <form
              className="flex flex-wrap items-end gap-3"
              onSubmit={(e) => {
                e.preventDefault();
                const amount = Math.max(0, Number(contributionInput) || 0);
                setContribution(amount);
                fetchRebalancingData(amount, true);
              }}
            >
              <label className="flex flex-col gap-1 text-sm font-medium text-gray-700 dark:text-gray-300">
                {t('rebalancing.invest.label')}
                <input
                  type="number"
                  inputMode="numeric"
                  min={0}
                  step={1000}
                  value={contributionInput}
                  onChange={(e) => setContributionInput(e.target.value)}
                  placeholder={t('rebalancing.invest.placeholder')}
                  className="w-48 rounded-lg border border-gray-300 dark:border-gray-600 bg-white dark:bg-gray-800 px-3 py-2 text-gray-900 dark:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400"
                />
              </label>
              <button type="submit" className="rounded-lg bg-primary-600 px-4 py-2 text-sm font-medium text-white hover:bg-primary-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400">
                {t('rebalancing.invest.submit')}
              </button>
              {contribution > 0 && (
                <button
                  type="button"
                  className="rounded-lg border border-gray-300 dark:border-gray-600 px-4 py-2 text-sm text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-gray-700"
                  onClick={() => { setContribution(0); setContributionInput(''); fetchRebalancingData(0, true); }}
                >
                  {t('rebalancing.invest.clear')}
                </button>
              )}
              <p className="basis-full text-xs text-gray-500 dark:text-gray-400">
                {contribution > 0 ? t('rebalancing.invest.active') : t('rebalancing.invest.hint')}
              </p>
            </form>
          )}

          {activeTab === 'plan' && (
            <RebalancingPlanCard
              actions={rebalancingData.actions}
              availableFunds={rebalancingData.availableFunds}
              totalDeficit={rebalancingData.totalDeficit}
            />
          )}

          {activeTab === 'simulator' && (
            <WhatIfSimulator
              assets={rebalancingData.allocations.map(a => ({
                asset: a.asset,
                currentValue: a.currentValue,
                targetPct: a.targetPct
              }))}
              totalAssets={rebalancingData.totalAssets}
            />
          )}
        </div>

        {/* Additional Info */}
        <div className="mt-8 p-6 bg-blue-50 dark:bg-blue-900/20 rounded-xl">
          <h3 className="text-lg font-semibold text-blue-900 dark:text-blue-100 mb-3">
            {t('rebalancing.page.about')}
          </h3>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm text-blue-900 dark:text-blue-200">
            <div>
              <h4 className="font-medium mb-2">{t('rebalancing.tab.allocation')}</h4>
              <ul className="list-disc list-inside space-y-1 text-blue-800 dark:text-blue-300">
                <li>{t('rebalancing.page.help.allocation1')}</li>
                <li>{t('rebalancing.page.help.allocation2')}</li>
                <li>{t('rebalancing.page.help.allocation3')}</li>
              </ul>
            </div>
            <div>
              <h4 className="font-medium mb-2">{t('rebalancing.tab.plan')}</h4>
              <ul className="list-disc list-inside space-y-1 text-blue-800 dark:text-blue-300">
                <li>{t('rebalancing.page.help.plan1')}</li>
                <li>{t('rebalancing.page.help.plan2')}</li>
                <li>{t('rebalancing.page.help.plan3')}</li>
              </ul>
            </div>
            <div>
              <h4 className="font-medium mb-2">{t('whatIf.title')}</h4>
              <ul className="list-disc list-inside space-y-1 text-blue-800 dark:text-blue-300">
                <li>{t('rebalancing.page.help.whatIf1')}</li>
                <li>{t('rebalancing.page.help.whatIf2')}</li>
                <li>{t('rebalancing.page.help.whatIf3')}</li>
              </ul>
            </div>
          </div>
        </div>
      </div>
    </DashboardLayout>
  );
}
