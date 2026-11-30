// Launch Radar model: ranks pre-token protocols by an implied launch value.
//
// The value model is priced off the snapshot itself, never off a list of names:
//   1. Every protocol that already trades gives one observation of what the market
//      pays per dollar of TVL in its category: mcap_usd / tvl_usd. The median of
//      those observations, per category, is the category multiple; categories with
//      few trading peers are blended toward the global median, and a category with
//      none uses the global median outright.
//   2. A pre-token protocol's implied value is its TVL times its category multiple,
//      tilted by its seven-day TVL growth (a launch is worth more while the protocol
//      is gathering deposits than while it sheds them) and by its maturity (a
//      protocol tracked for years with no token has a record a launch can be priced
//      on; one listed last month does not).
//
// implied = tvl_usd x category_multiple x growth_factor x maturity_factor
//
// The board ranks every rankable pre-token protocol in the snapshot, not only the
// house watchlist: the watchlist is the floor (the big, obvious names), and the
// rows below it are the early finds a radar exists for. Protocols whose token
// already trades are set aside in a separate "live" list so the two never mix.

export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

export interface ModelConstants {
  /** change_7d is clamped to +/- this many percent before it tilts the value. */
  growth_clamp_pct: number;
  /** Each clamped percent of 7d growth moves the value by this fraction. */
  growth_weight: number;
  /** Maturity factor for a protocol listed today. */
  maturity_floor: number;
  /** Extra maturity factor earned linearly across maturity_days. */
  maturity_range: number;
  /** Days of record over which the maturity factor saturates. */
  maturity_days: number;
  /** Age assumed when DefiLlama records no listing day. */
  unknown_age_days: number;
  /** Trading peers a category needs before its own median is trusted whole. */
  peer_trust: number;
}

export const MODEL: ModelConstants = {
  growth_clamp_pct: 30,
  growth_weight: 1.5,
  maturity_floor: 0.55,
  maturity_range: 0.45,
  maturity_days: 1095,
  unknown_age_days: 540,
  peer_trust: 4,
};

export const MODEL_VERSION = 'launch-radar-2';

/** Categories that are a wrapped, staked or bridged face of a token that trades. */
const PRODUCT_CATEGORIES = new Set([
  'Bridge',
  'Canonical Bridge',
  'Liquid Staking',
  'Liquid Restaking',
  'Restaked BTC',
  'CEX',
]);

/** Names that begin with an exchange's name are that exchange's own product. */
const EXCHANGE_PREFIXES = ['Binance', 'Coinbase', 'Bybit', 'Kraken', 'Bitget', 'OKX', 'Bitfinex', 'Gemini'];

/** A trailing version marker: a later version of a protocol that already launched. */
const VERSION_SUFFIX = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** Whole words that mark a wrapped or staked product of another asset. */
const PRODUCT_WORD = /\b(wrapped|staked|staking)\b/i;

export class SnapshotError extends Error {}

const DAY_MS = 86_400_000;

/** Whole days between the day DefiLlama began tracking a protocol and the snapshot day. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const start = Date.parse(`${listedAt}T00:00:00Z`);
  const end = Date.parse(`${asOf}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  return Math.max(0, Math.round((end - start) / DAY_MS));
}

/** A protocol records no token when both token fields are null. */
export function recordsNoToken(p: SnapshotProtocol): boolean {
  return p.gecko_id === null && p.symbol === null;
}

/** A pre-token protocol the radar may rank: no token recorded, and not a wrapped,
 *  staked or bridged product of one that trades, nor a later version, nor an
 *  exchange's own product. */
export function isRankable(p: SnapshotProtocol): boolean {
  if (!recordsNoToken(p)) return false;
  if (p.category !== null && PRODUCT_CATEGORIES.has(p.category)) return false;
  if (VERSION_SUFFIX.test(p.name)) return false;
  if (PRODUCT_WORD.test(p.name)) return false;
  if (EXCHANGE_PREFIXES.some((prefix) => p.name.startsWith(prefix))) return false;
  return true;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

export interface CategoryMultiple {
  multiple: number;
  peers: number;
  basis: 'category' | 'blended' | 'global';
}

/** The snapshot's own 5th and 95th percentile of the trading ratios: the band
 *  every observation is winsorized into before any median is taken. */
function percentileBand(sorted: number[]): { low: number; high: number } {
  if (sorted.length === 0) return { low: 0.01, high: 5 };
  const at = (q: number): number => sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(q * (sorted.length - 1))))]!;
  return { low: at(0.05), high: at(0.95) };
}

