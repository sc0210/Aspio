/**
 * The price map's game: a region is unlocked when its median home price is
 * within your buying power (the page's comfortable price). Regions with no
 * sales are left out, and so are thin ones (too few sales): a median of nine
 * sales once "unlocked" 峨眉鄉 at 150萬, which is no home price at all. They
 * stay on the map, listed under `thin`.
 */
export interface MapRegion {
    id: string;
    name: string;
    median: number | null;
    n: number;
    sparse?: boolean;
}

export interface Unlocks {
    unlocked: MapRegion[];
    locked: MapRegion[];
    /** Too few sales to score: shown for reference only. */
    thin: MapRegion[];
    /** The cheapest region still above your buying power, and how far off it is. */
    next: { region: MapRegion; gap: number } | null;
}

export function unlocks(regions: MapRegion[], buyingPower: number): Unlocks {
    const withSales = regions.filter((r): r is MapRegion & { median: number } => r.median != null && r.median > 0);
    const priced = withSales.filter((r) => !r.sparse);
    const thin = withSales.filter((r) => r.sparse).sort((a, b) => a.median - b.median);
    const unlocked = priced.filter((r) => r.median <= buyingPower).sort((a, b) => b.median - a.median);
    const locked = priced.filter((r) => r.median > buyingPower).sort((a, b) => a.median - b.median);
    return {
        unlocked,
        locked,
        thin,
        next: locked[0] ? { region: locked[0], gap: locked[0].median - Math.max(0, buyingPower) } : null,
    };
}
