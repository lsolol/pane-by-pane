import type { Labels } from './types.ts';
import { proofSearch } from './proofSearch.ts';
import { symbolCells } from './rules/solitude.ts';
import { touchesFrameSide } from './rules/dlc.ts';
import { vertexCells } from './grid.ts';
import { connected, cutoff, sectionRows } from './sectionCover.ts';
import { propagate, verify, type Engine } from './engine.ts';
import { regionKey } from './shape.ts';
import { JOIN, WALL, type State } from './state.ts';
import { buildEtchedMask, meticulousFreeKey, meticulousTranslationKey, translationKey } from './rules/dlc.ts';
import type { SolveResult } from './solver.ts';

// These hooks inspect the entire candidate independently of the base component.
const globalHooks = new Set([
  'submatch',
  'sectioned',
  'etchedPrecision',
  'replicas',
  'meticulous',
  'solitude',
  'rose',
  'etchedBoxy',
  'pristineNonBoxy',
]);

interface Row {
  cells: number[];
  key: string;
  symbol?: number;
  translation?: string;
}

// Every Submatch + Sectioned(2) region is a connected etched set and
// its image under one lattice isometry. Enumerate only their overlap.
function paired(state: State, etched: Uint8Array, tick: () => void, emit: (cells: number[]) => void) {
  const g = state.grid;
  const dark: number[] = [],
    light: number[] = [];
  for (let i = 0; i < g.cells; i++) if (g.active[i]) (etched[i] ? dark : light).push(i);
  const adj = Array.from({ length: g.cells }, (_, i) => Array.from(g.adj[i]));
  const image = new Int32Array(g.cells),
    available = new Uint8Array(g.cells);
  const seen = new Set<bigint>();
  const bits = Array.from({ length: g.cells }, (_, i) => 1n << BigInt(i));
  const mapped = new Int32Array(g.cells);
  const max = new Int32Array(g.cells);
  const min = new Int32Array(g.cells);
  let stamp = 0;
  for (const swap of [false, true])
    for (const sx of [-1, 1])
      for (const sy of [-1, 1]) {
        const x = (i: number) => sx * (swap ? Math.floor(i / g.w) : i % g.w);
        const y = (i: number) => sy * (swap ? i % g.w : Math.floor(i / g.w));
        const shifts = new Set<number>();
        for (const a of dark)
          for (const b of light) {
            const dx = (b % g.w) - x(a),
              dy = Math.floor(b / g.w) - y(a);
            const shift = dx + dy * (4 * g.cells);
            if (shifts.has(shift)) continue;
            shifts.add(shift);
            tick();
            for (const i of dark) {
              const u = x(i) + dx,
                v = y(i) + dy,
                j = v * g.w + u;
              available[i] = +(u >= 0 && u < g.w && v >= 0 && v < g.h && g.active[j] && !etched[j]);
              image[i] = j;
              if (available[i]) {
                max[i] = Math.min(state.comp(i).hi, state.comp(j).hi);
                min[i] = Math.max(state.comp(i).lo, state.comp(j).lo);
              }
            }
            connected(dark, adj, available, (set) => {
              tick();
              let lo = 0,
                hi = g.activeCount;
              stamp++;
              for (const i of set) {
                lo = Math.max(lo, min[i]);
                hi = Math.min(hi, max[i]);
                if (lo > hi || set.length * 2 > hi) return false;
                mapped[image[i]] = stamp;
              }
              if (set.length * 2 >= lo && set.some((i) => adj[i].some((j) => mapped[j] === stamp))) {
                let key = 0n;
                for (const i of set) key |= bits[i] | bits[image[i]];
                if (!seen.has(key)) {
                  if (seen.size >= 100000) throw cutoff;
                  seen.add(key);
                  emit(set.concat(set.map((i) => image[i])));
                }
              }
              return set.length * 2 < hi;
            });
          }
      }
}

/** No edges in the caller's state change. Only verified solutions survive
 * a cutoff, and an incomplete search always reports aborted. */
// Catalog mode returns before any cover search. Never publish a truncated
// inventory or a witness-only restriction to the logical solver.
export function outlineRows(engine: Engine, state: State, end: number) {
  const catalog: { rows?: Row[] } = {};
  runCover(engine, state, end, 0, 50000, catalog);
  return catalog.rows;
}

export function dlcCover(engine: Engine, state: State, end: number, limit: number, nodeLimit: number) {
  return runCover(engine, state, end, limit, nodeLimit);
}