/** What the market pays per TVL dollar, learned from the protocols that trade:
 *  the median mcap/TVL of each category, blended toward the global median until
 *  a category has peer_trust trading peers of its own. Raw ratios are winsorized
 *  to the snapshot's 5-95 percentile band first: a peer whose token carries a
 *  whole company's value against a small protocol TVL (a 400x observation) is a
 *  broken denominator, and one of those must not price a whole category. */
export function categoryMultiples(snapshot: Snapshot): {
  byCategory: Map<string, CategoryMultiple>;
  global: number;
  winsor: { low: number; high: number };
} {
  const raw = new Map<string, number[]>();
  const allRaw: number[] = [];
  for (const p of snapshot.protocols) {
    if (p.mcap_usd === null || p.mcap_usd <= 0 || p.tvl_usd <= 0) continue;
    const ratio = p.mcap_usd / p.tvl_usd;
    if (!Number.isFinite(ratio) || ratio <= 0) continue;
    const key = p.category ?? 'Uncategorized';
    const list = raw.get(key) ?? [];
    list.push(ratio);
    raw.set(key, list);
    allRaw.push(ratio);
  }
  const winsor = percentileBand([...allRaw].sort((a, b) => a - b));
  const clamp = (v: number): number => Math.min(winsor.high, Math.max(winsor.low, v));
  const observations = new Map<string, number[]>();
  for (const [key, list] of raw) observations.set(key, list.map(clamp));
  const all = allRaw.map(clamp);
  const global = all.length > 0 ? median(all) : 0.2;
  const byCategory = new Map<string, CategoryMultiple>();
  for (const [key, list] of observations) {
    const own = median(list);
    if (list.length >= MODEL.peer_trust) {
      byCategory.set(key, { multiple: own, peers: list.length, basis: 'category' });
    } else {
      const blended = (list.length * own + (MODEL.peer_trust - list.length) * global) / MODEL.peer_trust;
      byCategory.set(key, { multiple: blended, peers: list.length, basis: 'blended' });
    }
  }
  return { byCategory, global, winsor };
}

export interface ValueParts {
  implied: number;
  multiple: number;
  multiplePeers: number;
  multipleBasis: 'category' | 'blended' | 'global';
  growthPct: number;
  growthFactor: number;
  maturityFactor: number;
  age: number | null;
}

/** One protocol's implied launch value and every part of the arithmetic. */
export function impliedValue(
  p: SnapshotProtocol,
  asOf: string,
  multiples: { byCategory: Map<string, CategoryMultiple>; global: number },
  model: ModelConstants = MODEL,
): ValueParts {
  const entry = multiples.byCategory.get(p.category ?? 'Uncategorized');
  const multiple = entry?.multiple ?? multiples.global;
  const growthPct = Math.min(model.growth_clamp_pct, Math.max(-model.growth_clamp_pct, p.change_7d ?? 0));
  const growthFactor = 1 + (growthPct / 100) * model.growth_weight;
  const age = ageDays(asOf, p.listed_at);
  const effectiveAge = age ?? model.unknown_age_days;
  const maturityFactor =
    model.maturity_floor + (Math.min(Math.max(effectiveAge, 0), model.maturity_days) / model.maturity_days) * model.maturity_range;
  const implied = Math.max(1, Math.round(p.tvl_usd * multiple * growthFactor * maturityFactor));
  return {
    implied,
    multiple,
    multiplePeers: entry?.peers ?? 0,
    multipleBasis: entry?.basis ?? 'global',
    growthPct,
    growthFactor,
    maturityFactor,
    age,
  };
}

// ---------------------------------------------------------------------------
// Farm plans. Each plan is generated from the protocol's own figures: its
// category decides the actions, its main chain the wallet and gas budget, its
// TVL the sensible position size, and its age how long to stay active.
// ---------------------------------------------------------------------------

const MAINNET_GAS_CHAINS = new Set(['Ethereum']);
const CHEAP_GAS_CHAINS = new Set(['Solana', 'Base', 'Arbitrum', 'Optimism', 'Polygon', 'BSC', 'Avalanche', 'Sui', 'Aptos', 'Near', 'Tron']);

