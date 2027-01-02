import { INNER_CLASS } from './skillWeights.ts';
import type { DifficultyTelemetry, InnerComplexity, Step } from './engine.ts';
import type { State } from './state.ts';
import type { Labels, Puzzle } from './types.ts';

type Features = Record<string, number>;
interface Evidence {
  steps: Step[];
  solved: boolean;
  broken?: boolean;
  labels?: Labels;
  telemetry?: DifficultyTelemetry;
}

// Unknown edges connect unresolved components. Area and component count
// can peak in different patches and can only shrink as edges settle.
export function patch(s: State): [number, number] {
  const g = s.grid,
    ids = new Uint8Array(g.cells);
  let area = 0,
    count = 0;
  for (let e = 0; e < g.edges; e++)
    if (!s.edge[e]) {
      const start = s.compOf[g.edgeA[e]];
      if (ids[start]) continue;
      const q = [start];
      ids[start] = 1;
      let n = 0;
      for (const id of q) {
        const c = s.compById[id]!;
        n += c.cells.length;
        for (const j of s.openEdges(c)) {
          const a = s.compOf[g.edgeA[j]],
            b = s.compOf[g.edgeB[j]],
            v = a === id ? b : a;
          if (!ids[v]) {
            ids[v] = 1;
            q.push(v);
          }
        }
      }
      area = Math.max(area, n);
      count = Math.max(count, q.length);
    }
  return [area, count];
}
export function structure(p: Puzzle): Features {
  const { width: w, height: h, clues: c, holes = [], etched = [], walls = [] } = p;
  const n = Math.max(1, w * h - holes.length),
    a = Math.sqrt(n),
    f: Features = {},
    blocked = new Set(holes),
    material = new Set(etched);
  const edge = (i: number, j: number) => Math.min(i, j) * w * h + Math.max(i, j),
    borders = new Set(walls.map(({ a, b }) => edge(a, b)));
  let e = 0,
    leaf = 0,
    open = 0,
    mix = 0;
  for (let i = 0; i < w * h; i++)
    if (!blocked.has(i)) {
      let d = 0;
      for (const j of [i % w ? i - 1 : -1, i % w < w - 1 ? i + 1 : -1, i - w, i + w]) {
        if (j < 0 || j >= w * h || blocked.has(j) || borders.has(edge(i, j))) continue;
        d++;
        if (material.has(i) !== material.has(j)) mix++;
      }
      e += d;
      if (d <= 1) leaf++;
      if (d === 4) open++;
    }
  let marks = 0,
    area = 0,
    largest = 0,
    nums = 0,
    globals = 0;
  const kinds = new Set<string>();
  for (const x of c) {
    kinds.add(x.type);
    if ('symbols' in x) marks += x.symbols.length;
    else if ('cell' in x || 'edge' in x || 'x' in x) marks++;
    else globals++;
    if ('shape' in x) {
      const size = x.shape.split(';').length;
      area += size;
      largest = Math.max(largest, size);
    }
    if ('value' in x) nums = Math.max(nums, x.value);
    if (x.type === 'range') {
      f.min = x.min || 0;
      f.fixed = +(x.min === x.max);
    }
  }
  const log = Math.log1p;
  Object.assign(f, {
    span: a,
    logN: log(n),
    compact: Math.max(0, 5 - a),
    large: Math.max(0, a - 8),
    aspect: Math.abs(w - h) / Math.max(w, h),
    holes: holes.length / (w * h),
    wall: walls.length / n,
    printed: log(walls.length),
    degrees: e / n,
    leaf: leaf / n,
    open: open / n,
    material: etched.length / n,
    mix: mix / n,
    etched: log(etched.length),
    kinds: kinds.size,
    globals,
    markers: log(marks),
    density: marks / n,
    print: log(c.length),
    area: area / n,
    largest: log(largest),
    number: log(nums),
  });
  for (const k of kinds) {
    f['rule.' + k] = 1;
    f['span.' + k] = (a - 6) / 3;
  }
  return f;
}

