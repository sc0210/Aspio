import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';

interface MutationError extends Error {
  response?: {
    data?: {
      message?: string;
      detail?: string;
    };
  };
}
import { useSession } from 'next-auth/react';
import { useTranslation } from 'react-i18next';
import { apiClient } from '@/lib/api-client';
import { toast } from 'react-hot-toast';
import { QUERY_KEYS, invalidateDashboardData } from './useDataSynchronization';
import { useDemo } from '@/contexts/DemoContext';
import { useAppMode } from '@/hooks/useAppMode';
import type { FinancialGoal } from '@/shared/types';

export interface Goal {
    id: string;
    userId: string;
    title: string;
    description?: string;
    category: string;
    priority: 'high' | 'medium' | 'low';
    status: 'active' | 'completed' | 'paused' | 'cancelled';
    targetAmount: number;
    currentAmount: number;
    progressPercentage: number;
    remainingAmount: number;
    /** Life Wallet cash still set aside for this goal (TWD). */
    reservedAmount?: number;
    /** Cash already spent from the goal's reserve (TWD). */
    spentAmount?: number;
    /** Progress recorded before goals reserved cash: counts, holds no money. */
    legacyAmount?: number;
    /** Market value (TWD) of the holdings the goal's money bought, the part of
     *  it in stocks/funds/crypto, and progress at market value. */
    investedAmount?: number;
    atRiskAmount?: number;
    /** What those holdings cost (TWD, today's rate): investedAmount − this is their gain. */
    investedCost?: number;
    valueAmount?: number | null;
    /** An emergency-fund goal: valueAmount is the Emergency Wallet balance. */
    tracksEmergency?: boolean;
    /** The shared goal (Savings) this goal backs your side of. */
    sharedGoalId?: string | null;
    currency: string;
    targetDate?: string;
    startedAt: string;
    completedAt?: string;
    createdAt: string;
    updatedAt: string;
    milestones?: GoalMilestone[];
    contributions?: GoalContribution[];
}

export interface GoalMilestone {
    id: string;
    goalId: string;
    title: string;
    description?: string;
    amount: number;
    targetDate?: string;
    isCompleted: boolean;
    completedAt?: string;
    createdAt: string;
    updatedAt: string;
}

export interface GoalContribution {
    id: string;
    goalId: string;
    /** reserve / release / legacy. amount is signed: a release is negative. */
    kind?: 'reserve' | 'release' | 'legacy' | 'gain' | 'assign';
    amount: number;
    contributionDate: string;
    notes?: string;
    transactionId?: string;
    createdAt: string;
}

export interface CreateGoalData {
    title: string;
    description?: string;
    category: string;
    priority?: 'high' | 'medium' | 'low';
    target_amount: number;
    current_amount?: number;
    currency?: string;
    target_date?: string;
    milestones?: Array<{
        title: string;
        description?: string;
        amount: number;
        target_date?: string;
    }>;
}

/** A field left out keeps its value; null clears it. */
export interface UpdateGoalData {
    title?: string;
    description?: string | null;
    category?: string;
    priority?: 'high' | 'medium' | 'low';
    status?: 'active' | 'completed' | 'paused' | 'cancelled';
    target_amount?: number;
    target_date?: string | null;
}

/** Reserve (or release) Life Wallet cash for a goal. */
export interface ContributeData {
    amount: number;
    contribution_date?: string;
    notes?: string;
}

/** The Life Wallet balance, what goals have reserved of it, and what is free (TWD). */
export interface LifeCash {
    lifeBalance: number;
    reserved: number;
    available: number;
}

/** The message the backend wrote for the user, else `fallback`. */
function serverMessage(error: unknown, fallback: string): string {
    const status = (error as { status?: unknown })?.status;
    const message = error instanceof Error ? error.message : '';
    // ApiError carries the backend's own message; a bare "HTTP error!" does not help.
    if (typeof status === 'number' && message && !message.startsWith('HTTP error!')) return message;
    return fallback;
}

/**
 * A goal's progress in percent (0–100).
 *
 * Uses the server's progressPercentage when it is a real number, and otherwise
 * derives it from current/target. Never let a missing value read as "fine":
 * `undefined < 70` is false, which is how three overdue demo goals all counted
 * as on track (At-Risk 0).
 */