// A complete section catalog is a separate exact-only entry point.
// Never let this change the inventory requested by the logical solver.
export function completeSections(
  engine: Engine,
  state: State,
  end: number,
  limit: number,
  nodeLimit: number
) {
  const k = engine.puzzle.clues.find((c) => c.type === 'sectioned')?.count;
  if (k !== 2 && k !== 3) return;
  if (nodeLimit <= 0 || Date.now() >= end) return { nodes: 0, solutions: [], aborted: true };
  return runCover(engine, state, end, limit, nodeLimit, undefined, true);
}
function runCover(
  engine: Engine,
  state: State,
  end: number,
  limit: number,
  nodeLimit: number,
  catalog?: { rows?: Row[] }, complete=false
): SolveResult | undefined {
  const g = state.grid;
  if (!g.activeCount || g.activeCount > 200 || g.cells > 400) return;
  const clues = engine.puzzle.clues;
  const has = (type: (typeof clues)[number]['type']) => clues.some((c) => c.type === type);
  // Vertex constraints have stronger propagation in the edge search.
  if (has('bricky') || has('loopy') || has('inequality')) return;
  const sections = clues.find((c) => c.type === 'sectioned')?.count;
  const towerSections = sections === 2 && has('rose') && has('watchtower');
  if (has('watchtower') && !towerSections) return;
  const pair = sections === 2 && has('submatch') && !g.extraEdges?.length;
  const comps = Array.from(state.comps.values());
  // Etched and pristine cells partition each region.
  const darkMax = clues.find(c => c.type === 'etchedRange')?.max;
  const lightMax = clues.find(c => c.type === 'pristineRange')?.max;
  const hi = Math.min(Math.max(...comps.map(c => c.hi)),
    (darkMax ?? Infinity) + (lightMax ?? Infinity));
  const quota = clues.find((c) => c.type === 'etchedPrecision')?.count ?? 0;
  const numbers = clues.filter((c) => c.type === 'areaNumber');
  const useQuota = quota > 0 && hi > 8 && (numbers.length > 0 || has('balance') || has('compass'));
  // A small-region pass can supply witnesses on otherwise unbounded boards.
  // Only exhaustive catalogs can establish uniqueness or no solution.
  const boundedSections = has('submatch') && has('range') && hi <= 9;
  const cap = boundedSections ? 9 : 8;
  const largeSections = sections === 3 && has('areaAffinity') && has('anchor');
  const bySection =
    !pair &&
    (complete || hi > cap &&
    ((sections === 2 && (has('balance') || has('anchor') || towerSections)) ||
      (sections === 3 && (has('gemini') || has('submatch') || has('balance') || largeSections))));
  if (!complete && !pair && !largeSections && !boundedSections) end = Math.min(end, Date.now() + 1500);
  if (!pair && !bySection && !useQuota && hi > cap && !has('match') && !has('sizeSeparation')) return;
  let partial = !pair && hi > cap;
  if (catalog && partial && !bySection && !useQuota) return;
  const etched = buildEtchedMask(g, engine.puzzle.etched ?? []);
  const match = has('match'),
    mismatch = has('mismatch'),
    mingle = has('mingle');
  const separate = has('sizeSeparation'),
    meticulous = has('meticulous');
  const pairs = clues.filter((c) => c.type === 'gemini' || c.type === 'delta');
  const symbols = new Map<number, number>();
  for (const c of clues) if (c.type === 'replicas') symbols.set(c.cell, c.symbol);
  const hooks = engine.rules.filter(
    (r) =>
      r.placementConflict &&
      !((pair || bySection) && r.kind === 'sectioned') &&
      !(pair && r.kind === 'submatch')
  );
  // Different number clues can share a region. Favor one clue per region
  // only as a witness search, never as a constraint in a complete search.
  const requireNumber =
    !catalog && !pair && numbers.length > 0 && numbers.reduce((sum, c) => sum + c.value, 0) === g.activeCount;
  const rows: Row[] = [],
    inside = new Int32Array(g.cells);
  let stamp = 0,
    work = 0;
  function tick() {
    // Charge batches of catalog work as well as individual DFS nodes.
    if ((work++ & 255) === 0) {
      if (result.nodes >= nodeLimit || Date.now() >= end) throw cutoff;
      result.nodes++;
    }
  }
  // Equal section sizes are necessary before testing congruence. Reuse
  // the membership stamp to avoid constructing shapes for rejected rows.
  const visitedPart = new Int32Array(g.cells), part = new Int32Array(g.cells);
  function equalParts(cells: number[]) {
    let size = 0;
    for (const seed of cells) {
      if (visitedPart[seed] === stamp) continue;
      part[0] = seed;
      visitedPart[seed] = stamp;
      let n = 1;
      for (let j = 0; j < n; j++) for (const v of g.adj[part[j]]) {
        if (inside[v] === stamp && etched[seed] === etched[v] && visitedPart[v] !== stamp) {
          part[n++] = v;
          visitedPart[v] = stamp;
        }
      }
      if (cells.length % n || (size && size !== n)) return false;
      size = n;
    }
    return true;
  }
  function emit(cells: number[]) {
    stamp++;
    for (const i of cells) inside[i] = stamp;
    const n = cells.length;
    if (boundedSections && !equalParts(cells)) return;
    if (match && g.activeCount % n) return;
    if (requireNumber && !numbers.some((c) => inside[c.cell] === stamp)) return;
    let key: string | undefined, symbol: number | undefined;
    for (const i of cells) {
      const c = state.comp(i);
      if (n < c.lo || n > c.hi) return;
      for (let k = 0; k < g.adj[i].length; k++) {
        if (state.edge[g.adjEdge[i][k]] === WALL && inside[g.adj[i][k]] === stamp) return;
      }
      if (symbols.has(i)) symbol = symbols.get(i);
      if (i !== cells[0] && c.cells[0] !== i) {
        if (inside[c.cells[0]] !== stamp) return;
        continue;
      }
      if (c.cells.some((j) => inside[j] !== stamp)) return;
      if (c.shapes && !c.shapes.has((key ??= regionKey(g.w, cells)))) return;
      if (c.notShapes.size && c.notShapes.has((key ??= regionKey(g.w, cells)))) return;
      for (const rule of hooks) {
        if (i !== cells[0] && globalHooks.has(rule.kind)) continue;
        if (rule.placementConflict!(state, c, cells, inside, stamp)) return;
      }
    }
    if (rows.length >= 50000) throw cutoff;
    const row: Row = { cells, symbol, key: '' };
    if (symbol !== undefined) {
      row.translation = meticulous
        ? meticulousTranslationKey(g.w, cells, etched)
        : translationKey(g.w, cells);
    }
    if (match || mismatch || mingle || pairs.length) {
      row.key = meticulous ? meticulousFreeKey(g.w, cells, etched) : (key ?? regionKey(g.w, cells));
    }
    rows.push(row);
  }
  const result: SolveResult = { solutions: [], aborted: false, nodes: 0 };
  try {
    if (pair) paired(state, etched, tick, emit);
    else if (bySection) {
      // With exactly two sections and every pristine cell marked
      // equal, both sides have the area of one etched rectangle.
      const equal = new Set(
        clues
          .filter((c) => c.type === 'balance' && c.lean === 'equal')
          .map((c) => ('cell' in c ? c.cell : -1))
      );
      const balancedBox =
        complete &&
        sections === 2 &&
        has('etchedBoxy') &&
        g.active.every((v, i) => !v || etched[i] || equal.has(i));
      let area = 0;
      if (balancedBox)
        for (let i = 0; i < g.cells; i++) {
          let width = g.w - (i % g.w);
          for (let j = i; j < g.cells && width; j += g.w) {
            let w = 0;
            while (w < width && etched[j + w] && g.active[j + w]) w++;
            width = w;
            area = Math.max(area, w * (1 + (j - i) / g.w));
          }
        }
      const maxPart = balancedBox
        ? area
        : complete
          ? g.activeCount
          : largeSections || (sections === 2 && has('anchor'))
            ? 18
            : towerSections
              ? 14
              : cap;
      // Every section lies in one connected same-material component.
      // Include all possible bridge connections when checking this cap.
      const seen = new Uint8Array(g.cells);
      partial = false;
      for (let i = 0; i < g.cells; i++) if (g.active[i] && !seen[i]) {
        const queue = [i];
        seen[i] = 1;
        for (const u of queue) for (const v of g.adj[u]) {
          if (!seen[v] && etched[v] === etched[u]) {
            seen[v] = 1;
            queue.push(v);
          }
        }
        if (!balancedBox && queue.length > maxPart) { partial = true; break; }
      }
      if (catalog && partial) return;
      sectionRows(
        engine,
        state,
        etched,
        sections!,
        has('submatch'),
        maxPart,
        tick,
        emit,
        balancedBox
      );
    } else {
      const available = new Uint8Array(g.cells);
      const adj: number[][] = Array.from({ length: g.cells }, () => []);
      const order = comps.map(c => c.id);
      const darkCount = new Uint16Array(g.cells);
      const maxBySeed = new Uint16Array(g.cells).fill(Math.min(hi, cap));
      let low = 1, high = g.cells;
      for (const c of clues) if (c.type === 'range') {
        low = Math.max(low, c.min ?? 1);
        high = Math.min(high, c.max ?? g.cells);
      }
      const fixedRange = low === high && has('range') ? low : undefined;
      const seeded = !pair && !bySection && !useQuota && fixedRange !== undefined &&
        fixedRange <= cap && has('solitude');
      const marked = new Uint8Array(g.cells), frameMask = new Uint8Array(g.cells);
      const anchorMask = new Uint8Array(g.cells), balloonMask = new Uint8Array(g.cells);
      if (seeded) {
        for (const i of symbolCells(clues)) {
          const id = state.compOf[i];
          if (marked[id]) return result;
          marked[id] = 1;
        }
        const sides = ['up', 'down', 'left', 'right'] as const;
        for (const c of clues) if (c.type === 'anchor' || c.type === 'balloon') {
          (c.type === 'anchor' ? anchorMask : balloonMask)[state.compOf[c.cell]] |= 1 << sides.indexOf(c.side);
        }
        for (const c of comps) for (const i of c.cells) for (let j = 0; j < sides.length; j++) {
          if (touchesFrameSide(g, i, sides[j])) frameMask[c.id] |= 1 << j;
        }
        // connected excludes earlier seeds, so all legal rows start at their only mark.
        order.sort((a, b) => marked[b] - marked[a]);
      }
      if (useQuota) {
        // Each distinct number needs a separate region. Generate numbered
        // shapes first. A later seed cannot include an earlier seed, so the
        // remaining area gives an upper bound for every unnumbered shape.
        const named = new Map(numbers.map(c => [state.compOf[c.cell], c.value]));
        const sizes = new Set(named.values());
        const regions = etched.reduce((n, v) => n + v, 0) / quota;
        const spare = regions - sizes.size;
        const unnumbered = spare > 0
          ? g.activeCount - [...sizes].reduce((a, b) => a + b, 0) - quota * (spare - 1)
          : 0;
        // If no two pristine cells can join, each needs a direct
        // connection to one of the quota's etched cells. Count bridge
        // exits as well as ordinary grid neighbours.
        let isolated = true, degree = 0;
        for (let i = 0; i < g.cells; i++) if (g.active[i]) {
          let light = 0;
          for (let j = 0; j < g.adj[i].length; j++) {
            if (!etched[g.adj[i][j]] && state.edge[g.adjEdge[i][j]] !== WALL) light++;
          }
          if (!etched[i] && light) isolated = false;
          if (etched[i]) degree = Math.max(degree, light);
        }
        const quotaBound = isolated ? quota * (degree + 1) : g.activeCount;
        order.sort((a,b) => Number(named.has(b)) - Number(named.has(a)));
        partial = false;
        for (const c of comps) {
          const bound = Math.min(c.hi, quotaBound, named.get(c.id) ?? unnumbered);
          const budget = named.has(c.id) ? 14 : 10;
          if (bound > budget) partial = true;
          maxBySeed[c.id] = Math.max(0, Math.min(bound, budget));
          for (const i of c.cells) darkCount[c.id] += etched[i];
        }
      }
      for (const c of comps) {
        available[c.id] = 1;
        for (const e of state.openEdges(c)) {
          const a = state.compOf[g.edgeA[e]],
            b = state.compOf[g.edgeB[e]];
          adj[c.id].push(a === c.id ? b : a);
        }
      }
      if (catalog && partial) return;
      connected(
        order,
        adj,
        available,
        (set) => {
          tick();
          const cells: number[] = [];
          const seed = set[0];
          let frame = 0;
          if (seeded && !marked[seed]) return false;
          let max = maxBySeed[set[0]], dark = 0;
          for (const id of set) {
            if (seeded) {
              if (id !== seed && marked[id]) return false;
              frame |= frameMask[id];
              if (frame & balloonMask[seed]) return false;
            }
            const c = state.compById[id]!;
            if (useQuota) {
              dark += darkCount[id];
              if (dark > quota) return false;
            }
            max = Math.min(max, c.hi);
            cells.push(...c.cells);
            if (cells.length > max) return false;
          }
          if (seeded) {
            if (cells.length === fixedRange && !(anchorMask[seed] & ~frame)) emit(cells);
            return cells.length < Math.min(max, fixedRange);
          }
          if (!useQuota || dark === quota) emit(cells);
          return cells.length < max && (!useQuota || cells.length + quota - dark <= max);
        }
      );
    }
    // Every quota row spends one slot. Charge each marked cell a share
    // of the unused capacity of its row, rounded down. Taking the minimum
    // over placements gives a lower bound independent of which row wins.
    // A row cannot spend more than the slack left for the entire board.
    if (useQuota && has('balance') && rows.length) {
      const marked = new Uint8Array(g.cells);
      for (const c of clues) if (c.type === 'balance') marked[c.cell] = 1;
      const slots = etched.reduce((n, v) => n + v, 0) / quota;
      const scale = 12;
      let largest = 0;
      for (const row of rows) largest = Math.max(largest, row.cells.length);
      const charge = new Int32Array(g.cells).fill(-1);
      for (const {cells} of rows) {
        const marks = cells.reduce((n,i) => n + marked[i], 0);
        if (!marks) continue;
        const share = Math.floor(scale * (largest - cells.length) / marks);
        for (const i of cells) if (marked[i] && (charge[i] < 0 || share < charge[i])) charge[i] = share;
      }
      const slack = scale * (slots * largest - g.activeCount) - charge.reduce((n,v) => n + Math.max(0,v),0);
      let n = 0;
      for (const row of rows) {
        const extra = scale * (largest - row.cells.length) -
          row.cells.reduce((sum,i) => sum + Math.max(0,charge[i]), 0);
        if (extra <= slack) rows[n++] = row;
      }
      rows.length = n;
    }
    // In a uniform Meticulous + Mismatch tiling, each distinct key
    // consumes a fixed amount of each material. If the cheapest k keys
    // exhaust a material, no more expensive key can appear.
    const required: string[] = [];
    const uniform = clues.find(c => c.type === 'range' && c.max && c.max === c.min);
    if (uniform?.type === 'range' && uniform.max && meticulous && mismatch && rows.length) {
      const k = g.activeCount / uniform.max;
      const weights = new Map<string, number>();
      for (const row of rows) weights.set(row.key, row.cells.reduce((n, i) => n + etched[i], 0));
      const sorted = [...weights.values()].sort((a, b) => a - b);
      const total = etched.reduce((n, v) => n + v, 0);
      if (Number.isInteger(k) && k > 0 && sorted.length >= k) {
        const low = sorted.slice(0,k).reduce((n, v) => n + v, 0);
        const high = sorted.slice(-k).reduce((n, v) => n + v, 0);
        const max = total - low + sorted[k-1], min = total - high + sorted[sorted.length-k];
        let n = 0;
        for (const row of rows) {
          const cost = weights.get(row.key)!;
          if (cost >= min && cost <= max) rows[n++] = row;
        }
        rows.length = n;
        const keys = new Set(rows.map(row => row.key));
        if (keys.size === k) required.push(...keys);
      }
    }
    // A translated outline needs at least one placement at every
    // occurrence of its letter. This remains a necessary condition
    // when a single placement contains several occurrences.
    if (symbols.size) {
      const required = new Map<number, number>();
      const support = new Map<number, Map<string, Set<number>>>();
      for (const sym of symbols.values()) {
        required.set(sym, (required.get(sym) ?? 0) + 1);
        support.set(sym, new Map());
      }
      for (const row of rows) if (row.symbol !== undefined) {
        const map = support.get(row.symbol)!;
        const covered = map.get(row.translation!) ?? new Set<number>();
        for (const i of row.cells) if (symbols.has(i)) covered.add(i);
        map.set(row.translation!, covered);
      }
      let n = 0;
      for (const row of rows) if (row.symbol === undefined ||
          support.get(row.symbol)!.get(row.translation!)!.size === required.get(row.symbol)) rows[n++] = row;
      rows.length = n;
    }
    if (complete && pairs.length) {
      // Each Gemini endpoint needs a disjoint twin. Rebuild support
      // after each pass so a removed row can no longer support others.
      for (let pass = 0; pass < 8; pass++) {
        const domain: Row[][] = Array.from({ length: g.cells }, () => []);
        for (const row of rows) for (const i of row.cells) domain[i].push(row);
        let keep = 0;
        outer: for (const row of rows) {
          tick();
          for (const p of pairs)
            if (p.type === 'gemini') {
              const { a, b } = p.edge;
              const other = row.cells.includes(a) ? b : row.cells.includes(b) ? a : -1;
              if (
                other >= 0 &&
                !domain[other].some((t) => {
                  tick();
                  return t.key === row.key && !t.cells.some((i) => row.cells.includes(i));
                })
              )
                continue outer;
            }
          rows[keep++] = row;
        }
        if (keep === rows.length) break;
        rows.length = keep;
      }
    }
    const indexed = !match && !mingle && !separate && !pairs.length && !symbols.size;
    if (indexed && !partial && !requireNumber && rows.length > 0) {
      // Every other cell must have a disjoint row in any completion.
      // Keep each pass's domains immutable while compacting the row array.
      const words = Math.ceil(g.cells / 32);
      for (let pass = 0; pass < 8; pass++) {
        const domains: number[][] = Array.from({ length: g.cells }, () => []);
        const masks = new Uint32Array(rows.length * words), last = new Int32Array(g.cells);
        for (let j = 0; j < rows.length; j++) {
          tick();
          const offset = j * words;
          for (const i of rows[j].cells) {
            domains[i].push(offset);
            masks[offset + (i >>> 5)] |= 1 << (i & 31);
          }
        }
        const order = [...g.active.keys()].filter(i => g.active[i] && domains[i].length <= 400)
          .sort((a, b) => domains[a].length - domains[b].length);
        function disjoint(x: number, y: number) {
          for (let w = 0; w < words; w++) if ((masks[x+w] & masks[y+w]) !== 0) return false;
          return true;
        }
        let kept = 0;
        outer: for (let j = 0; j < rows.length; j++) {
          tick();
          const x = j * words;
          for (const i of order) {
            tick();
            if ((masks[x + (i >>> 5)] & (1 << (i & 31))) !== 0) continue;
            const list = domains[i];
            if (list.length && disjoint(x, list[last[i]])) continue;
            let k = 0;
            while (k < list.length && !disjoint(x, list[k])) {
              if ((k & 15) === 0) tick();
              k++;
            }
            if (k === list.length) continue outer;
            last[i] = k;
          }
          rows[kept++] = rows[j];
        }
        if (kept === rows.length) break;
        rows.length = kept;
        if (!kept) break;
      }
    }
    if (catalog) {
      if (!partial && !requireNumber && Date.now() < end) catalog.rows = rows;
      return;
    }
    const byCell: number[][] = Array.from({ length: g.cells }, () => []);
    rows.forEach((row, i) => {
      for (const c of row.cells) byCell[c].push(i);
    });
    const labels = new Int32Array(g.cells).fill(-1),
      path: Row[] = [];
    const active = comps.flatMap((c) => c.cells);
    function compatible(row: Row) {
      for (const c of row.cells) if (labels[c] >= 0) return false;
      if (match && path.length && path[0].key !== row.key) return false;
      if (mismatch && path.some((p) => p.key === row.key)) return false;
      if (
        row.symbol !== undefined &&
        path.some(
          (p) => p.symbol !== undefined && (p.symbol === row.symbol) !== (p.translation === row.translation)
        )
      )
        return false;
      for (const {
        edge: { a, b },
        type,
      } of pairs) {
        const other =
          labels[a] >= 0 && row.cells.includes(b)
            ? path[labels[a]]
            : labels[b] >= 0 && row.cells.includes(a)
              ? path[labels[b]]
              : undefined;
        if (other && (type === 'gemini') !== (other.key === row.key)) return false;
      }
      if (separate || mingle)
        for (const c of row.cells)
          for (const j of g.adj[c]) {
            const other = path[labels[j]];
            if (
              other &&
              ((separate && other.cells.length === row.cells.length) || (mingle && other.key === row.key))
            )
              return false;
          }
      return true;
    }
    active.sort((a, b) => byCell[a].length - byCell[b].length);
    // Every connected remainder is a union of complete regions. Equal
    // material pairs must balance. A quota needs whole multiples of q.
    const visited = new Int32Array(g.cells),
      queue = new Int32Array(g.cells);
    let round = 0;
    function balanced() {
      round++;
      for (const seed of active) {
        if (labels[seed] >= 0 || visited[seed] === round) continue;
        let end = 1,
          delta = 0;
        queue[0] = seed;
        visited[seed] = round;
        for (let i = 0; i < end; i++) {
          const c = queue[i];
          delta += etched[c] ? 1 : pair ? -1 : 0;
          for (let j = 0; j < g.adj[c].length; j++) {
            const v = g.adj[c][j];
            if (labels[v] >= 0 || visited[v] === round || state.edge[g.adjEdge[c][j]] === WALL) continue;
            visited[v] = round;
            queue[end++] = v;
          }
        }
        if (pair ? delta !== 0 : delta === 0 || delta % quota !== 0) return false;
      }
      return true;
    }
    // For pure exact cover, keep live column sizes and undo only the
    // removals made in this branch. Mismatch keys are secondary columns
    // (at most one, never required). Other constraints use compatible().
    const sameKey = new Map<string, number[]>();
    if (indexed && mismatch) rows.forEach((row, i) => {
      const bucket = sameKey.get(row.key) ?? [];
      bucket.push(i);
      sameKey.set(row.key, bucket);
    });
    // When a marked endpoint is covered, remove all placements on the
    // far side whose area cannot realize the printed difference.
    const differences = new Map<number, [number, number][]>();
    if (indexed) for (const clue of clues) if (clue.type === 'difference') {
      const {a, b} = clue.edge;
      for (const [from, to] of [[a,b],[b,a]]) {
        const links = differences.get(from) ?? [];
        links.push([to,clue.value]);
        differences.set(from, links);
      }
    }
    const columns = new Map<string, number>();
    if (indexed) for (const key of required) {
      columns.set(key, byCell.length);
      byCell.push(sameKey.get(key) ?? []);
    }
    const incidence = rows.map(row => columns.has(row.key) ? [...row.cells, columns.get(row.key)!] : row.cells);
    const counts = Int32Array.from(byCell, a => a.length);
    const hidden = new Uint8Array(rows.length);
    const trail: number[] = [];
    function hide(list: number[], area?: number, delta?: number) {
      for (const i of list) {
        if (hidden[i] || (area !== undefined && Math.abs(rows[i].cells.length - area) === delta)) continue;
        hidden[i] = 1;
        trail.push(i);
        for (const c of incidence[i]) counts[c]--;
      }
    }
    function restore(mark: number) {
      while (trail.length > mark) {
        const i = trail.pop()!;
        hidden[i] = 0;
        for (const c of incidence[i]) counts[c]++;
      }
    }
    const towers = clues.filter(c => c.type === 'watchtower').map(c => ({
      count: c.count,
      cells: vertexCells(g, c.x, c.y).filter(i => i >= 0),
    }));
    // Rows already on the path are complete regions. A tower still
    // touching uncovered cells needs at least one more region, and at
    // most one per uncovered cell.
    function towersFit() {
      for (const {cells, count} of towers) {
        let missing = 0, used = 0;
        for (let j = 0; j < cells.length; j++) {
          const id = labels[cells[j]];
          if (id < 0) missing++;
          else {
            let first = true;
            for (let k = 0; k < j; k++) if (labels[cells[k]] === id) first = false;
            if (first) used++;
          }
        }
        if (used + Number(missing > 0) > count || used + missing < count) return false;
      }
      return true;
    }
    function search(left: number): boolean {
      if (result.nodes >= nodeLimit || Date.now() >= end) throw cutoff;
      result.nodes++;
      if (towers.length && !towersFit()) return false;
      if (!left) {
        if (verify(engine, labels)) {
          // Preserve State.labels() numbering, independent of pivot order.
          const ids = new Int32Array(path.length).fill(-1);
          let next = 0;
          result.solutions.push(
            labels.map((id) => {
              if (id < 0) return -1;
              if (ids[id] < 0) ids[id] = next++;
              return ids[id];
            })
          );
        }
        return result.solutions.length >= limit;
      }
      if ((pair || quota > 0) && !balanced()) return false;
      if (indexed) {
        let pivot = -1;
        for (const c of active) {
          if (labels[c] >= 0) continue;
          if (!counts[c]) return false;
          if (pivot < 0 || counts[c] < counts[pivot]) pivot = c;
        }
        for (const [key, col] of columns) {
          if (path.some(r => r.key === key)) continue;
          if (!counts[col]) return false;
          if (counts[col] < counts[pivot]) pivot = col;
        }
        for (const i of byCell[pivot]) {
          if (hidden[i]) continue;
          const row = rows[i], mark = trail.length;
          for (const c of row.cells) {
            labels[c] = path.length;
            hide(byCell[c]);
            if (differences.size) for (const [to, delta] of differences.get(c) ?? []) {
              hide(byCell[to], row.cells.length, delta);
            }
          }
          if (mismatch) hide(sameKey.get(row.key)!);
          path.push(row);
          if (search(left - row.cells.length)) return true;
          path.pop();
          restore(mark);
          for (const c of row.cells) labels[c] = -1;
        }
        return false;
      }
      let best: number[] | undefined;
      for (const c of active)
        if (labels[c] < 0) {
          const list: number[] = [];
          for (const i of byCell[c]) {
            tick();
            if (compatible(rows[i])) list.push(i);
            if (best && list.length >= best.length) break;
          }
          if (!list.length) return false;
          if (!best || list.length < best.length) best = list;
          if (best.length === 1) break;
        }
      for (const i of best!) {
        const row = rows[i];
        for (const c of row.cells) labels[c] = path.length;
        path.push(row);
        if (search(left - row.cells.length)) return true;
        path.pop();
        for (const c of row.cells) labels[c] = -1;
      }
      return false;
    }
    search(active.length);
    if (result.solutions.length < limit && (partial || requireNumber || Date.now() >= end)) result.aborted = true;
    return result;
  } catch (e) {
    if (e !== cutoff) throw e;
    result.aborted = true;
    return result;
  }
}

