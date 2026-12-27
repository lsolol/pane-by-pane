import { RoseRule } from './rules/rose.ts';
import type { Deduction } from './rules/rule.ts';
import { completeRegions } from './rules/regionOptions.ts';
import { selectiveRoot } from './rootDeductions.ts';
import { dlcCover } from './dlcCover.ts';
import { anchorPaths } from './anchorPaths.ts';
import { buildEtchedMask } from './rules/dlc.ts';
import { createEngine, initialState, propagate, verify, type Engine } from './engine.ts';
import { JOIN, WALL, type Comp, type State } from './state.ts';
import { DLC_RULE_KINDS, type Labels, type Puzzle } from './types.ts';

const dlcKinds = new Set<string>([...DLC_RULE_KINDS, 'forcedBridges']);

/**
 * Solver A: complete search. Its only job is to answer "how many solutions?"
 * (we stop at `limit`, normally 2). It uses the same propagators as the
 * logical solver but branches freely on edges.
 */
export interface SolveOptions {
  /** stop after this many solutions (default 2 = uniqueness check) */
  limit?: number;
  /** give up after this many search nodes */
  nodeLimit?: number;
  /** optional wall-clock deadline (Date.now() ms) */
  deadlineMs?: number;
  /** Search this partition's branch first, still verifying every solution. */
  prefer?: Labels;
}

export interface SolveResult {
  solutions: Labels[];
  nodes: number;
  /** true if nodeLimit or deadlineMs was hit; the count is then a lower bound */
  aborted: boolean;
}

