'use client';

/**
 * 房價地圖: Taiwan (or 新竹) tilted into 3D, a column on each region as tall as
 * its median home price, and your buying power as a water line across them.
 * Regions under it are unlocked, the rest locked, and the header keeps score:
 * how many are unlocked and which is next. Prices: the last four quarters of
 * 實價登錄 residential sales (backend/scripts/build_housing_map.py).
 *
 * Plain SVG: an oblique transform tilts the map, columns are three faces drawn
 * in screen space. Every region is also a button in the list under the map,
 * which is how a phone or a keyboard picks one.
 */
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CheckCircleIcon, LockClosedIcon, MapIcon } from '@heroicons/react/24/outline';
import { Card } from '@/components/ui/Card';
import { usePrivacy } from '@/contexts/PrivacyContext';
import { cn } from '@/utils/cn';
import { unlocks, type MapRegion } from '@/lib/housing/priceMap';
import { useWanAmount } from './MoneyFields';
import data from '@/data/housingMap.json';

interface Region extends MapRegion {
    d: string;
    c: number[];
    inset?: boolean;
    p25?: number;
    p75?: number;
    pingPrice?: number | null;
}
type View = 'taiwan' | 'hsinchu';

// The tilt: y squashed (seen from the south, above), x leaning with depth.
const SQUASH = 0.58;
const SHEAR = 0.22;
const tilt = (x: number, y: number): [number, number] => [x + SHEAR * y, SQUASH * y];

const COUNTIES = data.counties as Region[];
const FOLDED = 6;
const HSINCHU: Region[] = [...(data.towns.J as Region[]), ...COUNTIES.filter((c) => c.id === 'O')];

function bounds(regions: Region[]) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const r of regions) {
        const n = r.d.match(/-?\d+(\.\d+)?/g) ?? [];
        for (let i = 0; i + 1 < n.length; i += 2) {
            const [x, y] = tilt(Number(n[i]), Number(n[i + 1]));
            x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
        }
    }
    return { x0, y0, w: x1 - x0, h: y1 - y0 };
}

interface Props {
    /** The page's comfortable price: what you can buy without strain. */
    buyingPower: number;
    /** Down payment + buying costs, % of the price: the cash a region asks for. */
    cashPct: number;
}