// Area clues may share their region. Cover a still-uncovered clue
// with a complete connected row and only then charge one quota slot.
// This entry point is deliberately separate from the logical catalog.
export function namedQuotaProof(e: Engine, s: State, end: number, budget: number,
  pref: Labels | undefined, accept: (l: Labels) => boolean) {
  const cs = e.puzzle.clues, g = e.grid;
  const q = cs.find(c => c.type === 'etchedPrecision')?.count ?? 0;
  const nums = cs.filter(c => c.type === 'areaNumber');
  if (!q || q < 1 || !nums.length || nums.some(c => c.value > 14) || g.cells > 200) return;
  const dark = buildEtchedMask(g, e.puzzle.etched);
  const slots = g.active.reduce((sum, v, i) => sum + v * dark[i], 0) / q;
  if (!Number.isInteger(slots) || slots < 2) return;
  const adj = g.adj.map((row, i) => row.filter((_, j) => s.edge[g.adjEdge[i][j]] !== WALL));
  const compass = e.rules.find(r => r.kind === 'compass');
  const labels = new Int32Array(g.cells).fill(-1), inside = new Int32Array(g.cells);
  let nodes = 0, work = 0;
  function tick() {
    if (Date.now() >= end || nodes >= budget) throw cutoff;
    nodes++;
  }
  function cover(k: number) {
    tick();
    if (k >= slots - 1) {
      const l = labels.map((x, i) => g.active[i] && x < 0 ? k : x);
      for (let j = 0; j < g.edges; j++) if (s.edge[j] &&
          (s.edge[j] === JOIN) !== (l[g.edgeA[j]] === l[g.edgeB[j]])) return;
      if (verify(e, l) && accept(l)) throw cutoff;
      return;
    }
    const clue = nums.find(c => labels[c.cell] < 0);
    if (!clue) {
      const child = s.clone();
      for (let j = 0; j < g.edges; j++) {
        const a = labels[g.edgeA[j]], b = labels[g.edgeB[j]];
        if ((a >= 0 || b >= 0) && !child.setEdge(j, a === b ? JOIN : WALL)) return;
      }
      if (!propagate(e, child)) return;
      const r = proofSearch(e, child, 'growth', end, budget - nodes, pref, accept);
      nodes += r.nodes;
      if (!r.exhausted) throw cutoff;
      return;
    }
    const available = g.active.map((v, i) => labels[i] < 0 ? v : 0);
    connected([clue.cell], adj, available, cells => {
      if (!(work++ & 63)) tick();
      let count = 0;
      for (const a of cells) {
        const comp = s.comp(a);
        if (comp.hi < clue.value || comp.lo > clue.value) return false;
        count += dark[a];
      }
      if (count > q || cells.length + q - count > clue.value) return false;
      if (cells.length < clue.value) return true;
      for (const a of cells) inside[a] = 1;
      const ok = !compass?.placementConflict?.(s, s.comp(clue.cell), cells, inside, 1) &&
        cells.every(a => g.adj[a].every((b, i) => !s.edge[g.adjEdge[a][i]] ||
          (s.edge[g.adjEdge[a][i]] === JOIN) === !!inside[b]));
      for (const a of cells) inside[a] = 0;
      if (ok) {
        for (const a of cells) labels[a] = k;
        cover(k + 1);
        for (const a of cells) labels[a] = -1;
      }
      return false;
    });
  }
  try {
    cover(0);
    return { nodes, exhausted: Date.now() < end };
  } catch (err) {
    if (err !== cutoff) throw err;
    return { nodes, exhausted: false };
  }
}