export function goalProgressPercent(goal: Pick<Goal, 'currentAmount' | 'targetAmount'> & { progressPercentage?: number | null }): number {
    const stored = goal.progressPercentage;
    if (typeof stored === 'number' && Number.isFinite(stored)) return stored;
    const target = Number(goal.targetAmount) || 0;
    const current = Number(goal.currentAmount) || 0;
    return target > 0 ? (current / target) * 100 : 0;
}

/**
 * Demo fixtures are `FinancialGoal`s (Date fields, no derived amounts). Shape
 * them as the API's `Goal` rather than force-casting, so the derived fields
 * every consumer reads actually exist.
 */
export function demoGoalToGoal(g: FinancialGoal, emergencyBalance?: number): Goal {
    const iso = (d: Date | string | undefined) =>
        d === undefined ? undefined : (d instanceof Date ? d.toISOString() : String(d));
    const targetAmount = Number(g.targetAmount) || 0;
    const currentAmount = Number(g.currentAmount) || 0;
    return {
        id: g.id,
        userId: g.userId,
        title: g.title,
        description: g.description,
        category: g.category,
        priority: g.priority,
        status: g.status,
        targetAmount,
        currentAmount,
        progressPercentage: goalProgressPercent({ targetAmount, currentAmount }),
        remainingAmount: Math.max(0, targetAmount - currentAmount),
        // Demo goals' progress is Life cash they hold (goals/reservations.py),
        // except an emergency fund, which follows the Emergency Wallet.
        reservedAmount: g.category === 'emergency_fund' ? 0 : currentAmount,
        tracksEmergency: g.category === 'emergency_fund',
        // What an emergency fund follows: the demo's Emergency Wallet.
        valueAmount: g.category === 'emergency_fund' && emergencyBalance !== undefined ? emergencyBalance : undefined,
        currency: g.currency,
        targetDate: iso(g.targetDate),
        startedAt: iso(g.createdAt) ?? new Date().toISOString(),
        createdAt: iso(g.createdAt) ?? new Date().toISOString(),
        updatedAt: iso(g.updatedAt) ?? new Date().toISOString(),
        milestones: (g.milestones ?? []).map((m) => ({
            id: m.id,
            goalId: g.id,
            title: m.title,
            description: m.description,
            amount: m.amount,
            targetDate: iso(m.targetDate),
            isCompleted: m.isCompleted,
            completedAt: iso(m.completedAt),
            createdAt: iso(g.createdAt) ?? new Date().toISOString(),
            updatedAt: iso(g.updatedAt) ?? new Date().toISOString(),
        })),
        contributions: [],
    };
}

export function useGoals(status?: string, category?: string) {
    const { data: session } = useSession();
    const { isDemoMode, demoGoals, demoRevision, getDemoStats } = useDemo();

    return useQuery<Goal[]>({
        // Include mode + user so demo and auth caches never collide; demo also
        // carries the revision so a demo write refetches the updated fixtures.
        queryKey: [QUERY_KEYS.GOALS, status, category, isDemoMode ? `demo-${demoRevision ?? 0}` : (session?.user?.id || 'anon')],
        queryFn: async () => {
            if (isDemoMode) {
                const emergency = Number(getDemoStats?.().emergency_wallet) || 0;
                let filtered = (demoGoals ?? []).map((g) => demoGoalToGoal(g, emergency));
                if (status) filtered = filtered.filter(g => g.status === status);
                if (category) filtered = filtered.filter(g => g.category === category);
                return filtered;
            }

            // The endpoint pages at 50 by default; the goals page filters on the
            // client, so ask for its maximum.
            const params = new URLSearchParams({ limit: '200' });
            if (status) params.append('status', status);
            if (category) params.append('category', category);

            const response = await apiClient.get<Goal[]>(
                `/goals/${params.toString() ? `?${params.toString()}` : ''}`
            );
            return response.data || [];
        },
        enabled: !!session || isDemoMode,
        placeholderData: [] as Goal[],
        staleTime: isDemoMode ? 1000 * 60 * 60 : 60_000,
        refetchOnMount: true,
        refetchOnWindowFocus: !isDemoMode,
    });
}