function gasBudget(chain: string): string {
  if (MAINNET_GAS_CHAINS.has(chain)) return '$25-60 in ETH for gas across the plan';
  if (CHEAP_GAS_CHAINS.has(chain)) return '$2-8 in gas across the plan';
  return '$5-20 in gas across the plan';
}

function positionSize(tvl: number): number {
  if (tvl >= 500_000_000) return 2500;
  if (tvl >= 100_000_000) return 1000;
  if (tvl >= 25_000_000) return 500;
  return 250;
}

function activeWeeks(age: number | null): number {
  if (age === null) return 6;
  if (age >= 730) return 10;
  if (age >= 365) return 8;
  return 5;
}

interface CategoryPlay {
  open: string;
  deepen: string;
  diversify: string;
}

function playFor(category: string | null): CategoryPlay {
  switch (category) {
    case 'Lending':
      return {
        open: 'Supply the position as lending collateral in the protocol\'s main market and leave it supplied; lenders who only deposit on day one are the easiest to filter out.',
        deepen: 'Borrow a modest 30-40% against the collateral and re-supply it once, so the account shows both sides of the market, then repay and re-borrow monthly to stay active.',
        diversify: 'Rotate a second, smaller deposit through one of the protocol\'s other markets or chains each month, so activity is spread the way a real user\'s would be.',
      };
    case 'Dexs':
      return {
        open: 'Make the position in swaps spread across the week rather than one trade: swap into and out of the pool\'s main pairs in normal sizes, the way a regular trader would.',
        deepen: 'Add the position as liquidity to a main pair and keep it in range; liquidity that survives a volatile week counts for more than a deposit withdrawn the same day.',
        diversify: 'Trade a second pair and, if the protocol runs on more than one chain, repeat a smaller version of the same flow there so the account is not single-market.',
      };
    case 'Derivatives':
      return {
        open: 'Post the position as margin and open small long and short trades over several days, closing some at a profit and some at a loss; one-directional volume is easy to spot.',
        deepen: 'Keep a resting position open across weekly funding cycles and trade on at least three separate days a week, building a volume record that looks like a trader, not a script.',
        diversify: 'Use a second market or contract type the protocol offers (a different pair or expiry) for a quarter of the activity, so the history is not one repeated trade.',
      };
    case 'CDP':
      return {
        open: 'Open a vault: deposit the position as collateral and mint the protocol\'s stablecoin against it at a conservative ratio, well clear of the liquidation line.',
        deepen: 'Hold the minted stablecoin inside the ecosystem (a stability pool or a paired market) instead of selling it, and top the vault up or repay a slice each month.',
        diversify: 'Open a second, smaller vault against a different collateral type the protocol accepts, so the account uses more than one of its markets.',
      };
    case 'RWA':
      return {
        open: 'Complete the protocol\'s onboarding or KYC if it asks for it, then subscribe the position into its main real-world-asset vault or offering and hold the receipt position.',
        deepen: 'Stay through at least one full distribution or interest cycle and reinvest the payout inside the same product, which is the activity record these protocols reward.',
        diversify: 'Add a second, smaller subscription in a different asset or maturity the platform lists, so the account is not riding on a single offering.',
      };
    case 'Risk Curators':
    case 'Onchain Capital Allocator':
      return {
        open: 'Deposit the position into the curator\'s main vault and leave it deposited; these vaults allocate across lending markets, so a steady balance is the core signal.',
        deepen: 'Hold through several reallocation cycles (the curator moves funds between markets weekly) and claim or compound any yield inside the same vault rather than withdrawing it.',
        diversify: 'Split a second, smaller deposit across another vault from the same curator with a different risk profile, so the account shows a deliberate allocation, not a single click.',
      };
    case 'Yield':
    case 'Yield Aggregator':
      return {
        open: 'Deposit the position into the protocol\'s main yield vault and keep it there; the vault\'s strategy rotates the funds, so a balance that stays is the record being built.',
        deepen: 'Compound the yield back into the same vault at each harvest instead of withdrawing, and keep the position through at least two strategy rotations.',
        diversify: 'Place a second, smaller deposit in a vault on another asset or chain the protocol runs, so the account is active in more than one of its strategies.',
      };
    case 'Basis Trading':
      return {
        open: 'Deposit the position into the basis vault and leave it through a full funding cycle; the strategy earns from funding rates, so time in the vault is the signal.',
        deepen: 'Add to the position after the first cycle settles rather than withdrawing, and keep the balance steady through a week when funding turns negative.',
        diversify: 'Hold a second, smaller position in another of the protocol\'s vaults or tranches if it offers one, so the account is not in a single strategy.',
      };
    default:
      return {
        open: 'Make the position through the protocol\'s main product (its primary market, vault or pool) and leave it in place; a balance that stays is the core activity record.',
        deepen: 'Use a second core feature of the protocol with part of the position (another market, pool or chain it runs), and repeat a small action each week so the history has depth.',
        diversify: 'Spread a smaller second deposit across another chain or market the protocol lists, so the account reads as a genuine user rather than a single deposit.',
      };
  }
}