function markedCells(p: Puzzle) {
  const w = p.width,
    marked = new Set<number>();
  for (const c of p.clues) {
    if ('cell' in c) marked.add(c.cell);
    if ('symbols' in c) for (const s of c.symbols) marked.add(s.cell);
    if ('edge' in c) {
      marked.add(c.edge.a);
      marked.add(c.edge.b);
    }
    if ('x' in c)
      for (let x = c.x - 1; x <= c.x; x++)
        for (let y = c.y - 1; y <= c.y; y++)
          if (x >= 0 && x < w && y >= 0 && y < p.height) marked.add(y * w + x);
  }
  for (const hole of p.holes ?? []) marked.delete(hole);
  return marked;
}

function partition(w: number, L: Labels, marked: Set<number>): Features {
  const regions = new Map<
    number,
    { n: number; m: number; x: number; X: number; y: number; Y: number; t: number }
  >();
  let n = 0;
  for (let i = 0; i < L.length; i++)
    if (L[i] >= 0) {
      const k = L[i],
        x = i % w,
        y = (i / w) | 0;
      let a = regions.get(k);
      if (!a) regions.set(k, (a = { n: 0, m: 0, x, X: x, y, Y: y, t: 0 }));
      n++;
      a.n++;
      a.m += +marked.has(i);
      a.x = Math.min(x, a.x);
      a.y = Math.min(y, a.y);
      a.X = Math.max(x, a.X);
      a.Y = Math.max(y, a.Y);
      for (const dx of [-1, 1])
        for (const dy of [-w, w]) {
          const h = x + dx >= 0 && x + dx < w && L[i + dx] === k,
            v = L[i + dy] === k;
          if ((!h && !v) || (h && v && L[i + dx + dy] !== k)) a.t++;
        }
    }
  let area = 0,
    turns = 0,
    ratio = 0,
    free = 0,
    nonbox = 0,
    meanT = 0;
  for (const a of regions.values()) {
    area = Math.max(area, a.n);
    turns = Math.max(turns, a.t);
    meanT += a.t;
    ratio = Math.max(ratio, a.m / a.n);
    free += +(a.m === 0);
    nonbox += +(a.n !== (a.X - a.x + 1) * (a.Y - a.y + 1));
  }
  const d = regions.size || 1;
  return {
    'r.area': area,
    'r.mean': n / d,
    'r.turns': turns,
    'r.ratio': ratio,
    'r.free': free / d,
    'r.nonbox': nonbox / d,
    'r.meanTurns': meanT / d,
  };
}
// Multi-source clue distances on the playable adjacency graph.
export function spatial(p: Puzzle, seeds = markedCells(p)): Features {
  const { width: w, height: h, holes = [], walls = [], clues } = p,
    N = w * h,
    n = Math.max(1, N - holes.length);
  const skip = new Set(holes),
    bar = new Set(walls.flatMap(({ a, b }) => [a * N + b, b * N + a]));
  const values: number[] = [],
    shapes = new Set<string>(),
    symbols = new Set<number>();
  for (const c of clues) {
    if ('symbols' in c) for (const s of c.symbols) symbols.add(s.symbol);
    if ('symbol' in c) symbols.add(c.symbol);
    for (const k of ['sides', 'value', 'count', 'min', 'max', 'up', 'down', 'left', 'right'] as const) {
      const v = (c as Partial<Record<typeof k, number>>)[k];
      if (v != null && v >= 0) values.push(v);
    }
    if ('shapes' in c) for (const shape of c.shapes) shapes.add(shape);
    if ('shape' in c) shapes.add(c.shape);
  }
  const d = new Int32Array(N).fill(-1),
    q = [...seeds];
  for (const i of q) d[i] = 0;
  let adj = 0;
  for (const i of q)
    for (const j of [i % w ? i - 1 : -1, i % w < w - 1 ? i + 1 : -1, i - w, i + w]) {
      if (j < 0 || j >= N || skip.has(j) || bar.has(i * N + j)) continue;
      if (!d[i] && !d[j]) adj++;
      if (d[j] === -1) {
        d[j] = d[i] + 1;
        q.push(j);
      }
    }
  const mean = (a: number[]) => a.reduce((s, x) => s + x, 0) / Math.max(1, a.length);
  return {
    'geo.far': q.length ? d[q[q.length - 1]] : 0,
    'geo.distance': mean(q.map((i) => d[i])),
    'geo.unmarked': Math.log1p(n - seeds.size),
    'geo.adjacent': adj / Math.max(1, seeds.size),
    'geo.marked': seeds.size / n,
    'geo.unreachable': 1 - q.length / n,
    'geo.symbols': Math.log1p(symbols.size),
    'geo.shapes': Math.log1p(shapes.size),
    'geo.value': Math.log1p(mean(values)),
    'geo.options': Math.log1p(new Set(values).size),
    'geo.perMark': Math.log1p(n / (1 + seeds.size)),
  };
}

