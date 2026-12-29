import type { DifficultyTelemetry, Step } from './engine.ts';
import type { State } from './state.ts';
import type { Labels, Puzzle } from './types.ts';
import { infer } from './difficultyModel.ts';

type Features = Record<string, number>;
interface Evidence {
  steps: Step[];
  solved: boolean;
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
  // Bifurcation has its own fixed increment outside the trees.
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

export function rate(r: Evidence, p: Puzzle, weights: Features): number {
  if (r.telemetry) return infer(vector(r, p, weights));
  // Legacy traces lack root snapshots, so estimate from skill presence alone.
  const keys = techniques(r.steps);
  const bif = keys.delete('bifurcation');
  let peak = 0;
  for (const k of keys) peak = Math.max(peak, weight(weights, k));
  return 1 + Math.min(4.4, 1.8 * peak) + (bif ? 4.5 : 0);
}
