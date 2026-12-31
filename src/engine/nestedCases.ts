import { propagate, verify, type Engine } from './engine.ts';
import { chooseEdge } from './solver.ts';
import type { Deduction } from './rules/rule.ts';
import { JOIN, WALL, type State } from './state.ts';

// Bounded nested dilemmas. A cut-off is a LIVE leaf, with all its
// undetermined edges still unknown. Only an actual contradiction returns null.
export function nestedCases(engine: Engine, root: State, end: number, budget = 84, depth = 3, order?: number[]): Deduction[] {
  if (!(depth > 0 && budget > 0 && Date.now() < end)) return [];
  depth = Math.min(3, Math.floor(depth));
  budget = Math.min(84, Math.floor(budget));
  const g = engine.grid;
  const clues = new Uint8Array(g.cells);
  for (const c of engine.puzzle.clues) {
    if ('cell' in c) clues[c.cell]++;
    if ('symbols' in c) for (const s of c.symbols) clues[s.cell]++;
  }
  const growth = engine.rules.some(r => ['sectioned', 'submatch', 'rose', 'areaAffinity', 'etchedPrecision', 'crossbridge', 'meticulous'].includes(r.kind));
  function growthPivot(s: State) {
    let pick = -1, best = -Infinity;
    const deg = new Int32Array(g.cells);
    for (let i = 0; i < g.edges; i++) if (!s.edge[i]) {
      deg[s.compOf[g.edgeA[i]]]++;
      deg[s.compOf[g.edgeB[i]]]++;
    }
    for (let i = 0; i < g.edges; i++) if (!s.edge[i]) {
      const a = s.comp(g.edgeA[i]), b = s.comp(g.edgeB[i]);
      const score = 100 * (a.cells.length + b.cells.length) - deg[a.id] - deg[b.id];
      if (score > best) { best = score; pick = i; }
    }
    return pick;
  }
  const stopped = () => budget <= 0 || Date.now() >= end;
  let seed = -1;
  function split(s: State, left: number, proof: Deduction[], levels: { depth: number }): State['edge'] | null {
    if (s.isComplete()) return verify(engine, s.labels()) ? s.edge : null;
    if (!left || stopped()) return s.edge;
    const pivot = s === root && seed >= 0 ? seed : growth ? growthPivot(s) : chooseEdge(s, clues);
    if (pivot < 0) return s.edge;
    function side(value: 1 | 2, trail: Deduction[], branch: { depth: number }) {
      if (stopped()) return s.edge;
      budget--;
      const child = s.clone();
      if (!child.setEdge(pivot, value) || !propagate(engine, child, { small: true })) return null;
      return split(child, left - 1, trail, branch);
    }
    const yes: Deduction[] = [], no: Deduction[] = [];
    const join = { depth: 0 }, wall = { depth: 0 };
    const a = side(JOIN, yes, join), b = side(WALL, no, wall);
    levels.depth = 1 + Math.max(join.depth, wall.depth);
    if (!a || !b) {
      if (!a && !b) return null;
      const nestedDepth = 1 + (a ? wall : join).depth;
      proof.push({ edge: pivot, value: a ? JOIN : WALL, tier: 6, nestedDepth, technique: 'bifurcation' });
      proof.push(...(a ? yes : no));
      return a ?? b;
    }
    const common = s.edge.slice();
    for (let i = 0; i < common.length; i++) {
      if (!common[i] && a[i] && a[i] === b[i]) {
        common[i] = a[i];
        proof.push({ edge: i, value: a[i] as 1 | 2, pivot, tier: 6, nestedDepth: levels.depth, technique: 'both-ways' });
      }
    }
    return common;
  }
  const proof: Deduction[] = [];
  split(root, depth, proof, { depth: 0 });
  const first = growth ? growthPivot(root) : root.isComplete() ? -1 : chooseEdge(root, clues);
  for (const edge of order ?? []) {
    if (proof.length || stopped()) break;
    if (edge === first || root.edge[edge] !== 0) continue;
    seed = edge;
    split(root, depth, proof, { depth: 0 });
  }
  return proof;
}


