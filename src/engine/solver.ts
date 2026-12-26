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
  const clues = dlc ? new Uint8Array(engine.grid.cells) : undefined;
  if (clues) for (const c of engine.puzzle.clues) {
    if ('cell' in c) clues[c.cell]++;
    if ('symbols' in c) for (const s of c.symbols) clues[s.cell]++;
  }

  const material = clues && engine.puzzle.etched?.length &&
    engine.puzzle.clues.some(c => ['sectioned', 'submatch', 'etchedBoxy', 'etchedNonBoxy', 'pristineBoxy', 'pristineNonBoxy'].includes(c.type)) &&
    clues.reduce((n, v) => n + Number(v > 0), 0) * 4 <= engine.grid.activeCount
    ? buildEtchedMask(engine.grid, engine.puzzle.etched) : undefined;

  // initialState already ran full propagation.
  if (clues && nodeLimit >= 200 && start.unknownCount >= 16) {
    const now = Date.now();
    const end = deadlineMs === undefined ? now + 250
      : Math.min(deadlineMs, now + Math.min(600, Math.floor((deadlineMs - now) / 4)));
    if (!probeRoot(engine, start, clues, end)) return res;
  }

  // Iterative DFS avoids deep call-stack growth on large grids (up to 20x20).
  const stack: State[] = [start];
  const deferred: number[] = [-1];
  while (stack.length > 0) {
    const state = stack.pop()!;
    // Only propagate a sibling if the first branch did not reach the limit.
    const pending = deferred.pop()!;
    if (pending >= 0 && (!state.setEdge(pending >> 1, pending & 1 ? WALL : JOIN) ||
        !propagate(engine, state, { small: true }))) continue;
    res.nodes++;
    if (res.nodes > nodeLimit || (deadlineMs !== undefined && Date.now() >= deadlineMs)) {
      res.aborted = true;
      break;
    }
    if (state.isComplete()) {
      const labels = state.labels();
      if (verify(engine, labels)) {
        res.solutions.push(labels);
        if (res.solutions.length >= limit) break;
      }
      continue;
    }
    const e = chooseEdge(state, clues, material);
    const g = engine.grid;
    const wallFirst = opts.prefer ? opts.prefer[g.edgeA[e]] !== opts.prefer[g.edgeB[e]]
      : dlc && preferWall(state.comp(g.edgeA[e]), state.comp(g.edgeB[e]));
    // The parent remains immutable while its clone is live (copy-on-write).
    stack.push(state, state.clone());
    deferred.push(2 * e + (wallFirst ? 0 : 1), 2 * e + (wallFirst ? 1 : 0));
  }
  return res;
}

function probeRoot(engine: Engine, root: State, clues: Uint8Array, end: number): boolean {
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
        if (Date.now() >= end) return true;
        const join = root.clone();
        if (!join.setEdge(e, JOIN) || !propagate(engine, join, { small: true })) {
          if (!root.setEdge(e, WALL)) return false;
        } else {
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

/** Pick the unknown edge on the most constrained open component. */
export function chooseEdge(state: State, clues?: Uint8Array, material?: Uint8Array): number {
  let bestScore = Infinity;
  let bestEdge = -1;
  for (const id of state.compIds) {
    const comp = state.compById[id]!;
    let count = 0, first = -1, marks = 0;
    for (const cell of comp.cells) {
      if (clues) marks += clues[cell];
      for (const edge of state.grid.adjEdge[cell]) {
        if (state.edge[edge]) continue;
        if (!count++) first = edge;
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
    if (score < bestScore) {
      bestScore = score;
      bestEdge = first;
    }
  }
  if (bestEdge < 0) throw new Error('no open edge on incomplete state');
  return bestEdge;
}

function preferWall(a: Comp, b: Comp): boolean {
  const size = a.cells.length + b.cells.length;
  return a.cells.length >= a.lo && b.cells.length >= b.lo &&
    (size >= Math.min(a.hi, b.hi) || size > 4);
}

export function countSolutions(puzzle: Puzzle | Engine, limit = 2): number {
  return solve(puzzle, { limit }).solutions.length;
}

export function isUnique(puzzle: Puzzle | Engine): boolean {
  const r = solve(puzzle, { limit: 2 });
  return !r.aborted && r.solutions.length === 1;
}