export function solve(puzzle: Puzzle | Engine, opts: SolveOptions = {}): SolveResult {
  const engine = 'rules' in puzzle ? puzzle : createEngine(puzzle);
  const limit = opts.limit ?? 2;
  const nodeLimit = opts.nodeLimit ?? 500_000;
  const deadlineMs = opts.deadlineMs;
  const res: SolveResult = { solutions: [], nodes: 0, aborted: false };
  const start = initialState(engine);
  if (!start) return res;
  const dlc = engine.rules.some(r => dlcKinds.has(r.kind));
  const rose = dlc ? engine.rules.find((r): r is RoseRule => r instanceof RoseRule && r.k > 1) : undefined;
  // Signed immediate refutations per edge across sibling subtrees.
  const failures = dlc && !opts.prefer ? new Int32Array(engine.grid.edges) : undefined;
  const clues = dlc ? new Uint8Array(engine.grid.cells) : undefined;
  if (clues) for (const c of engine.puzzle.clues) {
    if ('cell' in c) clues[c.cell]++;
    if ('symbols' in c) for (const s of c.symbols) clues[s.cell]++;
  }

  const material = clues && engine.puzzle.etched?.length &&
    engine.puzzle.clues.some(c => ['sectioned', 'submatch', 'etchedBoxy', 'etchedNonBoxy', 'pristineBoxy', 'pristineNonBoxy'].includes(c.type)) &&
    clues.reduce((n, v) => n + Number(v > 0), 0) * 4 <= engine.grid.activeCount
    ? buildEtchedMask(engine.grid, engine.puzzle.etched) : undefined;

  // Large, loosely bounded regions benefit more from a broad root
  // sweep than from constructing catalogs at every descendant.
  const broad = dlc && engine.puzzle.clues.some(c =>
    ['compass', 'crossbridge', 'sectioned', 'submatch', 'match'].includes(c.type)) &&
    engine.grid.activeCount >= 30;
  // Paired outlines already constrain both sides of their marker.
  const compass = broad && engine.rules.some(r => r.kind === 'compass') &&
    !engine.puzzle.clues.some(c => c.type === 'gemini' || c.type === 'delta');
  const sparseAnchors = dlc && !opts.prefer && engine.rules.some(r => r.kind === 'anchor') &&
    engine.rules.some(r => r.kind === 'solitude');
  const recorded = new Set<string>();
  // These are only witnesses. Never infer a border from a failed route
  // or from an incomplete list of regions. Search the unchanged root.
  function remember(labels: Labels) {
    const grid = engine.grid;
    const edges = grid.edgeA.map((a, e) => labels[a] === labels[grid.edgeB[e]] ? JOIN : WALL);
    const key = edges.join('');
    if (!recorded.has(key)) {
      recorded.add(key);
      res.solutions.push(labels);
    }
  }
  if (dlc && !opts.prefer && nodeLimit >= 50_000 && start.unknownCount >= 12) {
    const now = Date.now();
    const remaining = (deadlineMs ?? Infinity) - now;
    if (remaining >= 500) {
      // Try a rule-directed order before the general search. Defer the
      // sibling until needed, so an early solution pays for one path only.
      const sweep = sweepPolicy(engine, compass);
      if (sweep && clues) {
        const stop = now + Math.min(2400, remaining / 2);
        const splitFirst = sweep === 'columns' || sweep === 'split' || sweep === 'separateCopies';
        const first = splitFirst ? WALL : JOIN;
        const second = splitFirst ? JOIN : WALL;
        type Trial = { state: State; edge: number; value: typeof JOIN | typeof WALL };
        const pending: Trial[] = [{ state: start.clone(), edge: -1, value: first }];
        while (pending.length && Date.now() < stop && res.nodes < 20000) {
          const { state, edge, value } = pending.pop()!;
          if (edge >= 0 && (!state.setEdge(edge, value) || !propagate(engine, state, { small: true }))) continue;
          res.nodes++;
          if (state.isComplete()) {
            record(state);
            if (res.solutions.length >= limit) return res;
            continue;
          }
          const pivot = sweepEdge(state, sweep, clues);
          // Process the clone first. The original stays untouched until
          // the clone and all its copy-on-write descendants are finished.
          pending.push({ state, edge: pivot, value: second }, { state: state.clone(), edge: pivot, value: first });
        }
        if (!pending.length) return res;
      }
      const end = now + Math.min(3800, remaining * 0.78);
      const cover = res.solutions.length ? undefined : dlcCover(engine, start, end, limit, nodeLimit - res.nodes);
      if (cover) {
        cover.nodes += res.nodes;
        if (!cover.aborted) return cover;
        if (cover.nodes > nodeLimit) return cover;
        res.nodes = cover.nodes;
        for (const labels of cover.solutions) remember(labels);
      } else if (!res.solutions.length && nodeLimit >= 200_000 && engine.grid.activeCount >= 30 && engine.rules.some(r => r.kind === 'anchor')) {
        const path = anchorPaths(engine, start, Math.min(end, Date.now() + 900), nodeLimit - res.nodes);
        res.nodes += path.nodes;
        if (path.labels) remember(path.labels);
        if (res.solutions.length >= limit) return res;
      }
    }
  }
  // initialState already ran full propagation.
  if (clues && nodeLimit >= 200 && start.unknownCount > 0) {
    const now = Date.now();
    const end = deadlineMs === undefined ? now + 250
      : Math.min(deadlineMs, now + Math.min(600, Math.floor((deadlineMs - now) / 4)));
    if (!selectiveRoot(engine, start, end)) return res;
    if (broad && start.unknownCount >= 16 && !probeRoot(engine, start, clues, end,
      child => record(child) && res.solutions.length >= limit)) return res;
  }

  // Iterative DFS avoids deep call-stack growth on large grids (up to 20x20).

  type Branch = { state: State; depth: number } & (
    { kind: 'ready' } | { kind: 'edge'; edge: number; value: typeof JOIN | typeof WALL }
    | { kind: 'region'; cells: number[] });
  const stack: Branch[] = [{ kind: 'ready', state: start, depth: 0 }];
  const g = engine.grid;
  // Probes can rediscover a solution in a different pivot's subtree.
  function record(state: State): boolean {
    const labels = state.labels();
    if (!verify(engine, labels)) return false;
    if (dlc) {
      const key = state.edge.join('');
      if (recorded.has(key)) return true;
      recorded.add(key);
    }
    res.solutions.push(labels);
    return true;
  }
  search: while (stack.length) {
    const task = stack.pop()!;
    const { state } = task;
    const depth = task.depth + 1;
    if (dlc && Date.now() >= (deadlineMs ?? Infinity)) { res.aborted = true; break; }
    if (task.kind === 'edge' && (!state.setEdge(task.edge, task.value) ||
        !propagate(engine, state, { small: true }))) {
      if (failures) failures[task.edge] += task.value === WALL ? 1 : -1;
      continue;
    }
    if (task.kind === 'region') {
      const inside = new Set(task.cells);
      for (const c of task.cells) for (let j = 0; j < g.adj[c].length; j++) {
        if (!state.setEdge(g.adjEdge[c][j], inside.has(g.adj[c][j]) ? JOIN : WALL)) continue search;
      }
      if (!propagate(engine, state, { small: true })) continue;
    }
    // initialState already runs full Rose refinement at the root.
    if (rose && task.depth === 1 && state.unknownCount <= 160 && !state.isComplete()) {
      const marks: Deduction[] = [];
      const end = Math.min(deadlineMs ?? Infinity, Date.now() + 4);
      if (!rose.refine(state, marks, false, end, 80)) continue;
      for (const d of marks) if (!state.setEdge(d.edge, d.value)) continue search;
      if (marks.length && !propagate(engine, state, { small: true })) continue;
    }
    if (++res.nodes > nodeLimit || (deadlineMs !== undefined && Date.now() >= deadlineMs)) {
      res.aborted = true;
      break;
    }
    if (state.isComplete()) {
      record(state);
      if (res.solutions.length >= limit) break;
      continue;
    }
    let edge = chooseEdge(state, clues, material, sparseAnchors);
    const wallFirst = (e: number) => opts.prefer ? opts.prefer[g.edgeA[e]] !== opts.prefer[g.edgeB[e]]
      : dlc && (Number(preferWall(state.comp(g.edgeA[e]), state.comp(g.edgeB[e]),
          sparseAnchors || compass ? 2 : 4)) - failures![e] > 0);
    if (clues && (compass ? task.depth <= 2 : !broad && (!sparseAnchors || task.depth <= 1))) {
      const ranked = rankedEdges(state, clues, edge);
      edge = ranked[0];
      const end = Math.min(deadlineMs ?? Infinity, Date.now() + (task.depth ? 12 : 40));
      let best: { children: State[]; min: number; sum: number } | undefined;
      if (nodeLimit >= 200 && task.depth <= 2 && state.unknownCount >= 16) {
        probes: for (const e of ranked.slice(0, 4)) {
          const children: State[] = [];
          for (const v of wallFirst(e) ? [WALL, JOIN] as const : [JOIN, WALL] as const) {
            if (Date.now() >= end) break probes;
            const child = state.clone();
            if (!child.setEdge(e, v) || !propagate(engine, child, { small: true }) ||
                (child.isComplete() && !record(child))) {
              if (children.length) stack.push({ kind: 'ready', state: children[0], depth });
              else stack.push({ kind: 'edge', state, depth, edge: e, value: v === WALL ? JOIN : WALL });
              continue search;
            }
            if (res.solutions.length >= limit) break search;
            children.push(child);
          }
          const [a, b] = children;
          const n = state.unknownCount;
          for (let i = 0; i < g.edges; i++) {
            if (!state.edge[i] && a.edge[i] && a.edge[i] === b.edge[i] &&
                !state.setEdge(i, a.edge[i] as 1 | 2)) continue search;
          }
          if (n !== state.unknownCount) {
            if (propagate(engine, state, { small: true })) stack.push({ kind: 'ready', state, depth });
            continue search;
          }
          const min = n - Math.max(a.unknownCount, b.unknownCount);
          const sum = 2 * n - a.unknownCount - b.unknownCount;
          if (!best || min > best.min || (min === best.min && sum > best.sum)) best = { children, min, sum };
        }
      }
      if (best) {
        for (const child of best.children.reverse()) if (!child.isComplete()) stack.push({ kind: 'ready', state: child, depth });
        continue;
      }
      for (const id of new Set([state.compOf[g.edgeA[edge]], state.compOf[g.edgeB[edge]]])) {
        const catalog = completeRegions(state, engine.rules, id, end, 8, 160);
        if (!catalog || catalog.length < 2) continue;
        const options = [...new Map(catalog.map(c => [c.slice().sort((a,b) => a-b).join(','), c])).values()];
        if (options.length < 2) continue;
        const pref = opts.prefer;
        if (pref) {
          const label = pref[state.compById[id]!.cells[0]];
          const score = (cells: number[]) => cells.reduce((n,c) => n + (pref[c] === label ? 1 : -1), 0);
          options.sort((a,b) => score(b) - score(a));
        }
        // Copy-on-write requires the parent to run last, after all clones.
        for (let i = options.length - 1; i >= 0; i--) {
          stack.push({ kind: 'region', cells: options[i], state: i === options.length - 1 ? state : state.clone(), depth });
        }
        continue search;
      }
    }
    const first = wallFirst(edge) ? WALL : JOIN;
    stack.push({ kind: 'edge', state, depth, edge, value: first === WALL ? JOIN : WALL },
      { kind: 'edge', state: state.clone(), depth, edge, value: first });
  }
  return res;
}

