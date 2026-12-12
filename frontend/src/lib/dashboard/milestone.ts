/**
 * The next round net-worth figure to aim for, and how far along the way from
 * the last one. Steps grow with the total so the bar keeps moving: a 10萬 step
 * under 100萬, 50萬 under 500萬, 100萬 under 2000萬, then 500萬.
 */
export interface Milestone { next: number; prev: number; remaining: number; pct: number }

export function nextMilestone(netWorth: number): Milestone | null {
    if (!(netWorth > 0)) return null;
    const step = netWorth < 1e6 ? 1e5 : netWorth < 5e6 ? 5e5 : netWorth < 2e7 ? 1e6 : 5e6;
    const next = (Math.floor(netWorth / step) + 1) * step;
    const prev = next - step;
    return { next, prev, remaining: next - netWorth, pct: ((netWorth - prev) / step) * 100 };
}