/** Demo writes resolve to this instead of calling the backend (it 401s there). */
const DEMO_WRITE = { demo: true } as const;
const isDemoWrite = (r: unknown): boolean =>
    !!r && typeof r === 'object' && (r as { demo?: unknown }).demo === true;

/** Demo-mode plumbing shared by the goal mutations. */
function useGoalDemoWrites() {
    const { isDemo } = useAppMode();
    const demo = useDemo();
    const queryClient = useQueryClient();
    const { t } = useTranslation(['common']);
    return {
        isDemo,
        demo,
        /** The demo fixtures changed: show the simulated toast and refresh. */
        done: () => {
            queryClient.invalidateQueries({ queryKey: [QUERY_KEYS.GOALS] });
            toast.success(t('common:demoAlert.changesSimulated'));
        },
    };
}

export function useCreateGoal() {
    const queryClient = useQueryClient();
    const { t } = useTranslation(['goals']);
    const { isDemo, demo, done } = useGoalDemoWrites();

    return useMutation({
        mutationFn: async (data: CreateGoalData): Promise<Goal | typeof DEMO_WRITE> => {
            if (isDemo) {
                demo.addDemoGoal?.({
                    title: data.title,
                    description: data.description,
                    category: data.category as FinancialGoal['category'],
                    priority: data.priority ?? 'medium',
                    status: 'active',
                    targetAmount: Number(data.target_amount) || 0,
                    currentAmount: Number(data.current_amount) || 0,
                    currency: data.currency ?? 'TWD',
                    targetDate: data.target_date ? new Date(data.target_date) : new Date(),
                });
                return DEMO_WRITE;
            }
            // Trailing slash: the router mounts create at "/goals/", and the
            // slash-less path costs a 307 redirect on every create.
            const response = await apiClient.post<Goal>(
                '/goals/',
                data
            );
            return response.data!;
        },
        onSuccess: (result) => {
            if (isDemoWrite(result)) return done();
            queryClient.invalidateQueries({ queryKey: [QUERY_KEYS.GOALS] });
            // Refetch ALL instances (active + inactive) so dashboard & portfolio stay in sync
            queryClient.refetchQueries({ queryKey: [QUERY_KEYS.GOALS], type: 'all' });
            queryClient.invalidateQueries({ queryKey: [QUERY_KEYS.LIFE_CASH] });
            invalidateDashboardData(queryClient);
            toast.success(t('goals:toast.created'));
        },
        onError: (error: MutationError) => {
            console.error('[useCreateGoal] Mutation failed:', error);
            console.error('[useCreateGoal] Error response:', error.response?.data);
            const errorMessage = error.response?.data?.message ||
                error.response?.data?.detail ||
                serverMessage(error, t('goals:toast.createFailed'));
            toast.error(errorMessage);
        },
    });
}

export function useUpdateGoal() {
    const queryClient = useQueryClient();
    const { t } = useTranslation(['goals']);

    const { isDemo, demo, done } = useGoalDemoWrites();

    return useMutation({
        mutationFn: async ({ id, data }: { id: string; data: UpdateGoalData }): Promise<Goal | typeof DEMO_WRITE> => {
            if (isDemo) {
                const updates: Partial<FinancialGoal> = {};
                if (data.title !== undefined) updates.title = data.title;
                if (data.description !== undefined) updates.description = data.description ?? undefined;
                if (data.category !== undefined) updates.category = data.category as FinancialGoal['category'];
                if (data.priority !== undefined) updates.priority = data.priority;
                if (data.status !== undefined && data.status !== 'cancelled') updates.status = data.status;
                if (data.target_amount !== undefined) updates.targetAmount = Number(data.target_amount);
                if (data.target_date !== undefined) updates.targetDate = data.target_date ? new Date(data.target_date) : undefined;
                demo.updateDemoGoal?.(id, updates);
                return DEMO_WRITE;
            }
            const response = await apiClient.put<Goal>(
                `/goals/${id}`,
                data
            );
            return response.data!;
        },
        onSuccess: (result, variables) => {
            if (isDemoWrite(result)) return done();
            queryClient.invalidateQueries({ queryKey: [QUERY_KEYS.GOALS] });
            queryClient.invalidateQueries({ queryKey: [QUERY_KEYS.GOALS, variables.id] });
            // Refetch ALL instances (active + inactive) so dashboard & portfolio stay in sync
            queryClient.refetchQueries({ queryKey: [QUERY_KEYS.GOALS], type: 'all' });
            queryClient.invalidateQueries({ queryKey: [QUERY_KEYS.LIFE_CASH] });
            invalidateDashboardData(queryClient);
            toast.success(t('goals:toast.updated'));
        },
        onError: (error: MutationError) => {
            console.error('[useUpdateGoal] onError called:', error);
            toast.error(serverMessage(error, t('goals:toast.updateFailed')));
        },
    });
}