type Sweep = 'corner' | 'exits' | 'bounds' | 'growth' | 'columns' | 'split' | 'separateCopies' | 'bridgeCopies';

function sweepPolicy(engine: Engine, compass: boolean): Sweep | undefined {
  const clues = engine.puzzle.clues;
  const has = (kind: string) => clues.some(c => c.type === kind);
  if (has('balance') && has('fenceShape') && has('rose')) return 'columns';
  if (has('areaAffinity') && has('watchtower')) return 'split';
  if (has('replicas') && has('sectioned')) return 'separateCopies';
  if (has('replicas') && has('crossbridge') && has('gemini')) return 'bridgeCopies';
  if (has('sectioned') && has('polyominoAffinity') && has('balloon')) return 'growth';
  if (has('submatch') && has('pristineRange') && has('etchedRange') && has('calipers')) return 'bounds';
  if (has('anchor') && has('rose') && has('crossbridge')) return 'bounds';
  if (compass && has('submatch')) return 'exits';
  const quota = clues.find(c => c.type === 'etchedPrecision');
  if (quota && quota.count <= 2 && (compass || has('anchor'))) {
    return has('areaNumber') ? 'growth' : 'corner';
  }
}

function sweepEdge(state: State, sweep: Sweep, clues: Uint8Array): number {
  const g = state.grid;
  if (sweep === 'split' || sweep === 'bridgeCopies') return chooseEdge(state, clues);
  if (sweep === 'corner') {
    const last = state.edge.lastIndexOf(0);
    let edge = last;
    while (edge > 0 && g.edgeA[edge - 1] === g.edgeA[last]) edge--;
    while (state.edge[edge]) edge++;
    return edge;
  }
  // Score one component once, then sum costs across each open edge.
  const costs = new Float64Array(g.cells);
  for (const c of state.comps.values()) {
    if (sweep === 'bounds') {
      costs[c.id] = -Number(c.cells.length < c.lo) - 1 / (1 + c.hi - c.cells.length);
      continue;
    }
    const marks = c.cells.reduce((n, i) => n + clues[i], 0);
    const degree = state.openEdges(c).length;
    costs[c.id] = sweep === 'growth' || sweep === 'separateCopies'
      ? degree * 0.3 - c.cells.length - marks : degree - 0.05 * marks;
  }
  let best = Infinity, edge = -1;
  for (let i = 0; i < g.edges; i++) if (!state.edge[i]) {
    const a = g.edgeA[i], column = (a % g.w) * g.h + Math.floor(a / g.w);
    const priority = sweep === 'separateCopies' ? -column : a;
    const value = sweep === 'columns' ? column :
      costs[state.compOf[a]] + costs[state.compOf[g.edgeB[i]]] + priority * 0.0001;
    if (value < best) { best = value; edge = i; }
  }
  return edge;
}