/** Five concrete steps per protocol, each carrying its cost or its time. */
export function farmSteps(p: SnapshotProtocol, age: number | null): string[] {
  const chain = p.chains[0] ?? 'Ethereum';
  const size = positionSize(p.tvl_usd);
  const weeks = activeWeeks(age);
  const play = playFor(p.category);
  const gas = gasBudget(chain);
  const steps = [
    `Set up a fresh wallet on ${chain} and fund it with about $${size} plus ${gas}; keep this wallet for ${p.name} only, so its activity record stays clean (about 20 minutes).`,
    play.open.replace('the position', `about $${size}`),
    play.deepen,
    `Stay active for ${weeks} weeks: one small action a week (a claim, a top-up or a rebalance of $25-50) at roughly $1-4 in gas a time, about 10 minutes a week, and never empty the account.`,
    play.diversify,
    `Watch ${p.name}'s official channels for a points program, snapshot or governance vote; if none has appeared after ${weeks} weeks, withdraw half and keep half working while you reassess (about 30 minutes).`,
  ];
  return steps.map((s) => s.trim()).filter((s) => s.length >= 20 && s.length <= 600);
}

// ---------------------------------------------------------------------------
// The board and the dashboard data.
// ---------------------------------------------------------------------------

export interface BoardRow {
  slug: string;
  name: string;
  rank: number;
  implied_value_usd: number;
  farm_steps: string[];
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  listed_at: string | null;
  age_days: number | null;
  category_multiple: number;
  multiple_peers: number;
  multiple_basis: 'category' | 'blended' | 'global';
  growth_factor: number;
  maturity_factor: number;
  watchlist: boolean;
}

export interface LiveRow {
  slug: string;
  name: string;
  symbol: string | null;
  category: string | null;
  tvl_usd: number;
  mcap_usd: number;
  multiple: number;
}

export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: string;
  model: ModelConstants & { global_multiple: number; winsor_low: number; winsor_high: number };
  rows: BoardRow[];
  live: LiveRow[];
  stats: {
    protocols: number;
    watchlist: number;
    board_rows: number;
    early_rows: number;
    live_rows: number;
    categories: number;
  };
}

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;

/** Rank every rankable pre-token protocol by implied value, best first. */
export function buildBoard(snapshot: Snapshot, model: ModelConstants = MODEL): BoardRow[] {
  const multiples = categoryMultiples(snapshot);
  const watchlist = new Set(snapshot.watchlist);
  const scored = snapshot.protocols
    .filter(isRankable)
    .map((p) => ({ p, parts: impliedValue(p, snapshot.as_of, multiples, model) }));
  scored.sort((a, b) => b.parts.implied - a.parts.implied || b.p.tvl_usd - a.p.tvl_usd || a.p.slug.localeCompare(b.p.slug));
  return scored.map(({ p, parts }, i) => ({
    slug: p.slug,
    name: p.name,
    rank: i + 1,
    implied_value_usd: parts.implied,
    farm_steps: farmSteps(p, parts.age),
    category: p.category,
    chains: p.chains,
    tvl_usd: p.tvl_usd,
    change_7d: p.change_7d,
    listed_at: p.listed_at,
    age_days: parts.age,
    category_multiple: round4(parts.multiple),
    multiple_peers: parts.multiplePeers,
    multiple_basis: parts.multipleBasis,
    growth_factor: round4(parts.growthFactor),
    maturity_factor: round4(parts.maturityFactor),
    watchlist: watchlist.has(p.slug),
  }));
}