export function useDeleteGoal() {
    const queryClient = useQueryClient();
    const { t } = useTranslation(['goals']);

    const { isDemo, demo, done } = useGoalDemoWrites();

    return useMutation({
        mutationFn: async (id: string): Promise<typeof DEMO_WRITE | void> => {
            if (isDemo) {
                demo.removeDemoGoal?.(id);
                return DEMO_WRITE;
            }
            await apiClient.delete(`/goals/${id}`);
        },
        onSuccess: (result) => {
            if (isDemoWrite(result)) return done();
            queryClient.invalidateQueries({ queryKey: [QUERY_KEYS.GOALS] });
            // Refetch ALL instances (active + inactive) so dashboard & portfolio stay in sync
            queryClient.refetchQueries({ queryKey: [QUERY_KEYS.GOALS], type: 'all' });
            queryClient.invalidateQueries({ queryKey: [QUERY_KEYS.LIFE_CASH] });
            invalidateDashboardData(queryClient);
            toast.success(t('goals:toast.deleted'));
        },
        onError: (error: MutationError) => {
            toast.error(serverMessage(error, t('goals:toast.deleteFailed')));
        },
    });
}

/**
 * The Life Wallet's cash: its balance, what goals have reserved, what is free.
 * Demo mode has no ledger behind its goals, so it reports nothing (callers
 * hide the figure).
 */
export function useLifeCash() {
    const { data: session } = useSession();
    const { isDemoMode, demoGoals, demoRevision, getDemoStats } = useDemo();

    return useQuery<LifeCash | null>({
        queryKey: [QUERY_KEYS.LIFE_CASH, isDemoMode ? `demo-${demoRevision ?? 0}` : (session?.user?.id || 'anon')],
        queryFn: async () => {
            if (isDemoMode) {
                // The demo's Life Wallet less what its goals hold, as the API computes it.
                const lifeBalance = Number(getDemoStats?.().life_wallet) || 0;
                const reserved = (demoGoals ?? [])
                    .map((g) => demoGoalToGoal(g))
                    .reduce((sum, g) => sum + (Number(g.reservedAmount) || 0), 0);
                return { lifeBalance, reserved, available: lifeBalance - reserved };
            }
            const response = await apiClient.get<LifeCash>('/goals/life-cash');
            const d = response.data;
            if (!d) return null;
            // Decimals arrive as strings: make them numbers before anyone adds them.
            return {
                lifeBalance: Number(d.lifeBalance) || 0,
                reserved: Number(d.reserved) || 0,
                available: Number(d.available) || 0,
            };
        },
        enabled: !!session || isDemoMode,
        staleTime: 30_000,
    });
}

/**
 * Reserve Life Wallet cash for a goal, or release it back. Nothing moves
 * between wallets: Life keeps the money and its free cash goes down (or up).
 */