function probeRoot(engine: Engine, root: State, clues: Uint8Array, end: number, enough: (child: State) => boolean): boolean {
  const g = engine.grid;
  const priority = new Int32Array(g.cells);
  for (let pass = 0; pass < 2 && Date.now() < end; pass++) {
    const before = root.unknownCount;
    for (const c of root.comps.values()) {
      priority[c.id] = (c.cells.some(x => clues[x]) ? 4 : 0) +
        (c.lo === c.hi || c.shapes ? 2 : 0) + Number(c.cells.length < c.lo);
    }
    const score = (e: number) => priority[root.compOf[g.edgeA[e]]] + priority[root.compOf[g.edgeB[e]]];
    const edges: number[] = [];
    for (let e = 0; e < g.edges; e++) if (!root.edge[e]) edges.push(e);
    edges.sort((a, b) => score(b) - score(a));
    for (const e of edges) {
      if (root.edge[e]) continue;
      if (Date.now() >= end) return true;
      const wall = root.clone();
      if (!wall.setEdge(e, WALL) || !propagate(engine, wall, { small: true })) {
        if (!root.setEdge(e, JOIN)) return false;
      } else {
        if (wall.isComplete() && enough(wall)) return false;
        if (Date.now() >= end) return true;
        const join = root.clone();
        if (!join.setEdge(e, JOIN) || !propagate(engine, join, { small: true })) {
          if (!root.setEdge(e, WALL)) return false;
        } else {
          if (join.isComplete() && enough(join)) return false;
          const count = root.unknownCount;
          for (const i of edges) {
            const v = wall.edge[i];
            if (!root.edge[i] && (v === JOIN || v === WALL) && v === join.edge[i] && !root.setEdge(i, v)) return false;
          }
          if (root.unknownCount === count) continue;
        }
      }
      if (!propagate(engine, root)) return false;
      if (root.isComplete()) return true;
    }
    if (before === root.unknownCount) break;
  }
  return true;
}