export function HousingPriceMap({ buyingPower, cashPct }: Props) {
    const { t } = useTranslation('common');
    const { isValueVisible } = usePrivacy();
    const wan = useWanAmount();
    const money = (v: number) => (isValueVisible ? wan(v).replace(' ', ' ') : '•••');
    const [view, setView] = useState<View>('taiwan');
    const [selected, setSelected] = useState<string | null>(null);
    const [showAll, setShowAll] = useState(false);
    // Columns rise once the map is on screen (instantly under reduced motion).
    const [grown, setGrown] = useState(false);
    useEffect(() => { const id = requestAnimationFrame(() => setGrown(true)); return () => cancelAnimationFrame(id); }, []);

    const regions = view === 'taiwan' ? COUNTIES : HSINCHU;
    const game = useMemo(() => unlocks(regions, buyingPower), [regions, buyingPower]);
    const geo = useMemo(() => {
        const b = bounds(regions);
        const top = Math.max(...regions.map((r) => r.median ?? 0)) || 1;
        const colH = b.w * 0.42;
        const colW = b.w * 0.022;
        const pad = b.w * 0.04;
        return { ...b, top, colH, colW, pad, viewBox: `${b.x0 - pad} ${b.y0 - colH - pad} ${b.w + pad * 2} ${b.h + colH + pad * 2}` };
    }, [regions]);

    // Thin regions (too few sales) are never scored, so never shown as unlocked.
    const isUnlocked = (r: Region) => r.median != null && !r.sparse && r.median <= buyingPower;
    const pick = (id: string) => setSelected((s) => (s === id ? null : id));
    const chosen = regions.find((r) => r.id === selected) ?? null;
    // Cheapest first: the unlocked, then the locked, then the thin and the unsold.
    const list = [...game.unlocked].reverse().concat(game.locked, game.thin, regions.filter((x) => x.median == null)) as Region[];
    const frontier = Math.max(0, Math.min(game.unlocked.length - 2, list.length - FOLDED));
    const priced = game.unlocked.length + game.locked.length;
    const unit = t(view === 'taiwan' ? 'housing.map.unitCounty' : 'housing.map.unitTown');

    // Back to front, so a nearer column covers the one behind it.
    const columns = regions
        .filter((r) => r.median)
        .map((r) => ({ r, base: tilt(r.c[0], r.c[1]) }))
        .sort((a, b) => a.base[1] - b.base[1]);

    return (
        <Card padding="md" clip>
            <div className="flex items-center gap-2">
                <h3 className="flex items-center gap-1.5 text-sm font-semibold text-gray-700 dark:text-gray-300">
                    <MapIcon className="w-4 h-4 shrink-0 text-primary-700 dark:text-primary-400" />
                    {t('housing.map.title', 'House price map')}
                </h3>
                <div role="group" aria-label={t('housing.map.viewLabel', 'Map area')} className="ml-auto grid grid-cols-2 gap-1 p-1 rounded-xl bg-gray-100 dark:bg-gray-700/60">
                    {(['taiwan', 'hsinchu'] as const).map((v) => (
                        <button key={v} type="button" aria-pressed={view === v} onClick={() => { setView(v); setSelected(null); }}
                            className={cn('min-h-[44px] px-3 rounded-lg text-xs font-bold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400',
                                view === v ? 'bg-white dark:bg-gray-800 text-gray-900 dark:text-white shadow-sm' : 'text-gray-600 dark:text-gray-300')}>
                            {t(`housing.map.view.${v}`)}
                        </button>
                    ))}
                </div>
            </div>

            {/* The score */}
            <div className="mt-3 rounded-xl bg-gradient-to-br from-prosperity-50 to-primary-50 dark:from-prosperity-900/20 dark:to-primary-900/20 px-4 py-3">
                <p className="text-xs font-semibold text-gray-600 dark:text-gray-300">
                    {t('housing.map.power', { amount: money(buyingPower), defaultValue: 'Your buying power {{amount}}' })}
                </p>
                <p className="mt-1 text-2xl font-extrabold tracking-tight text-gray-900 dark:text-white tabular-nums">
                    {t('housing.map.score', { unlocked: game.unlocked.length, total: priced, unit, defaultValue: '{{unlocked}} / {{total}} {{unit}} unlocked' })}
                </p>
                <div role="progressbar" aria-label={t('housing.map.scoreLabel', 'Regions unlocked')} aria-valuemin={0} aria-valuemax={priced} aria-valuenow={game.unlocked.length}
                    className="mt-2 h-2 rounded-full bg-white/70 dark:bg-gray-700 overflow-hidden">
                    <div className="h-full rounded-full bg-gradient-to-r from-prosperity-400 to-prosperity-600 motion-safe:transition-[width] motion-safe:duration-700"
                        style={{ width: `${priced ? (game.unlocked.length / priced) * 100 : 0}%` }} />
                </div>
                <p className="mt-2 text-sm text-gray-700 dark:text-gray-300">
                    {game.next
                        ? t('housing.map.next', { name: game.next.region.name, gap: money(game.next.gap), defaultValue: 'Next: {{name}}, {{gap}} more buying power' })
                        : t('housing.map.all', 'Every region with sales is within reach.')}
                </p>
            </div>

            <svg viewBox={geo.viewBox} className="mt-3 block w-full h-auto select-none" aria-hidden="true">
                <g transform={`matrix(1 0 ${SHEAR} ${SQUASH} 0 0)`}>
                    {regions.map((r) => (
                        <path key={r.id} d={r.d} onClick={() => pick(r.id)}
                            vectorEffect="non-scaling-stroke"
                            className={cn('cursor-pointer stroke-white dark:stroke-gray-800 transition-colors',
                                r.id === selected ? 'fill-primary-300 dark:fill-primary-700'
                                    : r.median == null ? 'fill-gray-100 dark:fill-gray-800'
                                        : isUnlocked(r) ? 'fill-prosperity-200 dark:fill-prosperity-800' : 'fill-gray-200 dark:fill-gray-700')}
                            strokeWidth={1} />
                    ))}
                </g>
                {columns.map(({ r, base: [bx, by] }) => {
                    const h = ((r.median ?? 0) / geo.top) * geo.colH;
                    const w = geo.colW;
                    const dx = w * 0.55, dy = w * 0.35; // the side face's depth
                    const open = isUnlocked(r);
                    // Hidden in privacy mode: its height against a public median gives buying power away.
                    const water = open || !isValueVisible ? null : Math.min(h, (Math.max(0, buyingPower) / (r.median ?? 1)) * h);
                    const tone = r.id === selected ? 'primary' : open ? 'prosperity' : 'gray';
                    const face = { primary: 'fill-primary-500', prosperity: 'fill-prosperity-500', gray: 'fill-gray-400 dark:fill-gray-500' }[tone];
                    const side = { primary: 'fill-primary-700', prosperity: 'fill-prosperity-700', gray: 'fill-gray-500 dark:fill-gray-600' }[tone];
                    const topFace = { primary: 'fill-primary-300', prosperity: 'fill-prosperity-300', gray: 'fill-gray-300 dark:fill-gray-400' }[tone];
                    const x = bx - w / 2;
                    return (
                        <g key={r.id} onClick={() => pick(r.id)} className={cn('cursor-pointer motion-safe:transition-transform motion-safe:duration-700', r.sparse && 'opacity-60')}
                            style={{ transformBox: 'fill-box', transformOrigin: 'bottom', transform: grown ? 'scaleY(1)' : 'scaleY(0)' }}>
                            <polygon className={side} points={`${x + w},${by} ${x + w + dx},${by - dy} ${x + w + dx},${by - dy - h} ${x + w},${by - h}`} />
                            <rect className={face} x={x} y={by - h} width={w} height={h} />
                            <polygon className={topFace} points={`${x},${by - h} ${x + w},${by - h} ${x + w + dx},${by - dy - h} ${x + dx},${by - dy - h}`} />
                            {water != null && (
                                // How far your buying power reaches up a locked column.
                                <rect className="fill-primary-500/70" x={x} y={by - water - w * 0.12} width={w} height={w * 0.24} />
                            )}
                        </g>
                    );
                })}
                {chosen && chosen.median != null && (() => {
                    const [bx, by] = tilt(chosen.c[0], chosen.c[1]);
                    const h = (chosen.median / geo.top) * geo.colH;
                    return (
                        <text x={bx} y={by - h - geo.colW} textAnchor="middle" className="fill-gray-900 dark:fill-white stroke-white dark:stroke-gray-900 font-bold"
                            style={{ fontSize: geo.w * 0.032, paintOrder: 'stroke', strokeWidth: geo.w * 0.006 }}>
                            {chosen.name}
                        </text>
                    );
                })()}
            </svg>

            <p className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-xs text-gray-500 dark:text-gray-400">
                <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-prosperity-500" />{t('housing.map.legendOpen', 'Within reach')}</span>
                <span className="inline-flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm bg-gray-400" />{t('housing.map.legendLocked', 'Not yet')}</span>
                <span className="inline-flex items-center gap-1"><span className="w-2.5 h-1 rounded-sm bg-primary-500" />{t('housing.map.legendWater', 'How far your buying power reaches')}</span>
            </p>

            {chosen && (
                <div className="mt-3 rounded-xl border border-gray-200 dark:border-gray-700 px-4 py-3" aria-live="polite">
                    <p className="flex items-center gap-2 font-bold text-gray-900 dark:text-white">
                        {chosen.name}
                        {chosen.median != null && (chosen.sparse
                            ? <span className="text-xs font-semibold text-gray-500 dark:text-gray-400">{t('housing.map.notScored', 'Too few sales to score')}</span>
                            : isUnlocked(chosen)
                            ? <span className="text-xs font-semibold text-prosperity-700 dark:text-prosperity-400">{t('housing.map.unlocked', 'Unlocked')}</span>
                            : <span className="text-xs font-semibold text-gray-500 dark:text-gray-400">{t('housing.map.gap', { gap: money(chosen.median - Math.max(0, buyingPower)), defaultValue: '{{gap}} to go' })}</span>)}
                    </p>
                    {chosen.median != null ? (
                        <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-sm tabular-nums">
                            <dt className="text-gray-500 dark:text-gray-400">{t('housing.map.median', 'Median price')}</dt>
                            <dd className="font-semibold text-gray-900 dark:text-white">{money(chosen.median)}</dd>
                            {chosen.p25 != null && chosen.p75 != null && (<>
                                <dt className="text-gray-500 dark:text-gray-400">{t('housing.map.middleHalf', 'Middle half')}</dt>
                                <dd className="text-gray-900 dark:text-white">{money(chosen.p25)}–{money(chosen.p75)}</dd>
                            </>)}
                            {chosen.pingPrice ? (<>
                                <dt className="text-gray-500 dark:text-gray-400">{t('housing.map.perPing', 'Per 坪')}</dt>
                                <dd className="text-gray-900 dark:text-white">{money(chosen.pingPrice)}</dd>
                            </>) : null}
                            <dt className="text-gray-500 dark:text-gray-400">{t('housing.map.cash', { pct: cashPct, defaultValue: 'Cash needed ({{pct}}%)' })}</dt>
                            <dd className="text-gray-900 dark:text-white">{money((chosen.median * cashPct) / 100)}</dd>
                        </dl>
                    ) : null}
                    <p className="mt-2 text-xs text-gray-500 dark:text-gray-400">
                        {chosen.median == null
                            ? t('housing.map.noSales', 'No home sales recorded here in the last year.')
                            : chosen.sparse
                                ? t('housing.map.sparse', { n: chosen.n, defaultValue: 'Only {{n}} sales: a rough guide.' })
                                : t('housing.map.sales', { n: chosen.n.toLocaleString(), defaultValue: '{{n}} sales' })}
                    </p>
                </div>
            )}

            {/* Every region as a button: the way to pick one on a phone or by keyboard.
                Folded to the six around your buying power (the last two unlocked,
                the next four to unlock): all 21 took half a phone screen. */}
            <ul className="mt-3 grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                {(showAll ? list : list.slice(frontier, frontier + FOLDED)).map((r) => {
                    const region = r as Region;
                    return (
                        <li key={r.id}>
                            <button type="button" onClick={() => pick(r.id)} aria-pressed={selected === r.id}
                                className={cn('w-full min-h-[44px] flex items-center gap-1.5 rounded-lg px-2.5 text-left text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400',
                                    selected === r.id ? 'bg-primary-50 dark:bg-primary-900/30 ring-1 ring-primary-300' : 'bg-gray-50 dark:bg-gray-900/40 hover:bg-gray-100 dark:hover:bg-gray-800')}>
                                {isUnlocked(region)
                                    ? <CheckCircleIcon className="w-4 h-4 shrink-0 text-prosperity-600 dark:text-prosperity-400" aria-label={t('housing.map.unlocked', 'Unlocked')} />
                                    : <LockClosedIcon className="w-4 h-4 shrink-0 text-gray-400" aria-label={t('housing.map.locked', 'Locked')} />}
                                <span className="font-semibold text-gray-900 dark:text-white truncate">{r.name}</span>
                                <span className={cn('ml-auto tabular-nums text-gray-600 dark:text-gray-400', r.sparse && 'italic')}>{r.median == null ? '—' : money(r.median)}</span>
                            </button>
                        </li>
                    );
                })}
            </ul>
            {list.length > FOLDED && (
                <button type="button" onClick={() => setShowAll((v) => !v)} aria-expanded={showAll}
                    className="mt-2 w-full min-h-[44px] rounded-lg text-sm font-semibold text-primary-700 dark:text-primary-400 hover:bg-primary-50 dark:hover:bg-primary-900/20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-400">
                    {showAll ? t('housing.map.showLess', 'Show fewer') : t('housing.map.showAll', { n: list.length, defaultValue: 'Show all {{n}}' })}
                </button>
            )}

            <p className="mt-3 text-xs text-gray-500 dark:text-gray-400">
                {t('housing.map.source', {
                    quarters: data.quarters.join('、'), through: data.through, sales: data.sales.toLocaleString(),
                    defaultValue: 'Median total price (parking included) of {{sales}} home sales, quarters {{quarters}}, through {{through}}; sales between relatives and other special cases left out. Source: 內政部 實價登錄. 新竹市 records no district, so it is one region.',
                })}
            </p>
        </Card>
    );
}