function family(k: string) {
  if (k === 'lookahead') return 'look';
  if (/cases|paths|strip-support|edge-links|both-ways|cover-table/.test(k)) return 'cases';
  if (/parity|two-region|watchtower|tower|loopy/.test(k)) return 'topology';
  if (/cover|budget|quota|partition|twins|options/.test(k)) return 'global';
  if (/reach|place|owner|bridge|exit|merge|pocket|fence|shape/.test(k)) return 'component';
  return 'local';
}

function techniques(steps: Step[]) {
  const keys = new Set<string>();
  for (const s of steps) for (const k in s.techniques) if (s.techniques[k] > 0) keys.add(k);
  return keys;
}

function weight(weights: Features, k: string) {
  return Object.hasOwn(weights, k) ? weights[k] : 0.5;
}

export function vector(r: Evidence, p: Puzzle, weights: Features): Features {
  const marked = markedCells(p);
  const f = structure(p);
  Object.assign(f, spatial(p, marked));
  f.short = Math.min(p.width, p.height);
  f.long = Math.max(p.width, p.height);
  const keys = techniques(r.steps);
  // Preserve the historical diagnostic vector for offline comparisons.
  f.bif = keys.delete('bifurcation') ? 1 : 0;
  for (const k of keys) {
    f['skill.' + k] = 1;
    const v = weight(weights, k),
      name = 't.' + family(k);
    f[name] = Math.max(f[name] ?? 0, v);
    f['t.peak'] = Math.max(f['t.peak'] ?? 0, v);
  }
  const t = r.telemetry;
  f.direct = t?.direct?.[0] ?? 0;
  f.comps = t?.direct?.[1] ?? 0;
  f.look = t?.look?.[0] ?? 0;
  f.width = t?.width ?? 0;
  f.cases = t?.cases ?? 0;
  if (r.solved && r.labels) Object.assign(f, partition(p.width, r.labels, marked));
  return f;
}

const STAR_THRESHOLDS = [1.5, 2.5, 3.5, 4.5, 5.5, 6.5];

export function starsFor(score: number): number {
  let s = 1;
  for (const t of STAR_THRESHOLDS) if (score >= t) s++;
  return s;
}

function effectiveMaxClass(c: InnerComplexity): 0 | 1 | 2 {
  if (c.innerClass !== undefined) return c.innerClass;
  if (c.globalSkills?.length) return 2;
  if (c.substantive?.length) {
    return Math.max(...c.substantive.map((s) => INNER_CLASS[s] ?? 1)) as 0 | 1 | 2;
  }
  return c.cogRounds > 0 ? 1 : 0;
}

export function branchScore(k: string, c: InnerComplexity, v4 = false): number {
  const maxC = effectiveMaxClass(c);
  if (k === 'both-ways') {
    const minC = c.minClass ?? 0;
    if (minC >= 2) return v4 ? 6.20 : 6.55;
    if (minC >= 1 && maxC >= 2) return 5.95;
    if (minC >= 1) return 5.65;
    if (maxC >= 2) return 5.10;
    if (maxC >= 1) return 4.40;
    return 4.10;
  }
  // A single split tops out at 5 stars regardless of proof length.
  if (maxC >= 2) return 5.00;
  if (maxC >= 1) return 4.30;
  return 3.75;
}