export function rankedEdges(state: State, clues: Uint8Array, seed = -1): number[] {
  const g = state.grid, pressure = new Float64Array(g.cells);
  for (const c of state.comps.values()) {
    const marks = c.cells.reduce((n,x) => n + clues[x], 0);
    pressure[c.id] = 6 / (1 + state.openEdges(c).length) + 4 * Number(c.lo > c.cells.length)
      + 3 * c.cells.length / c.hi + 3 * Math.min(2, marks) + Number(c.lo === c.hi)
      + 5 / (1 + (c.plc?.length ?? c.shapes?.size ?? Infinity));
  }
  const score = (e: number) => pressure[state.compOf[g.edgeA[e]]] + pressure[state.compOf[g.edgeB[e]]] + Number(e === seed);
  const edges: number[] = [];
  for (let e = 0; e < g.edges; e++) if (!state.edge[e]) edges.push(e);
  return edges.sort((a,b) => score(b) - score(a));
}

/** Pick the unknown edge on the most constrained open component. */
export function chooseEdge(state: State, clues?: Uint8Array, material?: Uint8Array, reverse = false): number {
  let bestScore = Infinity;
  let bestEdge = -1;
  for (const id of state.compIds) {
    const comp = state.compById[id]!;
    let count = 0, first = -1, marks = 0;
    for (const cell of comp.cells) {
      if (clues) marks += clues[cell];
      for (const edge of state.grid.adjEdge[cell]) {
        if (state.edge[edge]) continue;
        if (!count++ || reverse) first = edge;
      }
    }
    if (!count) continue;
    // fewer exits first; then components with tight facts; then bigger ones
    const tight = (comp.shapes ? 0 : 1) + (comp.lo === comp.hi ? 0 : 1);
    let score = count * 4 + tight - Math.min(comp.cells.length, 3) * 0.1;
    if (clues) {
      if (material && comp.cells.length > 1) {
        const firstMaterial = material[comp.cells[0]];
        if (comp.cells.some(cell => material[cell] !== firstMaterial)) score -= 0.35;
      }
      // Resolve forced growth and clue-bearing components before free cells.
      score -= (comp.cells.length < comp.lo ? 5 : 0) + 5 * Math.min(marks, 2)
        + 3 * comp.cells.length / comp.hi;
    }
    if (score < bestScore || (reverse && score === bestScore)) {
      bestScore = score;
      bestEdge = first;
    }
  }
  if (bestEdge < 0) throw new Error('no open edge on incomplete state');
  return bestEdge;
}

function preferWall(a: Comp, b: Comp, threshold: number): boolean {
  const size = a.cells.length + b.cells.length;
  return a.cells.length >= a.lo && b.cells.length >= b.lo &&
    (size >= Math.min(a.hi, b.hi) || size > threshold);
}

export function countSolutions(puzzle: Puzzle | Engine, limit = 2): number {
  return solve(puzzle, { limit }).solutions.length;
}

export function isUnique(puzzle: Puzzle | Engine): boolean {
  const r = solve(puzzle, { limit: 2 });
  return !r.aborted && r.solutions.length === 1;
}