/** The protocols whose token already trades, set aside so the board never mixes them in. */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => p.mcap_usd !== null && p.mcap_usd > 0)
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0))
    .slice(0, 30)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      symbol: p.symbol,
      category: p.category,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd ?? 0,
      multiple: p.tvl_usd > 0 ? round4((p.mcap_usd ?? 0) / p.tvl_usd) : 0,
    }));
}

export function buildRadar(snapshot: Snapshot, model: ModelConstants = MODEL): { board: BoardRow[]; radar: RadarData } {
  const board = buildBoard(snapshot, model);
  const multiples = categoryMultiples(snapshot);
  const live = liveRows(snapshot);
  const radar: RadarData = {
    as_of: snapshot.as_of,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    model: { ...model, global_multiple: round4(multiples.global), winsor_low: round4(multiples.winsor.low), winsor_high: round4(multiples.winsor.high) },
    rows: board,
    live,
    stats: {
      protocols: snapshot.protocols.length,
      watchlist: snapshot.watchlist.length,
      board_rows: board.length,
      early_rows: board.filter((r) => !r.watchlist).length,
      live_rows: live.length,
      categories: new Set(board.map((r) => r.category ?? 'Uncategorized')).size,
    },
  };
  return { board, radar };
}

/** Parse and normalize the sealed snapshot; refuse anything that is not its shape. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot is not valid JSON');
  }
  const obj = raw as Record<string, unknown>;
  if (!Array.isArray(obj.protocols) || !Array.isArray(obj.watchlist)) {
    throw new SnapshotError('snapshot lacks protocols or watchlist');
  }
  const str = (v: unknown): string | null => (typeof v === 'string' && v !== '-' ? v : null);
  const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const protocols: SnapshotProtocol[] = obj.protocols.map((entry) => {
    const p = entry as Record<string, unknown>;
    return {
      slug: String(p.slug),
      name: String(p.name),
      category: str(p.category),
      chains: Array.isArray(p.chains) ? p.chains.map((c) => String(c)) : [],
      tvl_usd: num(p.tvl_usd) ?? 0,
      change_7d: num(p.change_7d),
      mcap_usd: num(p.mcap_usd),
      listed_at: str(p.listed_at),
      gecko_id: str(p.gecko_id),
      symbol: str(p.symbol),
    };
  });
  return {
    as_of: String(obj.as_of),
    source: String(obj.source ?? ''),
    floor_usd: num(obj.floor_usd) ?? 0,
    protocols,
    watchlist: obj.watchlist.map((s) => String(s)),
  };
}

/** The first reason the gate would refuse this board, or null when it passes. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  if (board.length < 100 || board.length > 4000) return `board holds ${board.length} rows, outside 100-4000`;
  const known = new Set(snapshot.protocols.map((p) => p.slug));
  const seen = new Set<string>();
  let previous = Number.POSITIVE_INFINITY;
  for (const row of board) {
    if (!known.has(row.slug)) return `row names a protocol the snapshot does not: ${row.slug}`;
    if (seen.has(row.slug)) return `slug appears twice: ${row.slug}`;
    seen.add(row.slug);
    if (row.rank !== seen.size) return `ranks are not exactly 1..N at ${row.slug}`;
    if (!(row.implied_value_usd > 0)) return `implied value is not positive at ${row.slug}`;
    if (row.implied_value_usd > previous) return `implied value rises as rank ascends at ${row.slug}`;
    previous = row.implied_value_usd;
    if (row.farm_steps.length < 3 || row.farm_steps.length > 12) return `farm_steps count outside 3-12 at ${row.slug}`;
    for (const step of row.farm_steps) {
      const len = step.trim().length;
      if (len < 20 || len > 600) return `a farm step is ${len} characters at ${row.slug}`;
    }
  }
  for (const slug of snapshot.watchlist) {
    if (!seen.has(slug)) return `watchlist protocol missing from the board: ${slug}`;
  }
  if (board.every((r) => r.implied_value_usd === board[0]!.implied_value_usd)) return 'every implied value is the same';
  return null;
}

/** The dashboard's data as a script the static page loads: window.RADAR. */
export function dataScript(radar: RadarData): string {
  return `window.RADAR = ${JSON.stringify(radar)};\n`;
}