export function linkScore(depth: number, passes = 1, v4 = false): number {
  if (v4 && passes >= 3) return Math.max(linkScore(depth, passes),
    Math.min(6.80, 6.35 + .20 * Math.min(2, Math.max(0, depth - 1)) + .10 * (passes - 3)));
  if (depth >= 4 && passes >= 2) return 6.60;
  if (depth <= 2 && passes < 2) return 4.95;
  return 5.65 + 0.40 * Math.min(1, Math.max(0, depth - 3) / 3);
}

function skillScore(k: string, t: DifficultyTelemetry | undefined, weights: Features, legacyTier: number) {
  const item = t?.byTechnique?.[k];
  const width = t?.byTechnique ? item?.width ?? 0 : t?.width ?? 0;
  const cases = t?.byTechnique ? item?.cases ?? 0 : t?.caseBranches ?? t?.cases ?? 0;
  const legacy = legacyTier >= 6 ? 5.80 : legacyTier === 5 ? 4.85 : 3.95;
  switch (k) {
    case 'lookahead': return t?.lookSubstantive ? 3.65 : 3.40;
    case 'both-ways':
    case 'bifurcation': {
      const depth = t?.byTechnique ? item?.depth : t?.maxNestedDepth;
      if ((depth ?? 0) >= 2) return 6.80;
      const c = k === 'both-ways' ? t?.bothCog : t?.bifCog;
      return c ? branchScore(k, c) : legacy;
    }
    case 'edge-links': return t?.linkDepth === undefined ? legacy : linkScore(t.linkDepth, t.linkPasses);
    case 'region-cases':
    case 'junction-cases':
    case 'match-cases':
      if (cases >= 64) return 6.55;
      if (cases >= 17) return 5.60 + 0.55 * (cases - 17) / 46;
      if (k === 'match-cases' ? cases <= 2 : cases <= 4) return k === 'match-cases' ? 4.20 : 3.90;
      return 4.70 + 0.50 * Math.max(0, cases - 5) / 11;
    case 'strip-support':
    case 'cover-table':
    case 'owner-cases':
    case 'boundary-table':
    case 'compass-paths':
    case 'rose-paths':
      if (width >= 64) return 6.60;
      if (width >= 25) return 5.55 + 0.55 * (width - 25) / 38;
      return 4.65 + 0.50 * width / 24;
    default: {
      const w = weight(weights, k);
      if (w < 0.35) return Math.min(1.45, 1 + 1.5 * w);
      if (w < 0.75) return 1.60 + 2 * (w - 0.35);
      return 2.55 + 0.80 * Math.min(1, (w - 0.75) / 0.60);
    }
  }
}

/** Score only skills demonstrated by accepted root marks. Repetition and
 * geometry cannot raise the peak, and breadth never crosses a star cutoff. */
export function rate(r: Evidence, _p: Puzzle, weights: Features): number {
  if (!r.solved && !r.broken && !r.telemetry?.timedOut) return 7;
  const tiers = new Map<string, number>();
  for (const s of r.steps) for (const k of ['bifurcation', 'both-ways', 'edge-links'])
    if (s.techniques[k] > 0) tiers.set(k, Math.max(tiers.get(k) ?? 0, s.tier));
  let peak = 1, high = 0;
  for (const k of techniques(r.steps)) {
    const score = skillScore(k, r.telemetry, weights, tiers.get(k) ?? 0);
    peak = Math.max(peak, score);
    if (score >= 3.5) high++;
  }
  const band = starsFor(peak);
  const bonus = Math.min(0.25, 0.08 * Math.max(0, high - 1));
  return Math.min(7, band + 0.45, peak + bonus);
}