function useGoalCash(kind: 'reserve' | 'release') {
    const queryClient = useQueryClient();
    const { t } = useTranslation(['goals']);

    const { isDemo, demo, done } = useGoalDemoWrites();

    return useMutation({
        mutationFn: async ({ goalId, data }: { goalId: string; data: ContributeData }): Promise<GoalContribution | typeof DEMO_WRITE> => {
            if (isDemo) {
                const goal = demo.demoGoals?.find((g) => g.id === goalId);
                if (goal) {
                    const delta = (Number(data.amount) || 0) * (kind === 'release' ? -1 : 1);
                    demo.updateDemoGoal?.(goalId, {
                        currentAmount: Math.max(0, (Number(goal.currentAmount) || 0) + delta),
                    });
                }
                return DEMO_WRITE;
            }
            const response = await apiClient.post<GoalContribution>(
                `/goals/${goalId}/${kind}`,
                data
            );
            return response.data!;
        },
        onSuccess: (result, variables) => {
            if (isDemoWrite(result)) return done();
            queryClient.invalidateQueries({ queryKey: [QUERY_KEYS.GOALS] });
            queryClient.invalidateQueries({ queryKey: [QUERY_KEYS.GOALS, variables.goalId] });
            queryClient.invalidateQueries({ queryKey: [QUERY_KEYS.LIFE_CASH] });
            // Refetch ALL instances (active + inactive) so dashboard & portfolio stay in sync
            queryClient.refetchQueries({ queryKey: [QUERY_KEYS.GOALS], type: 'all' });
            invalidateDashboardData(queryClient);
            toast.success(t(kind === 'release' ? 'goals:toast.released' : 'goals:toast.contributionAdded'));
        },
        onError: (error: unknown) => {
            toast.error(serverMessage(
                error,
                t(kind === 'release' ? 'goals:toast.releaseFailed' : 'goals:toast.contributionFailed'),
            ));
        },
    });
}

/** Reserve Life Wallet cash for a goal (the goal's "contribution"). */
export function useAddContribution() {
    return useGoalCash('reserve');
}

/** Release a goal's reserved cash back to the Life Wallet's free money. */
export function useReleaseFromGoal() {
    return useGoalCash('release');
}

/** A goal's rows (reserve, release, legacy, sale gain), newest first. Demo mode has none. */
export function useGoalContributions(goalId: string | undefined) {
    const { isDemo } = useAppMode();
    return useQuery({
        queryKey: [QUERY_KEYS.GOALS, goalId, 'contributions'],
        queryFn: async (): Promise<GoalContribution[]> => {
            const response = await apiClient.get<GoalContribution[]>(`/goals/${goalId}/contributions`);
            return (response.data ?? []).map((r) => ({ ...r, amount: Number(r.amount) || 0 }));
        },
        enabled: !!goalId && !isDemo,
    });
}

/** Correct a row's amount (always positive), date or note; or delete it (`data` null). */
/** Count a Portfolio lot the user already owns toward a goal, or stop counting it. No cash moves. */
export function useLinkHolding() {
    const queryClient = useQueryClient();
    const { t } = useTranslation(['goals']);
    return useMutation({
        mutationFn: async ({ goalId, holdingId, link }: { goalId: string; holdingId: string; link: boolean }) => {
            const url = `/goals/${goalId}/holdings/${holdingId}`;
            return link ? apiClient.post(url, {}) : apiClient.delete(url);
        },
        onSuccess: (_result, variables) => {
            queryClient.invalidateQueries({ queryKey: [QUERY_KEYS.GOALS] });
            queryClient.invalidateQueries({ queryKey: [QUERY_KEYS.HOLDINGS] });
            queryClient.invalidateQueries({ queryKey: [QUERY_KEYS.PORTFOLIO] });
            invalidateDashboardData(queryClient);
            toast.success(t(variables.link ? 'goals:link.linked' : 'goals:link.unlinked'));
        },
        onError: (error: unknown) => {
            toast.error(serverMessage(error, t('goals:link.failed')));
        },
    });
}

export function useEditContribution() {
    const queryClient = useQueryClient();
    const { t } = useTranslation(['goals']);
    return useMutation({
        mutationFn: async ({ goalId, id, data }: {
            goalId: string; id: string;
            data: { amount?: number; contributionDate?: string; notes?: string } | null;
        }) => {
            const url = `/goals/${goalId}/contributions/${id}`;
            return data ? apiClient.patch(url, data) : apiClient.delete(url);
        },
        onSuccess: (_result, variables) => {
            // The goals key prefixes the list, the goal and its rows alike.
            queryClient.invalidateQueries({ queryKey: [QUERY_KEYS.GOALS] });
            queryClient.invalidateQueries({ queryKey: [QUERY_KEYS.LIFE_CASH] });
            invalidateDashboardData(queryClient);
            toast.success(t(variables.data ? 'goals:history.updated' : 'goals:history.deleted'));
        },
        onError: (error: unknown) => {
            toast.error(serverMessage(error, t('goals:history.failed')));
        },
    });
}
