import { createEngine, initialState, propagate, verify, type Engine } from './engine.ts';
import { JOIN, WALL, type Comp, type State } from './state.ts';
import type { Labels, Puzzle } from './types.ts';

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

  // Iterative DFS avoids deep call-stack growth on large grids (up to 20x20).
  const stack: State[] = [start];
  const deferred: number[] = [-1];
  while (stack.length > 0) {
    const state = stack.pop()!;
    // Only propagate a sibling if the first branch did not reach the limit.
    const pending = deferred.pop()!;
    if (pending >= 0 && (!state.setEdge(pending >> 1, pending & 1 ? WALL : JOIN) ||
        !propagate(engine, state))) continue;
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
    const e = chooseEdge(state);
    const g = engine.grid;
    const wallFirst = opts.prefer && opts.prefer[g.edgeA[e]] !== opts.prefer[g.edgeB[e]];
    // The parent remains immutable while its clone is live (copy-on-write).
    stack.push(state, state.clone());
    deferred.push(2 * e + (wallFirst ? 0 : 1), 2 * e + (wallFirst ? 1 : 0));
  }
  return res;
}

/** Pick the unknown edge on the most constrained open component. */
export function chooseEdge(state: State): number {
  let best: Comp | null = null;
  let bestScore = Infinity;
  let bestEdge = -1;
  for (const comp of state.comps.values()) {
    let count = 0, first = -1;
    for (const cell of comp.cells) for (const edge of state.grid.adjEdge[cell]) {
      if (state.edge[edge]) continue;
      if (!count++) first = edge;
    }
    if (!count) continue;
    // fewer exits first; then components with tight facts; then bigger ones
    const tight = (comp.shapes ? 0 : 1) + (comp.lo === comp.hi ? 0 : 1);
    const score = count * 4 + tight - Math.min(comp.cells.length, 3) * 0.1;
    if (score < bestScore) {
      bestScore = score;
      best = comp;
      bestEdge = first;
    }
  }
  if (!best) throw new Error('no open edge on incomplete state');
  return bestEdge;
}

export function countSolutions(puzzle: Puzzle | Engine, limit = 2): number {
  return solve(puzzle, { limit }).solutions.length;
}

export function isUnique(puzzle: Puzzle | Engine): boolean {
  const r = solve(puzzle, { limit: 2 });
  return !r.aborted && r.solutions.length === 1;
}
