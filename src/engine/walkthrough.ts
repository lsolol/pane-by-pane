import { createEngine, initialState, verify, type Engine } from './engine.ts';
import { cellXY, edgeBetween, neighbourInDirection, otherCell, type Grid } from './grid.ts';
import { describeMark, describeFailure, type Note } from './walkthroughNotes.ts';
import { fenceRotations, popcount4 } from './rules/foreign.ts';
import { matchIntro, matchEvidence, explainMatch, type MatchEvidence } from './matchNotes.ts';
import { allDeductions, SKILL_WEIGHT } from './logical.ts';
import { directRound } from './engine.ts';
import type { Deduction } from './rules/rule.ts';
import { solve } from './solver.ts';
import { chooseEdge } from './solver.ts';
import { JOIN, UNKNOWN, WALL, type EdgeValue, State } from './state.ts';
import type { Clue, Labels, Puzzle } from './types.ts';

export type WalkthroughLang = 'zh' | 'en' | 'ko';

export interface WalkthroughVertexRef {
  x: number;
  y: number;
}

export interface WalkthroughEdgeChange {
  edge: number;
  value: 1 | 2;
}

export type WalkthroughEdgeRole =
  | 'wall'
  | 'join'
  | 'context'
  | 'assume-wall'
  | 'assume-join'
  | 'conflict';

export interface WalkthroughFocusEdge {
  edge: number;
  role: WalkthroughEdgeRole;
}

export interface ContradictionSubStep {
  note?: Note;
  index: number;
  technique: string;
  tier: number;
  beforeEdges: Uint8Array;
  afterEdges: Uint8Array;
  deducedEdges: WalkthroughEdgeChange[];
  focusCells: number[];
  focusEdges: WalkthroughFocusEdge[];
  focusVertices: WalkthroughVertexRef[];
}

export interface ContradictionChain {
  assumption: WalkthroughEdgeChange;
  initialEdges: Uint8Array;
  afterAssumptionEdges: Uint8Array;
  steps: ContradictionSubStep[];
  conflictRule: string;
  conflictNote?: Note;
  clash?: Deduction[];
  clueCell?: number;
  linkedSides?: [number, number];
  conflictEdges: WalkthroughFocusEdge[];
  conflictCells: number[];
  conflictVertices: WalkthroughVertexRef[];
  finalEdges: Uint8Array;
  conclusion: WalkthroughEdgeChange;
}

export interface WalkthroughStep {
  index: number;
  tier: number;
  technique: string;
  lessonId: string;
  weight: number;
  beforeEdges: Uint8Array;
  afterEdges: Uint8Array;
  deducedEdges: WalkthroughEdgeChange[];
  focusCells: number[];
  focusEdges: WalkthroughFocusEdge[];
  focusVertices: WalkthroughVertexRef[];
  contradictionChain?: ContradictionChain;
  matchEvidence?: MatchEvidence;
  note?: Note;
  internalJoins?: number[];
  outline?: Deduction['outline'];
  shortExit?: { via: number; tip: number; min: number; max: number; large: number };
}

export interface ContradictionChainExplanation {
  assumptionText: string;
  subSteps: { title: string; detail: string }[];
  conflictText: string;
  conclusionText: string;
}

export interface WalkthroughExplanation {
  title: string;
  actionLabel: string;
  summary: string;
  lessonId: string;
  chainExplanation?: ContradictionChainExplanation;
}

export interface WalkthroughResult {
  solved: boolean;
  broken: boolean;
  usedSearchFallback: boolean;
  initialEdges: Uint8Array;
  steps: WalkthroughStep[];
  labels?: Labels;
}

export interface BuildWalkthroughOptions {
  /** Guard against pathological puzzles locking up the browser tab. */
  deadlineMs?: number;
  maxSteps?: number;
}

/**
 * Canonical mapping from every logical solver technique (plus search fallback)
 * to its matching interactive lesson id in `src/web/tipCatalog.ts`.
 */
export const TECHNIQUE_TO_LESSON: Record<string, string> = {
  'fixed-wall': 'border',
  'bridge-join': 'dlcCrossbridge',
  'marker-wall': 'border',
  'same-symbol': 'roseSeparate',
  'one-symbol': 'roseSeparate',
  'pocket-indivisible': 'areaRemainder',
  'pocket-exit': 'exit',
  'pocket-count': 'areaRemainder',
  'boxy-fill': 'diagonal',
  'boxy-unique-owner': 'boxyFactorOwner',
  palisade: 'border',
  compass: 'compassCount',
  'compass-reach': 'reachEnvelope',
  'fence-comp': 'fenceRotate',
  'fence-deadend': 'fenceDeadEnd',
  'shape-bank-geom': 'bankGeometry',
  'mismatch-count': 'mismatchInventory',
  'mismatch-partition': 'mismatchInventory',
  'mismatch-cover': 'mismatchInventory',
  'match-cover': 'matchFeature',
  'candidate-support': 'shapeFilter',
  'replicas-domain': 'dlcReplicasMatch',
  'match-feature': 'matchFeature',
  'match-twins': 'matchFeature',
  'region-options': 'shapeFilter',
  'owner-quota': 'solitudeEmpty',
  'owner-cases': 'solitudeEmpty',
  'both-ways': 'sealContradiction',
  'edge-links': 'sealContradiction',
  'strip-support': 'sealContradiction',
  'rose-paths': 'rosePlanarity',
  'compass-paths': 'reachEnvelope',
  'cover-table': 'shapeFilter',
  'tower-path': 'towerMid',
  'match-cases': 'matchDivisorParity',
  'region-cases': 'shapeFilter',
  'boundary-table': 'sealContradiction',
  'junction-cases': 'sealContradiction',
  'difference-path': 'diffParityBounds',
  'difference-reach': 'diffParityBounds',
  'mingle-merge': 'mingleExclude',
  bricky: 'vertex',
  'bricky-size-sep': 'brickySizeSep',
  'bricky-loopy': 'brickyThree',
  loopy: 'parity',
  'loopy-parity': 'parity',
  'loopy-corner': 'loopyCorner',
  'loopy-no-cross': 'diagonal',
  'loopy-fence': 'parityFence',
  watchtower: 'towerExtreme',
  'watchtower-local': 'towerMid',
  'two-region-diagonal': 'diagonal',
  'two-region-boundary': 'border',
  'difference-domain': 'diffParityBounds',
  'nonboxy-cavity': 'nonBoxyBend',
  'rose-bridge': 'rosePlanarity',
  'rose-narrow-exit': 'roseNarrowExit',
  'solitude-owner': 'solitudeEmpty',
  'compass-axis-balance': "compassCount",
  'compass-solitude': "solitudeEmpty",
  'material-budget': "solitudeEmpty",
  'calipers-owner': "solitudeEmpty",
  'calipers-span': "reachEnvelope",
  'mismatch-census': "sealContradiction",
  'compass-complement': 'compassCount',
  'watchtower-owner': 'towerMid',
  'area-budget': 'areaBudget',
  'size-full': 'areaFull',
  'merge-conflict': 'sizeSepNeighbor',
  'forced-exit': 'exit',
  'reach-exact': 'reachEnvelope',
  'reach-bridge': 'reachEnvelope',
  'anchor-distance': 'dlcAnchorPath',
  'balance-reach': 'dlcBalanceCount',
  'mat-boxy-fill': 'dlcEtchedBoxy',
  'mat-nonboxy-exit': 'dlcEtchedBoxy',
  'poly-affinity-place': 'dlcPolyAffinityFit',
  'replicas-place': 'dlcReplicasMatch',
  'replicas-shift': 'dlcReplicasMatch',
  'sectioned-full': 'dlcSectionedBounds',
  'sectioned-reach': 'dlcSectionedBounds',
  'replicas-fuse': "replicaFusion",
  'sectioned-singles': "sectionSingles",
  'sectioned-budget': "sectionBudget",
  'quota-island': "quotaIsland",
  'sectioned-cycle': "sectionBudget",
  'sectioned-sealed-full': 'dlcSectionedBounds',
  'submatch-diff': 'dlcSubmatchShape',
  'submatch-full': 'dlcSubmatchShape',
  'submatch-place': 'dlcSubmatchShape',
  'meticulous-duplicate': 'dlcMeticulousMatch',
  'replicas-diff': 'dlcReplicasMatch',
  'replicas-match': 'dlcReplicasMatch',
  'calipers-bounds': 'dlcCalipersSpan',
  'anchor-reach': 'dlcAnchorPath',
  'balloon-edge': 'dlcBalloonExclude',
  'balance-count': 'dlcBalanceCount',
  'sectioned-single': 'dlcSectionedBounds',
  'affinity-full': 'dlcAreaAffinityCap',
  'affinity-reach': 'dlcAreaAffinityCap',
  'poly-affinity-full': 'dlcPolyAffinityFit',
  'etched-quota-full': 'dlcEtchedQuota',
  'etched-quota-reach': 'dlcEtchedQuota',
  'crossbridge-split': 'dlcCrossbridge',
  'shape-place': 'shapeFilter',
  lookahead: 'sealContradiction',
  bifurcation: 'sealContradiction',
  'complete-search': 'sealContradiction',
};

export const SIMPLE_BATCH_TECHNIQUES = new Set([
  'fixed-wall',
  'bridge-join',
  'marker-wall',
  'same-symbol',
  'one-symbol',
  'palisade',
  'size-full',
  'boxy-fill',
  'mat-boxy-fill',
  'bricky',
  'loopy',
  'compass',
  'watchtower',
  'pocket-indivisible',
  'pocket-exit',
  'pocket-count',
  'forced-exit',
  'merge-conflict',
  'mingle-merge',
  'mismatch-count',
  'fence-comp',
  'fence-deadend',
  'shape-bank-geom',
  'bricky-size-sep',
  'bricky-loopy',
  'loopy-parity',
  'loopy-corner',
  'loopy-no-cross',
  'loopy-fence',
  'watchtower-local',
  'two-region-diagonal',
  'two-region-boundary',
  'difference-domain',
  'nonboxy-cavity',
]);

const VERTEX_TECHNIQUES = new Set([
  'bricky',
  'bricky-size-sep',
  'bricky-loopy',
  'loopy',
  'loopy-parity',
  'loopy-corner',
  'loopy-no-cross',
  'loopy-fence',
  'watchtower',
  'watchtower-local',
  'two-region-diagonal',
]);

export function lessonIdForTechnique(technique: string, puzzle: Puzzle): string {
  if (technique === 'rose-bridge' && puzzle.clues.some(c => c.type === 'solitude') &&
      !puzzle.clues.some(c => c.type === 'rose')) return 'solitudeEmpty';
  if (technique === 'palisade' && puzzle.clues.some(c => c.type === 'fenceShape') &&
      !puzzle.clues.some(c => c.type === 'palisade')) return 'fenceRotate';
  if (technique === 'same-symbol' || technique === 'merge-conflict') {
    const hasSizeSep = puzzle.clues.some((c) => c.type === 'sizeSeparation');
    const hasMingle = puzzle.clues.some((c) => c.type === 'mingle');
    const hasMatch = puzzle.clues.some((c) => c.type === 'match');
    const hasMismatch = puzzle.clues.some((c) => c.type === 'mismatch');
    const hasRose = puzzle.clues.some((c) => c.type === 'rose' || c.type === 'solitude');
    if (hasSizeSep && !hasRose) return 'sizeSepNeighbor';
    if (hasMingle && !hasRose) return 'mingleExclude';
    if ((hasMatch || hasMismatch) && !hasRose) return 'matchFeature';
  }
  if (technique === 'two-region-boundary') {
    const hasDifference = puzzle.clues.some((c) => c.type === 'difference');
    if (hasDifference) return 'geminiAreaParity';
  }
  return TECHNIQUE_TO_LESSON[technique] ?? 'border';
}

function vertexKey(x: number, y: number): string {
  return `${x},${y}`;
}

function edgeVertices(g: Grid, e: number): [WalkthroughVertexRef, WalkthroughVertexRef] {
  const [ax, ay] = cellXY(g, g.edgeA[e]);
  const [bx, by] = cellXY(g, g.edgeB[e]);
  if (ax === bx) {
    const vy = Math.max(ay, by);
    return [
      { x: ax, y: vy },
      { x: ax + 1, y: vy },
    ];
  }
  const vx = Math.max(ax, bx);
  return [
    { x: vx, y: ay },
    { x: vx, y: ay + 1 },
  ];
}

function edgesIncidentToVertex(g: Grid, vx: number, vy: number): { edges: number[]; cells: number[] } {
  const candidates: [number, number][] = [
    [vx - 1, vy - 1],
    [vx, vy - 1],
    [vx - 1, vy],
    [vx, vy],
  ];
  const insideCell = (cx: number, cy: number): number => {
    if (cx < 0 || cy < 0 || cx >= g.w || cy >= g.h) return -1;
    const id = cy * g.w + cx;
    return g.active[id] ? id : -1;
  };
  const cells = candidates.map(([cx, cy]) => insideCell(cx, cy)).filter((id) => id >= 0);
  const [tl, tr, bl, br] = candidates.map(([cx, cy]) => insideCell(cx, cy));
  const pairs: [number, number][] = [
    [tl, tr],
    [bl, br],
    [tl, bl],
    [tr, br],
  ];
  const edges: number[] = [];
  for (const [a, b] of pairs) {
    if (a < 0 || b < 0) continue;
    const e = edgeBetween(g, a, b);
    if (e >= 0) edges.push(e);
  }
  return { edges, cells };
}

function collectLiteralBorderEdges(g: Grid, puzzle: Puzzle): Set<number> {
  const set = new Set<number>();
  const addRef = (a: number, b: number) => {
    const e = edgeBetween(g, a, b);
    if (e >= 0) set.add(e);
  };
  if (puzzle.walls) {
    for (const w of puzzle.walls) addRef(w.a, w.b);
  }
  for (const clue of puzzle.clues) {
    if (
      clue.type === 'gemini' ||
      clue.type === 'delta' ||
      clue.type === 'inequality' ||
      clue.type === 'difference'
    ) {
      addRef(clue.edge.a, clue.edge.b);
    }
  }
  return set;
}

interface ClueIndex {
  byCell: Map<number, Clue[]>;
  byEdge: Map<number, Clue[]>;
  watchtowerKeys: Set<string>;
}

function indexClues(g: Grid, puzzle: Puzzle): ClueIndex {
  const byCell = new Map<number, Clue[]>();
  const byEdge = new Map<number, Clue[]>();
  const watchtowerKeys = new Set<string>();
  const addCell = (cell: number, clue: Clue) => {
    let arr = byCell.get(cell);
    if (!arr) {
      arr = [];
      byCell.set(cell, arr);
    }
    arr.push(clue);
  };
  for (const clue of puzzle.clues) {
    switch (clue.type) {
      case 'areaNumber':
      case 'polyomino':
      case 'palisade':
      case 'fenceShape':
      case 'compass':
      case 'replicas':
      case 'calipers':
      case 'anchor':
      case 'balloon':
      case 'balance':
      case 'areaAffinity':
      case 'polyominoAffinity':
        addCell(clue.cell, clue);
        break;
      case 'rose':
        for (const s of clue.symbols) addCell(s.cell, clue);
        break;
      case 'watchtower':
        watchtowerKeys.add(vertexKey(clue.x, clue.y));
        break;
      case 'gemini':
      case 'delta':
      case 'inequality':
      case 'difference': {
        const e = edgeBetween(g, clue.edge.a, clue.edge.b);
        if (e >= 0) {
          let arr = byEdge.get(e);
          if (!arr) {
            arr = [];
            byEdge.set(e, arr);
          }
          arr.push(clue);
        }
        break;
      }
    }
  }
  return { byCell, byEdge, watchtowerKeys };
}

function choosePrimaryVertex(
  g: Grid,
  clues: ClueIndex,
  edges: Uint8Array,
  tech: string,
  firstEdge: number,
): WalkthroughVertexRef | null {
  const vs = edgeVertices(g, firstEdge);
  let best = vs[0];
  let bestScore = -1;
  for (const v of vs) {
    let score = 0;
    const key = vertexKey(v.x, v.y);
    if ((tech === 'watchtower' || tech === 'watchtower-local') && clues.watchtowerKeys.has(key)) {
      score += 100;
    }
    const { edges: inc } = edgesIncidentToVertex(g, v.x, v.y);
    for (const ie of inc) {
      if (edges[ie] === WALL) score += 2;
      else if (edges[ie] === JOIN) score += 1;
    }
    if (v.x === 0 || v.x === g.w || v.y === 0 || v.y === g.h) score += 2;
    if (score > bestScore) {
      bestScore = score;
      best = v;
    }
  }
  return best;
}

function clusterDeductions(
  g: Grid,
  state: State,
  clues: ClueIndex,
  deds: Deduction[],
): Deduction[] {
  // Choose the lowest tier first, and within that tier the lightest-weight skill so simpler moves come first.
  let minTier = deds[0].tier;
  for (const d of deds) if (d.tier < minTier) minTier = d.tier;
  const atTier = deds.filter((d) => d.tier === minTier);
  atTier.sort((a, b) => (SKILL_WEIGHT[a.technique] ?? 1) - (SKILL_WEIGHT[b.technique] ?? 1));
  const tech = atTier[0].technique;
  // A card represents one proof in one round. Never combine different
  // anchors or vertices just because the technique has the same name.
  const seed = atTier[0];
  const sameTech = atTier.filter(d => d.technique === tech && d.source === seed.source &&
    d.minimum === seed.minimum && d.count === seed.count && d.symbol === seed.symbol &&
    d.vertex?.x === seed.vertex?.x && d.vertex?.y === seed.vertex?.y &&
    d.outline?.anchor === seed.outline?.anchor && d.value === seed.value);
  if (tech === 'compass' || tech === 'compass-reach' || tech === 'both-ways' || tech === 'edge-links') return [seed];
  if (tech === 'merge-conflict' || tech === 'rose-bridge' || tech === 'pocket-count') return [seed];
  if (seed.vertex || seed.source !== undefined) return sameTech.slice(0, 3);
  if (VERTEX_TECHNIQUES.has(tech) || tech === 'difference-domain') return [seed];
  if (tech === 'lookahead' || tech === 'bifurcation' || sameTech.length === 1) return [sameTech[0]];

  // Batch only independent marks available in this round.
  if (SIMPLE_BATCH_TECHNIQUES.has(tech)) return sameTech.slice(0, 3);

  const first = sameTech[0];
  const seedComps = new Set<number>([state.compOf[g.edgeA[first.edge]], state.compOf[g.edgeB[first.edge]]]);
  const seedCells = new Set<number>([g.edgeA[first.edge], g.edgeB[first.edge]]);
  const local: Deduction[] = [first];
  const maxBatch = 3;
  for (let i = 1; i < sameTech.length && local.length < maxBatch; i++) {
    const d = sameTech[i];
    const a = g.edgeA[d.edge];
    const b = g.edgeB[d.edge];
    const ca = state.compOf[a];
    const cb = state.compOf[b];
    if (seedComps.has(ca) || seedComps.has(cb) || seedCells.has(a) || seedCells.has(b)) {
      local.push(d);
      seedComps.add(ca);
      seedComps.add(cb);
      seedCells.add(a);
      seedCells.add(b);
    }
  }
  return local;
}

function buildStepHighlights(
  g: Grid,
  stateBefore: State,
  clues: ClueIndex,
  tech: string,
  changes: WalkthroughEdgeChange[],
  vertex?: WalkthroughVertexRef,
): {
  focusCells: number[];
  focusEdges: WalkthroughFocusEdge[];
  focusVertices: WalkthroughVertexRef[];
} {
  const focusCellSet = new Set<number>();
  const focusEdgeMap = new Map<number, WalkthroughEdgeRole>();
  const focusVertexMap = new Map<string, WalkthroughVertexRef>();

  for (const ch of changes) {
    focusEdgeMap.set(ch.edge, ch.value === WALL ? 'wall' : 'join');
    const a = g.edgeA[ch.edge];
    const b = g.edgeB[ch.edge];
    focusCellSet.add(a);
    focusCellSet.add(b);

    for (const c of [a, b]) {
      const comp = stateBefore.compById[stateBefore.compOf[c]];
      if (comp) {
        if (comp.cells.length <= 10) {
          for (const cc of comp.cells) focusCellSet.add(cc);
        } else {
          for (const cc of comp.cells) {
            if (clues.byCell.has(cc)) focusCellSet.add(cc);
          }
        }
      }
      // Also highlight known walls on palisade / fenceShape cells involved.
      const cellClues = clues.byCell.get(c);
      if (cellClues?.some((cl) => cl.type === 'palisade' || cl.type === 'fenceShape')) {
        for (const ae of g.adjEdge[c]) {
          if (!focusEdgeMap.has(ae) && stateBefore.edge[ae] !== UNKNOWN) {
            focusEdgeMap.set(ae, 'context');
          }
        }
      }
    }

    if (VERTEX_TECHNIQUES.has(tech)) {
      const v = vertex ?? choosePrimaryVertex(g, clues, stateBefore.edge, tech, ch.edge);
      if (v) {
        focusVertexMap.set(vertexKey(v.x, v.y), v);
        const { edges: incEdges, cells: incCells } = edgesIncidentToVertex(g, v.x, v.y);
        for (const ic of incCells) focusCellSet.add(ic);
        for (const ie of incEdges) {
          if (!focusEdgeMap.has(ie) && stateBefore.edge[ie] === WALL) {
            focusEdgeMap.set(ie, 'context');
          }
        }
      }
    }
  }

  // Highlight relevant edge clues sitting on any focus cells' components' perimeter.
  for (const [edgeId] of clues.byEdge) {
    if (focusEdgeMap.has(edgeId)) continue;
    const ea = g.edgeA[edgeId];
    const eb = g.edgeB[edgeId];
    if (focusCellSet.has(ea) && focusCellSet.has(eb)) {
      focusEdgeMap.set(edgeId, 'context');
    }
  }

  const focusEdges: WalkthroughFocusEdge[] = [];
  for (const [edge, role] of focusEdgeMap) focusEdges.push({ edge, role });
  return {
    focusCells: [...focusCellSet],
    focusEdges,
    focusVertices: [...focusVertexMap.values()],
  };
}

function narrowFactsOnly(engine: Engine, state: State): boolean {
  const scratch: Deduction[] = [];
  // Leave the next placement refinement to allDeductions so its reason
  // is presented before its consequences appear as ordinary shape steps.
  for (const r of engine.rules) if (!r.propagate(state, scratch)) return false;
  return true;
}

/** Collect every edge transition caused by `setEdge` (including auto-joined intra-component edges). */
function syncStepDiffs(
  g: Grid,
  beforeEdges: Uint8Array,
  afterEdges: Uint8Array,
  focusCells: number[],
  focusEdges: WalkthroughFocusEdge[],
): { deducedEdges: WalkthroughEdgeChange[]; focusCells: number[]; focusEdges: WalkthroughFocusEdge[] } {
  const deducedEdges: WalkthroughEdgeChange[] = [];
  const edgeRole = new Map<number, WalkthroughEdgeRole>(focusEdges.map((fe) => [fe.edge, fe.role]));
  const cellSet = new Set<number>(focusCells);
  for (let e = 0; e < g.edges; e++) {
    if (beforeEdges[e] !== afterEdges[e]) {
      const val = afterEdges[e] as 1 | 2;
      deducedEdges.push({ edge: e, value: val });
      edgeRole.set(e, val === WALL ? 'wall' : 'join');
      cellSet.add(g.edgeA[e]);
      cellSet.add(g.edgeB[e]);
    }
  }
  const mergedEdges: WalkthroughFocusEdge[] = [];
  for (const [edge, role] of edgeRole) mergedEdges.push({ edge, role });
  return { deducedEdges, focusCells: [...cellSet], focusEdges: mergedEdges };
}

function traceContradictionChain(
  engine: Engine,
  stateBefore: State,
  clueIndex: ClueIndex,
  forcedEdge: number,
  forcedVal: 1 | 2,
): ContradictionChain | undefined {
  const g = engine.grid;
  const assumeVal: 1 | 2 = forcedVal === WALL ? JOIN : WALL;
  const assumeRole: WalkthroughEdgeRole = assumeVal === WALL ? 'assume-wall' : 'assume-join';
  const sim = stateBefore.clone();
  const initialEdges = sim.edge.slice();

  if (!sim.setEdge(forcedEdge, assumeVal)) {
    return {
      assumption: { edge: forcedEdge, value: assumeVal },
      initialEdges,
      afterAssumptionEdges: initialEdges,
      steps: [],
      conflictRule: 'conflict-edge',
      conflictEdges: [{ edge: forcedEdge, role: 'conflict' }],
      conflictCells: [g.edgeA[forcedEdge], g.edgeB[forcedEdge]],
      conflictVertices: [],
      finalEdges: initialEdges,
      conclusion: { edge: forcedEdge, value: forcedVal },
    };
  }

  const afterAssumptionEdges = sim.edge.slice();
  const subSteps: ContradictionSubStep[] = [];
  const maxSubSteps = Math.min(200, Math.max(60, g.edges));
  let clash: Deduction[] | undefined;
  let blockedMark: Note | undefined;
  let conflictRule = 'rule';
  let conflictEdges: WalkthroughFocusEdge[] = [];
  let conflictCells: number[] = [];
  const failure: { cell?: number; reachable?: number; budget?: number[]; missing?: number; shortage?: [number, number, number]; tower?: { x: number; y: number; count: number; cells: number[] } } = {};
  let linkedSides: [number, number] | undefined;
  let conflictVertices: WalkthroughVertexRef[] = [];

  for (let round = 0; round < maxSubSteps; round++) {
    const ds: Deduction[] = [];
    const failedRule = directRound(engine, sim, ds, false, failure);
    if (failedRule !== null) {
      conflictRule = failedRule;
      if (failure.tower) {
        const { x, y, cells } = failure.tower;
        conflictVertices = [{x, y}];
        conflictCells = cells.slice();
      }
      const cell = failure.cell;
      if (cell !== undefined) {
        conflictCells = [cell];
        const clue = engine.puzzle.clues.find(c => c.type === 'fenceShape' && c.cell === cell);
        if (failedRule === 'fenceShape' && clue?.type === 'fenceShape') {
          const rots = fenceRotations(clue.sides);
          const ns = [0, 1, 2, 3].map(d => neighbourInDirection(g, cell, d));
          // If every rotation separates these sides, a joined path between
          // their neighbours is itself a complete local proof.
          pairs: for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) {
            const a = ns[i], b = ns[j];
            if (a < 0 || b < 0 || sim.compOf[a] !== sim.compOf[b]) continue;
            if (rots.some(r => ((r >> i) & 1) === ((r >> j) & 1))) continue;
            linkedSides = [a, b];
            conflictEdges = [a, b].map(n => ({ edge: edgeBetween(g, cell, n), role: 'conflict' }));
            break pairs;
          }
        }
      }
      break;
    }

    // Check for simultaneous conflicting deductions within `ds` or against settled `sim.edge`.
    const byEdge = new Map<number, Deduction>();
    let conflictingDed: Deduction | null = null;
    for (const d of ds) {
      const cur = sim.edge[d.edge];
      if (cur !== UNKNOWN && cur !== d.value) {
        conflictingDed = d;
        break;
      }
      const prev = byEdge.get(d.edge);
      if (prev && prev.value !== d.value) {
        conflictingDed = d;
        break;
      }
      if (!prev && cur === UNKNOWN) byEdge.set(d.edge, d);
    }
    if (conflictingDed) {
      const prior = byEdge.get(conflictingDed.edge);
      if (prior) clash = [prior, conflictingDed];
      conflictRule = conflictingDed.technique;
      conflictEdges = [{ edge: conflictingDed.edge, role: 'conflict' }];
      conflictCells = [g.edgeA[conflictingDed.edge], g.edgeB[conflictingDed.edge]];
      break;
    }

    const fresh = [...byEdge.values()];
    if (fresh.length === 0) {
      if (sim.isComplete() && !verify(engine, sim.labels())) {
        conflictRule = 'verify';
      }
      else return undefined;
      break;
    }

    let minTier = fresh[0].tier;
    for (const d of fresh) if (d.tier < minTier) minTier = d.tier;
    const atTier = fresh.filter((d) => d.tier === minTier);
    atTier.sort((a, b) => (SKILL_WEIGHT[a.technique] ?? 1) - (SKILL_WEIGHT[b.technique] ?? 1));
    const subTech = atTier[0].technique;
    // Keep simultaneous forced exits together. Applying only one can
    // trigger a reachability failure before the blocking wall is visible.
    const sameSubTech = atTier.filter(d => d.technique === subTech && d.vertex === atTier[0].vertex &&
      (subTech === 'forced-exit' || d.source === atTier[0].source));
    if (atTier[0].vertex) sameSubTech.splice(1);

    const subApplied: WalkthroughEdgeChange[] = sameSubTech.map((d) => ({
      edge: d.edge,
      value: d.value as 1 | 2,
    }));
    const hl = buildStepHighlights(g, sim, clueIndex, subTech, subApplied);
    const subBefore = sim.edge.slice();
    const notes = sameSubTech.map((d, i) => describeMark(engine, sim, d, [subApplied[i]]))
      .filter((n): n is Note => !!n);
    const combine = (lang: WalkthroughLang) => [...new Set(notes.map(n => n[lang]))].join(' ');
    const note = notes.length ? { en: combine('en'), zh: combine('zh'), ko: combine('ko') } : undefined;
    let brokeEdge = -1;
    for (const ch of subApplied) {
      if (sim.edge[ch.edge] === ch.value) continue;
      if (atTier[0].vertex && ch.value === JOIN && sim.mergeConflict(sim.comp(g.edgeA[ch.edge]), sim.comp(g.edgeB[ch.edge]))) {
        const why = describeMark(engine, sim, { ...ch, value: WALL, technique: 'merge-conflict', tier: 2 }, [ch]);
        const loc = edgePairText(g, ch.edge);
        if (why) blockedMark = {
          en: `${note?.en ?? ''} The required join at ${loc} is impossible. ${why.en}`,
          zh: `${note?.zh ?? ''} 必须连通 ${loc}，但无法做到。${why.zh}`,
          ko: `${note?.ko ?? ''} ${loc} 연결이 불가능합니다. ${why.ko}`,
        };
        brokeEdge = ch.edge;
        break;
      }
      if (!sim.setEdge(ch.edge, ch.value)) {
        brokeEdge = ch.edge;
        break;
      }
    }
    if (brokeEdge >= 0) {
      conflictRule = subTech;
      conflictEdges = [{ edge: brokeEdge, role: 'conflict' }];
      conflictCells = [g.edgeA[brokeEdge], g.edgeB[brokeEdge]];
      break;
    }
    const subAfter = sim.edge.slice();
    const synced = syncStepDiffs(g, subBefore, subAfter, hl.focusCells, hl.focusEdges);
    const edgeList = synced.focusEdges.filter((fe) => fe.edge !== forcedEdge);
    edgeList.unshift({ edge: forcedEdge, role: assumeRole });

    subSteps.push({
      index: subSteps.length,
      note,
      technique: subTech,
      tier: minTier,
      beforeEdges: subBefore,
      afterEdges: subAfter,
      deducedEdges: synced.deducedEdges,
      focusCells: synced.focusCells,
      focusEdges: edgeList,
      focusVertices: hl.focusVertices,
    });
  }

  if (conflictRule === 'rule') return undefined;
  return {
    assumption: { edge: forcedEdge, value: assumeVal },
    initialEdges,
    afterAssumptionEdges,
    clueCell: failure.cell,
    linkedSides,
    steps: subSteps,
    conflictRule,
    clash,
    conflictNote: blockedMark ?? describeFailure(engine, sim, conflictRule, failure.cell, conflictEdges[0]?.edge, failure.reachable, failure.budget, failure.tower, failure.missing, failure.shortage),
    conflictEdges,
    conflictCells,
    conflictVertices,
    finalEdges: sim.edge.slice(),
    conclusion: { edge: forcedEdge, value: forcedVal },
  };
}

export function buildWalkthrough(puzzle: Puzzle, opts: BuildWalkthroughOptions = {}): WalkthroughResult {
  const engine = createEngine(puzzle);
  const g = engine.grid;
  const literalWalls = collectLiteralBorderEdges(g, puzzle);
  const clueIndex = indexClues(g, puzzle);

  const initialEdges = new Uint8Array(g.edges);
  for (const e of literalWalls) initialEdges[e] = WALL;

  const initialMarks: Deduction[] = [];
  const state = initialState(engine, { propagate: false, initialMarks });
  if (!state) {
    return { solved: false, broken: true, usedSearchFallback: false, initialEdges, steps: [] };
  }

  const steps: WalkthroughStep[] = [];
  const deadlineMs = opts.deadlineMs;
  const maxSteps = opts.maxSteps ?? 1200;

  // Step 0 -> 1+: turn any edges forced immediately inside Rule.init() (excluding printed border clues)
  // into explicit initial steps so the user walks from the clean unsolved board.
  // Replay explicit marks on a geometry-only state. Closing a connected
  // loop also joins any interior edges, which are not printed walls.
  const initDeds = initialMarks.filter(d => initialEdges[d.edge] === UNKNOWN);
  if (initDeds.length > 0) {
    const visible = new State(g);
    for (const e of literalWalls) visible.setEdge(e, WALL);
    // Keep initial marks with the same source and action together.
    let cursor = initialEdges.slice();
    const remaining = [...initDeds];
    while (remaining.length > 0 && steps.length < maxSteps) {
      const seed = remaining.shift()!;
      if (visible.edge[seed.edge]) continue;
      const group: WalkthroughEdgeChange[] = [{ edge: seed.edge, value: seed.value as 1 | 2 }];
      for (let i = remaining.length - 1; i >= 0; i--) {
        if (seed.technique !== 'compass' && group.length < 3 && remaining[i].technique === seed.technique && remaining[i].value === seed.value &&
            remaining[i].source === seed.source && remaining[i].vertex === seed.vertex) {
          group.push({ edge: remaining[i].edge, value: remaining[i].value as 1 | 2 });
          remaining.splice(i, 1);
        }
      }
      for (const gch of group) visible.setEdge(gch.edge, gch.value);
      const nextCursor = visible.edge.slice();
      const synced = syncStepDiffs(g, cursor, nextCursor, [], []);
      steps.push({
        index: steps.length,
        tier: seed.tier,
        technique: seed.technique,
        note: describeMark(engine, state, seed, group),
        internalJoins: synced.deducedEdges.filter(c => !group.some(x => x.edge === c.edge)).map(c => c.edge),
        lessonId: lessonIdForTechnique(seed.technique, puzzle),
        weight: SKILL_WEIGHT[seed.technique] ?? 0.1,
        beforeEdges: cursor,
        afterEdges: nextCursor,
        deducedEdges: synced.deducedEdges,
        focusCells: synced.focusCells,
        focusEdges: synced.focusEdges,
        focusVertices: seed.vertex ? [{ x: seed.vertex.x, y: seed.vertex.y }] : [],
      });
      cursor = nextCursor;
    }
  }

  let usedSearchFallback = false;
  let searchSolution: Labels | null = null;
  const stripMemo = { computed: false, marks: [] };
  // A mapping can justify several nearby edges at once. Present each
  // separately, retaining the snapshot that proved the rest of this batch.
  let twins: { snapshot: State; marks: Deduction[] } | undefined;

  while (!state.isComplete() && steps.length < maxSteps) {
    if (deadlineMs !== undefined && Date.now() >= deadlineMs) break;

    let placementState: State = twins?.snapshot ?? state;
    const deds: Deduction[] | null = twins?.marks ??
      allDeductions(engine, state, work => { placementState = work; }, deadlineMs, stripMemo);
    twins = undefined;
    if (deadlineMs !== undefined && Date.now() >= deadlineMs && !deds?.length) break;
    if (deds === null) {
      return {
        solved: false,
        broken: true,
        usedSearchFallback,
        initialEdges,
        steps,
      };
    }

    if (deds.length > 0) {
      const batch = clusterDeductions(g, state, clueIndex, deds);
      const tech = batch[0].technique;
      const tier = batch[0].tier;
      const pending = batch.filter((d) => state.edge[d.edge] === UNKNOWN);
      // One concrete witness explains one edge. Leave unrelated overlaps
      // for the next step, where the new mark can simplify the argument.
      if (tech === 'match-twins' && pending.length > 1) {
        twins = { snapshot: placementState, marks: pending.splice(1) };
      }
      if (tech === 'shape-place' && puzzle.clues.some(c => c.type === 'match')) pending.splice(1);
      if (pending.length === 0) continue;

      const applied: WalkthroughEdgeChange[] = pending.map((d) => ({
        edge: d.edge,
        value: d.value as 1 | 2,
      }));
      const contradictionChain =
        (tech === 'lookahead' || tech === 'bifurcation') && applied.length === 1
          ? traceContradictionChain(engine, state, clueIndex, applied[0].edge, applied[0].value)
          : undefined;
      const { focusCells, focusEdges, focusVertices } = buildStepHighlights(
        g,
        state,
        clueIndex,
        tech,
        applied,
        pending[0].vertex,
      );

      if (pending[0].pivot !== undefined) focusEdges.push({ edge: pending[0].pivot, role: 'context' });
      const first = pending[0];
      if (first.vertex) {
        const { x, y } = first.vertex;
        focusVertices.splice(0, focusVertices.length, { x, y });
      }
      const note = describeMark(engine, placementState, first, applied);
      if (note && first.linkFailure) {
        for (const lang of ['en', 'zh', 'ko'] as const) {
          note[lang] = note[lang].replace('{rule}', RULE_LABELS[lang][first.linkFailure] ?? first.linkFailure);
        }
      }
      const outline = first.outline;
      const shortExit = outline && applied.length === 1 && applied[0].value === JOIN
        ? explainShortExit(state, puzzle, outline.anchor, applied[0].edge) : undefined;
      if (outline) focusCells.push(outline.anchor);
      if (shortExit) focusCells.push(shortExit.via, shortExit.tip);
      const evidence = puzzle.clues.some(c => c.type === 'match') ? matchEvidence(placementState, pending[0]) : undefined;
      const beforeEdges = state.edge.slice();
      for (const ch of applied) {
        if (state.edge[ch.edge] === ch.value) continue;
        if (!state.setEdge(ch.edge, ch.value)) {
          return { solved: false, broken: true, usedSearchFallback, initialEdges, steps };
        }
      }
      const afterEdges = state.edge.slice();
      const synced = syncStepDiffs(g, beforeEdges, afterEdges, focusCells, focusEdges);

      steps.push({
        index: steps.length,
        tier,
        technique: tech,
        lessonId: lessonIdForTechnique(tech, puzzle),
        weight: SKILL_WEIGHT[tech] ?? 0.5,
        beforeEdges,
        afterEdges,
        deducedEdges: synced.deducedEdges,
        focusCells: synced.focusCells,
        focusEdges: synced.focusEdges,
        focusVertices,
        ...(contradictionChain ? { contradictionChain } : {}),
        ...(evidence ? { matchEvidence: evidence } : {}),
        ...(outline ? { outline } : {}),
        ...(note ? { note } : {}),
        internalJoins: synced.deducedEdges.filter(c => !applied.some(x => x.edge === c.edge)).map(c => c.edge),
        ...(shortExit ? { shortExit } : {}),
      });

      if (!narrowFactsOnly(engine, state)) {
        return { solved: false, broken: true, usedSearchFallback, initialEdges, steps };
      }
      continue;
    }

    // Direct logical solver exhausted — fall back cleanly to complete search so
    // the player can always finish stepping through to the complete verified solution.
    if (!searchSolution) {
      if (deadlineMs !== undefined && Date.now() >= deadlineMs) break;
      const solRes = solve(engine, { limit: 1, deadlineMs: deadlineMs ?? Date.now() + 2000 });
      if (solRes.solutions.length === 0) {
        if (solRes.aborted) break;
        return { solved: false, broken: true, usedSearchFallback, initialEdges, steps };
      }
      searchSolution = solRes.solutions[0];
    }

    let edge = chooseEdge(state);
    if (edge < 0) {
      for (let e = 0; e < g.edges; e++) {
        if (state.edge[e] === UNKNOWN) {
          edge = e;
          break;
        }
      }
    }
    if (edge < 0) break;

    usedSearchFallback = true;
    const val: 1 | 2 = searchSolution[g.edgeA[edge]] === searchSolution[g.edgeB[edge]] ? JOIN : WALL;
    const applied: WalkthroughEdgeChange[] = [{ edge, value: val }];
    const { focusCells, focusEdges, focusVertices } = buildStepHighlights(
      g,
      state,
      clueIndex,
      'complete-search',
      applied,
    );
    const beforeEdges = state.edge.slice();
    if (!state.setEdge(edge, val)) {
      return { solved: false, broken: true, usedSearchFallback, initialEdges, steps };
    }
    const afterEdges = state.edge.slice();
    const synced = syncStepDiffs(g, beforeEdges, afterEdges, focusCells, focusEdges);

    steps.push({
      index: steps.length,
      tier: 6,
      technique: 'complete-search',
      lessonId: lessonIdForTechnique('complete-search', puzzle),
      weight: 5.0,
      beforeEdges,
      afterEdges,
      deducedEdges: synced.deducedEdges,
      focusCells: synced.focusCells,
      focusEdges: synced.focusEdges,
      focusVertices,
    });

    if (!narrowFactsOnly(engine, state)) {
      return { solved: false, broken: true, usedSearchFallback, initialEdges, steps };
    }
  }

  if (!state.isComplete()) {
    return { solved: false, broken: false, usedSearchFallback, initialEdges, steps };
  }
  const labels = state.labels();
  const ok = verify(engine, labels);
  return {
    solved: ok,
    broken: !ok,
    usedSearchFallback,
    initialEdges,
    steps,
    labels: ok ? labels : undefined,
  };
}

const TECHNIQUE_NAMES: Record<WalkthroughLang, Record<string, string>> = {
  zh: {
    'fixed-wall': '既定边界',
    'bridge-join': '既定玻璃桥连通',
    'marker-wall': '标记边界',
    'same-symbol': '同符号隔离',
    'one-symbol': '单符号分隔',
    'pocket-indivisible': '不可分割口袋整体同区',
    'pocket-exit': '单出口小口袋整体同区',
    'pocket-count': '口袋连通度与面积模数',
    'boxy-fill': '矩形补角',
    'boxy-unique-owner': '矩形唯一归属',
    palisade: '围栏数字',
    compass: '指南针方向定边',
    'compass-reach': '指南针最小可达域',
    'fence-comp': '栅栏几何定型',
    'fence-deadend': '栅栏三墙死胡同排除',
    'shape-bank-geom': '形状池几何共性定界',
    'mismatch-count': '异形小块清点',
    'mismatch-partition': '不同形状的面积组合',
    'mismatch-cover': '异形覆盖',
    'match-cover': '同形覆盖',
    'candidate-support': '候选区域支持',
    'replicas-domain': '复制体候选交集',
    'match-feature': '同形特征',
    'match-twins': '两块全等区域',
    'region-options': '连通轮廓',
    'owner-quota': '归属与配额',
    'owner-cases': '逐一检验归属',
    'both-ways': '两种假设的共同结论',
    'cover-table': '区域覆盖表',
    'strip-support': '逐行检查区域连接',
    'rose-paths': '玫瑰图路径比较',
    'compass-paths': '指南针共区路径',
    'edge-links': '连锁推理',
    'tower-path': '瞭望塔对角通路',
    'match-cases': '同形面积分类',
    'region-cases': '逐个封闭候选区域',
    'junction-cases': '交点分类',
    'difference-path': '差值路径',
    'difference-reach': '差值与可达面积',
    'mingle-merge': '相异接触反推合并',
    bricky: '三面墙定唯一出口',
    'bricky-size-sep': '砖墙奇偶与同色分离',
    'bricky-loopy': '双面积砖环禁三叉',
    loopy: '环纹顶点偶数度',
    'loopy-parity': '环纹黑白奇偶染色',
    'loopy-corner': '环纹凹角斜穿定色',
    'loopy-no-cross': '环纹禁四叉定色',
    'loopy-fence': '环纹栅栏奇偶映射',
    watchtower: '瞭望塔极值定边',
    'watchtower-local': '瞭望塔局部区域划分',
    'two-region-diagonal': '双色棋盘斜角禁用',
    'two-region-boundary': '双区域边界单段连通',
    'difference-domain': '差值域集与奇偶收缩',
    'nonboxy-cavity': '非矩形禁止小凹坑',
    'rose-bridge': '玫瑰图必经桥连通',
    'rose-narrow-exit': '玫瑰窗窄口分工逃逸',
    'solitude-owner': '独居格唯一归属',
    'compass-axis-balance': "罗盘轴线平衡",
    'compass-solitude': "罗盘行列归属",
    'material-budget': "玻璃配额",
    'calipers-owner': "卡尺归属",
    'calipers-span': "卡尺跨度",
    'mismatch-census': "花纹种类计数",
    'compass-complement': '罗盘补集',
    'watchtower-owner': '瞭望塔归属',
    'area-budget': '全局剩余面积预算',
    'size-full': '区域满额封口',
    'merge-conflict': '并区冲突画界',
    'forced-exit': '唯一扩展出口',
    'reach-exact': '可达格悉数吞并',
    'reach-bridge': '可达必经桥边连通',
    'shape-place': '候选形状共同交集',
    'anchor-distance': '锚点最短路',
    'balance-reach': '平衡必经边',
    'mat-boxy-fill': '材质矩形补全',
    'mat-nonboxy-exit': '非矩形唯一出口',
    'poly-affinity-place': '拼块亲和力落位',
    'replicas-place': '复制体形状落位',
    'replicas-shift': '复制体平移',
    'sectioned-full': '材质分区已满',
    'sectioned-reach': '分区必经边',
    'replicas-fuse': "相邻复制体合并",
    'sectioned-singles': "每段只有一格",
    'sectioned-budget': "清点跨材质连接",
    'quota-island': "蚀刻余区",
    'sectioned-cycle': "跨材质连接没有余量",
    'sectioned-sealed-full': '分区全部封闭',
    'submatch-diff': '分区形状冲突',
    'submatch-full': '分区形状已满',
    'submatch-place': '同形分区落位',
    'meticulous-duplicate': '细致异形排除',
    'replicas-diff': '复制体异号隔离',
    'replicas-match': '复制体同号一致',
    'calipers-bounds': '卡尺宽高界限',
    'anchor-reach': '锚点必达边',
    'balloon-edge': '热气球禁触边',
    'balance-count': '平衡计数封边',
    'sectioned-single': '分区单材质隔断',
    'affinity-full': '区域亲和力已满',
    'affinity-reach': '亲和力可达范围',
    'poly-affinity-full': '拼块亲和力已满',
    'etched-quota-full': '蚀刻配额已满',
    'etched-quota-reach': '蚀刻配额必经边',
    'crossbridge-split': '交叉桥正交分隔',
    lookahead: '一步试探矛盾',
    bifurcation: '假设反证（分支排除）',
    'complete-search': '按已验证的解演示',
  },
  en: {
    'fixed-wall': 'Given Border',
    'bridge-join': 'Glass Bridge Channel',
    'marker-wall': 'Marker Border',
    'same-symbol': 'Same-Symbol Separation',
    'one-symbol': 'Single-Symbol Separation',
    'pocket-indivisible': 'Indivisible Pocket Merge',
    'pocket-exit': 'Single-Exit Pocket Merge',
    'pocket-count': 'Pocket Feasibility & Remainder',
    'boxy-fill': 'Rectangular Inner Corner',
    'boxy-unique-owner': 'Unique Rectangle Owner',
    palisade: 'Palisade Clue',
    compass: 'Compass Span Bound',
    'compass-reach': 'Compass Reach Envelope',
    'fence-comp': 'Fence Geometry Completion',
    'fence-deadend': 'Fence Dead-End Exclusion',
    'shape-bank-geom': 'Shape-Bank Common Geometry',
    'mismatch-count': 'Small-Shape Inventory',
    'mismatch-partition': 'Distinct Shape Areas',
    'mismatch-cover': 'Distinct Shape Coverage',
    'match-cover': 'Congruent Coverage',
    'candidate-support': 'Candidate Support',
    'replicas-domain': 'Replica Domains',
    'match-feature': 'Shared Feature',
    'match-twins': 'Congruent Halves',
    'region-options': 'Connected outlines',
    'owner-quota': 'Owner budgets',
    'owner-cases': 'Compare Compass owners',
    'both-ways': 'Both choices agree',
    'cover-table': 'Compare complete outlines',
    'strip-support': 'Compare connections across a cut',
    'rose-paths': 'Compare disjoint Rose paths',
    'compass-paths': 'Connect Compass clues',
    'edge-links': 'Linked implications',
    'tower-path': 'Watchtower diagonal path',
    'match-cases': 'Common area cases',
    'region-cases': 'Compare complete regions',
    'junction-cases': 'Junction patterns',
    'difference-path': 'Difference Paths',
    'difference-reach': 'Reachable Areas',
    'mingle-merge': 'Mingle Forced Merge',
    bricky: 'Bricky Three-Wall Exit',
    'bricky-size-sep': 'Bricky Diagonal Parity',
    'bricky-loopy': 'Two-Size No-Branch Corner',
    loopy: 'Loopy Even Vertex Parity',
    'loopy-parity': 'Loopy Bicolor Parity',
    'loopy-corner': 'Loopy Concave-Corner Chain',
    'loopy-no-cross': 'Loopy No-Cross Diagonal',
    'loopy-fence': 'Loopy Fence Parity',
    watchtower: 'Watchtower Extreme Sight',
    'watchtower-local': 'Watchtower Local Partition',
    'two-region-diagonal': 'Two-Region Checkerboard Ban',
    'two-region-boundary': 'Two-Region Boundary Arcs',
    'difference-domain': 'Difference Domain & Parity',
    'nonboxy-cavity': 'Non-Boxy Cavity Exclusion',
    'rose-bridge': 'Rose Required Bridge',
    'rose-narrow-exit': 'Rose Narrow-Exit Escape',
    'solitude-owner': 'Solitude Unique Owner',
    'compass-axis-balance': "Compass axis balance",
    'compass-solitude': "Compass line ownership",
    'material-budget': "Glass quotas",
    'calipers-owner': "Calipers ownership",
    'calipers-span': "Calipers span",
    'mismatch-census': "Pattern census",
    'compass-complement': 'Compass complement',
    'watchtower-owner': 'Watchtower ownership',
    'area-budget': 'Global Area Budget',
    'size-full': 'Full Region Closure',
    'merge-conflict': 'Merge Conflict Border',
    'forced-exit': 'Forced Single Exit',
    'reach-exact': 'Exact Reach Envelope',
    'reach-bridge': 'Required Reach Bridge',
    'shape-place': 'Shape Placement Overlap',
    'anchor-distance': 'Anchor Shortest Path',
    'balance-reach': 'Balance Required Edge',
    'mat-boxy-fill': 'Complete the Material Rectangle',
    'mat-nonboxy-exit': 'Only Exit from a Rectangle',
    'poly-affinity-place': 'Material Shape Placement',
    'replicas-place': 'Replica Placement',
    'replicas-shift': 'Replica Translation',
    'sectioned-full': 'Section Limit',
    'sectioned-reach': 'Required Section Path',
    'replicas-fuse': "Touching replicas",
    'sectioned-singles': "One pane per section",
    'sectioned-budget': "Count material transitions",
    'quota-island': "An all-etched region",
    'sectioned-cycle': "No spare transitions",
    'sectioned-sealed-full': 'All Sections Sealed',
    'submatch-diff': 'Incompatible Sections',
    'submatch-full': 'Section Shape Complete',
    'submatch-place': 'Matching Section Placement',
    'meticulous-duplicate': 'Duplicate Material Pattern',
    'replicas-diff': 'Replica Distinctness',
    'replicas-match': 'Replica Exact Match',
    'calipers-bounds': 'Calipers Aspect Bounds',
    'anchor-reach': 'Anchor Required Edge',
    'balloon-edge': 'Balloon Forbidden Border',
    'balance-count': 'Balance Material Bound',
    'sectioned-single': 'Single-Material Split',
    'affinity-full': 'Affinity Count Full',
    'affinity-reach': 'Area Affinity reach',
    'poly-affinity-full': 'Affinity Shape Full',
    'etched-quota-full': 'Etched Quota Full',
    'etched-quota-reach': 'Etched Quota Bridge',
    'crossbridge-split': 'Side borders at a crossbridge',
    lookahead: 'One-Step Lookahead',
    bifurcation: 'Contradiction (Bifurcation)',
    'complete-search': 'Follow a verified solution',
  },
  ko: {
    'fixed-wall': '주어진 경계선',
    'bridge-join': '유리 다리 연결',
    'marker-wall': '표식 경계선',
    'same-symbol': '같은 기호 분리',
    'one-symbol': '단일 기호 분리',
    'pocket-indivisible': '분할 불가능 주머니 합치기',
    'pocket-exit': '단일 출구 작은 주머니 합치기',
    'pocket-count': '고립 영역 넓이 판별',
    'boxy-fill': '직사각형 모서리 채우기',
    'boxy-unique-owner': '유일 직사각형 주인',
    palisade: '울타리 숫자',
    compass: '나침반 방향 제한',
    'compass-reach': '나침반 최소 도달 범위',
    'fence-comp': '울타리 모양 완성',
    'fence-deadend': '삼면 막힌 울타리 배제',
    'shape-bank-geom': '도형 창고 공통 기하 제한',
    'mismatch-count': '작은 모양 재고 소진',
    'mismatch-partition': '서로 다른 모양의 넓이',
    'mismatch-cover': '서로 다른 모양 배치',
    'match-cover': '같은 모양 배치',
    'candidate-support': '후보 영역 검증',
    'replicas-domain': '복제 후보 교집합',
    'match-feature': '공통 특징',
    'match-twins': '합동인 두 구역',
    'region-options': '연결된 윤곽',
    'owner-quota': '주인별 한도',
    'owner-cases': '나침반별 영역 비교',
    'both-ways': '두 경우의 공통 결론',
    'cover-table': '영역 배치표',
    'strip-support': '줄별 연결 비교',
    'rose-paths': '장미창 경로 비교',
    'compass-paths': '나침반 연결 경로',
    'edge-links': '연쇄 추론',
    'tower-path': '감시탑 대각선 경로',
    'match-cases': '공통 넓이 비교',
    'region-cases': '구역 후보 비교',
    'junction-cases': '꼭짓점 배치 비교',
    'difference-path': '넓이 차이 경로',
    'difference-reach': '넓이 차이와 도달 범위',
    'mingle-merge': '같은 모양 회피 합치기',
    bricky: '네 갈래 벽 방지 출구',
    'bricky-size-sep': '벽돌 대각선 넓이 연결',
    'bricky-loopy': '두 넓이 삼거리 금지',
    loopy: '고리 꼭짓점 짝수 규칙',
    'loopy-parity': '고리 흑백 홀짝 색칠',
    'loopy-corner': '오목 모서리 대각선 전달',
    'loopy-no-cross': '네 갈래 교차 금지',
    'loopy-fence': '고리 울타리 홀짝 연결',
    watchtower: '감시탑 극값 경계',
    'watchtower-local': '감시탑 주변 분할',
    'two-region-diagonal': '두 구역 2×2 체크 금지',
    'two-region-boundary': '두 구역 테두리 단일 구간',
    'difference-domain': '차이 단서 가능 넓이 압축',
    'nonboxy-cavity': '비직사각형 작은 틈 금지',
    'rose-bridge': '장미창 필수 연결 다리',
    'rose-narrow-exit': '좁은 출구 기호 분담',
    'solitude-owner': '독거 칸 유일 기호 주인',
    'compass-axis-balance': "나침반 축 균형",
    'compass-solitude': "나침반 행과 열 배정",
    'material-budget': "유리 할당량",
    'calipers-owner': "캘리퍼스 구역 배정",
    'calipers-span': "캘리퍼스 길이",
    'mismatch-census': "무늬 개수",
    'compass-complement': '나침반 여집합',
    'watchtower-owner': '망루 구역 배정',
    'area-budget': '남은 전체 넓이 예산',
    'size-full': '넓이 충족 구역 닫기',
    'merge-conflict': '합치기 충돌 경계선',
    'forced-exit': '유일 확장 출구',
    'reach-exact': '도달 가능 칸 전부 포함',
    'reach-bridge': '도달 하한 필수 연결 다리',
    'shape-place': '허용 모양 공통 교집합',
    'anchor-distance': '닻 최단 경로',
    'balance-reach': '균형 필수 연결',
    'mat-boxy-fill': '재질 직사각형 완성',
    'mat-nonboxy-exit': '직사각형의 유일한 출구',
    'poly-affinity-place': '재질 도형 배치',
    'replicas-place': '복제 모양 배치',
    'replicas-shift': '복제 평행 이동',
    'sectioned-full': '재질 구획 상한',
    'sectioned-reach': '구획 필수 경로',
    'replicas-fuse': "맞닿은 복제 잇기",
    'sectioned-singles': "조각마다 한 칸",
    'sectioned-budget': "재질 사이의 연결 수",
    'quota-island': "식각 전용 구역",
    'sectioned-cycle': "남는 연결이 없을 때",
    'sectioned-sealed-full': '모든 구획 폐쇄',
    'submatch-diff': '구획 모양 충돌',
    'submatch-full': '구획 모양 완성',
    'submatch-place': '같은 구획 배치',
    'meticulous-duplicate': '재질 무늬 중복',
    'replicas-diff': '레플리카 다른 기호 분리',
    'replicas-match': '레플리카 같은 기호 일치',
    'calipers-bounds': '캘리퍼스 비율 제한',
    'anchor-reach': '닻 필수 연결선',
    'balloon-edge': '풍선 금지 테두리',
    'balance-count': '균형 재질 수 제한',
    'sectioned-single': '단일 재질 구역 분리',
    'affinity-full': '재질 넓이 충족',
    'affinity-reach': '재질 넓이 도달 범위',
    'poly-affinity-full': '재질 도형 완성',
    'etched-quota-full': '식각 정밀 목표 충족',
    'etched-quota-reach': '식각 정밀 필수 연결선',
    'crossbridge-split': '교차 다리 직교 분리',
    lookahead: '한 수 앞 모순 확인',
    bifurcation: '가정 후 모순 배제',
    'complete-search': '검증된 풀이 따라가기',
  },
};

const TECHNIQUE_REASONS: Record<WalkthroughLang, Record<string, string>> = {
  zh: {
    'fixed-wall': '棋盘既定边线直接构成不可跨越的区域边界。',
    'bridge-join': '实心玻璃桥直接连通两端格子，无法切割，因此两侧必属同一区域。',
    'marker-wall': '边线上的规则标记要求此处必须为边界。',
    'same-symbol': '同一区域内不允许包含该组相同条件，因此在两者之间画上边界。',
    'one-symbol': '每个区域至多容纳一个该类核心线索，两枚线索不能合并进同一区域。',
    'pocket-indivisible': '该封闭口袋无法拆成两个及以上满足面积下限的合法区域，因此内部全部格子同属一区。',
    'pocket-exit': '仅有一个出口的小口袋总格数不超过最小所需面积，内部无法再拆分而必须整体合并。',
    'pocket-count': '若不保持连通或错误切分，该侧封闭口袋的剩余格数无法合法拼成完整区域。',
    'boxy-fill': '全盘均为矩形区域：当 L 形拐角三格同属一区时，内侧第 4 格必须连通以补成矩形。',
    'boxy-unique-owner': '覆盖此格所需的矩形范围唯一，因此通往唯一主人的路径必须连通。',
    palisade: '栅栏数字指明了该格四条边上的确切边界数量，其余方向随之确定。',
    compass: '指南针方向计数限制了区域向该侧的曼哈顿跨度上限，超界边线必须封死。',
    'compass-reach': '为满足指南针指定方向上的格数需求，区域必须穿过当前唯一的必经边。',
    'fence-comp': '旋转或镜像比对围栏朝向后，这些边的界/通状态被唯一锁定。',
    'fence-deadend': '两个格子都只有一个出口。若把它们连通，就会封成一个两格区域，但其中至少一格所在的区域需要三格或更多。因此要画边界。',
    'shape-bank-geom': '结合整个形状池的共有几何上限（禁止 2×2 或最大直段长度），此处必须设为边界。',
    'mismatch-count': '较小形状（如 1 格或 2 格）的配额已用尽或无合法新组合，禁止该区域就此封闭。',
    'mismatch-partition': '剩余的不同形状无法凑出这块空地的面积，因此整块必须连在一起。',
    'mismatch-cover': '排除会让其他格子无形可放或迫使形状重复的摆法。剩下的摆法在这条边上一致。',
    'match-cover': '每个格子都要由同一形状的副本覆盖。排除会挡住其他副本的摆法后，这条边就确定了。',
    'candidate-support': '每个候选区域必须与其他区域相同或互不相交。',
    'replicas-domain': '其他复制体限制了可选形状。',
    'match-feature': '所有特征摆法都要求连接。',
    'match-twins': '旋转或翻转其中一块，使它与另一块重合。所有符合已知边界的对应方式对这条边的判断都相同。',
    'region-options': '列出包含起始块的全部可行连通区域。所有轮廓在此边都一致。',
    'owner-quota': '先把只能归属某个符号的格子计入其面积和方向配额，再比较两侧可选的符号。',
    'owner-cases': '逐一假设格子属于哪个指南针，检查连通路径、方向配额和面积限制。只标记所有可行情况都要求的边。',
    'both-ways': '把同一条待定边分别设为墙和连接。两种假设都推出这里的同一个结果。',
    'cover-table': '从候选最少的格子开始，逐格合并可共存的区域轮廓，去掉重叠或违反形状条件的组合。只画所有保留组合都要求的边。',
    'strip-support': '逐行推进，记录哪些区域仍能跨过分界线、哪些已封闭。排除割断同一区域或违反线索的排列。剩下的排列都要求这些边。',
    'rose-paths': '每个区域都要连接两类符号各一个，且不同区域的路径不能共用格子。分别尝试连接和分隔，只保留所有可行路径都要求的边。',
    'compass-paths': '两个指南针能到达的格子不够分成两个指定大小的区域，因此它们必须相连。比较区域内可能的最短路径，给其他线索留出足够空间，只标记所有可行情况都要求的边。',
    'edge-links': '若 A 必然推出 B，则 B 不成立时 A 也不能成立。把这些推论串起来，排除导致矛盾的标记，并保留两种情况都成立的标记。',
    'tower-path': '塔的计数要求对角两格同区。绕过其余区域，找出连接这两格的所有路线必经的边。',
    'match-cases': '逐一检验能整除总格数的候选面积。所有未矛盾的情形都推出此边。',
    'region-cases': '分别封闭每个候选轮廓，推演周围的限制。所有可行情形的共同结果可以确定。',
    'junction-cases': '检查一个或两个相邻交点的全部边界组合。排除矛盾后，其余组合在此边上一致。',
    'difference-path': '沿差值线索逐个加减。所有路径都必须得到相同的面积差，而零不在其中，所以两端必须分开。',
    'difference-reach': '对每个可行的面积，只数能取该面积且连通的格子。每种情况都必须经过这条边。',
    'mingle-merge': '相邻两个局部区域若在此处隔开则会形成同形接触，违反相异规则，因此必须合并。',
    bricky: '砖墙规则禁止任一格点四面皆为边界：已有 3 条墙汇聚于此顶点，第 4 条边必须打通。',
    'bricky-size-sep': '结合砖墙与差色规则，当同点斜对格满足面积或边界约束时，必须斜向或侧向连通。',
    'bricky-loopy': '全盘仅允许两种面积且构环时，边界不可出现 3 度分叉，因此该顶点剩余边直接确定。',
    loopy: '环纹要求每个顶点处的边界数为偶数（0、2 或 4），此顶点的奇偶余数直接决定最后一条边。',
    'loopy-parity': '将闭环内外做黑白二染色后，同色区域不可直接跨环相邻，由此判定跨色边状态。',
    'loopy-corner': '利用凹角顶点的色块传递性质，斜对格颜色或边界关系在此被锁定。',
    'loopy-no-cross': '全局禁止“井字四交错”构型，因此这组斜对边界不能同时取成黑白交错状态。',
    'loopy-fence': '结合围栏数字与黑白色块分布，该格四邻的颜色分配只剩一种解，对应边界随之确定。',
    watchtower: '瞭望塔周围共触及的可见格块限制了可分割的区域数，极值情况下四边状态立即确定。',
    'watchtower-local': '枚举瞭望塔四周 4 格在不破坏交错条件下的局部划分，唯一可行的边界配置即此步推理。',
    'two-region-diagonal': '全局只有两块区域时，任何 2×2 田字都不可能出现双区域交替的棋盘格模式。',
    'two-region-boundary': '全局只有两块区域时，外框上的边界交替段数受全局拓扑限制，迫使该边确定。',
    'difference-domain': '根据差值边两端的合法面积域与奇偶关系推演（AC-3 域收缩），这条边唯一可行。',
    'nonboxy-cavity': '所有区域均不能为矩形，因此禁止把这处小凹坑（或孤立角落）切分封闭。',
    'rose-bridge': '断开此边会使该区域无法接触全套必需符号，它是保持符号可达的唯一桥边。',
    'rose-narrow-exit': '通过仅有窄口与外界相连的瓶颈时，各成员区域需分走各自符号出口，不能半途截断。',
    'solitude-owner': '独居格只能依附于唯一可到达且兼容的核心符号，通向它的必经路径得以确立。',
    'compass-axis-balance': "区域面积减去上下格数就是本行格数，减去左右格数就是本列格数。",
    'compass-solitude': "同一行或列的有效格子必须分给各符号。扣除其他区域的份额，检查剩余数量。",
    'material-budget': "比较两类玻璃的必需量和可用量，排除超额或不足的分配。",
    'calipers-owner': "所需宽高至少占用宽加高减一格，不能超过区域容量。",
    'calipers-span': "检查堵住出口后，剩余格数能否达到所需宽高。",
    'mismatch-census': "排除已用花纹。若剩余花纹恰好够用，每种花纹必须有归属。",
    'compass-complement': '罗盘给出了该方向的格数。用总面积减去它，轴线和其余格子的数量也就确定了。',
    'watchtower-owner': '瞭望塔周围必须出现指定数量的不同区域。检查各区域能到达的格子和必经边。',
    'area-budget': '这些必须分开的区域按最小面积计算，已经占满全盘。这组格子只能归入其中一个区域，而相邻格不能归入该区域，因此要画边界。',
    'size-full': '该区域已达到允许的最大面积，所有其余未定开口均须立墙封口。',
    'merge-conflict': '若打通此边并将两侧合并，新区域会立即触发面积、形状或邻居冲突，故此处必为边界。',
    'forced-exit': '该区域尚未满足最小面积需求，而此处已是其唯一能够继续扩展的出口。',
    'reach-exact': '将当前所有可达格全部算入也刚好等于所需下限，因此必经之格都必须并入本区。',
    'reach-bridge': '一旦断开此必经桥边，该区域能触及的总格数将低于最小面积下限，故必须连通。',
    'shape-place': '枚举此区域全部合法形状放置方案后，发现所有方案都在此边取得完全一致的结论。',
    'anchor-distance': '剩余格数只够沿最短路线到达指定方向的边框。跨过标记边会绕远，因此要画边界。',
    'balance-reach': '封住这里就无法凑齐平衡规则要求的材质格。',
    'mat-boxy-fill': '补齐同材质矩形内的空缺。',
    'mat-nonboxy-exit': '该材质分区不能是矩形，只能从这里延伸。',
    'poly-affinity-place': '所有符合拼块亲和力线索的摆法都要求这条边取相同状态。',
    'replicas-place': '按原方向放置已知复制体形状，所有摆法都确定了这条边。',
    'replicas-shift': '比较同号区域的所有可行平移，确定这条边。',
    'sectioned-full': '合并会使材质分区数超过上限。',
    'sectioned-reach': '封住这里就无法形成足够的材质分区。',
    'replicas-fuse': "同字母若分区，两个区域必定同形且等大，违反本题的相邻限制。连通这两个字母。",
    'sectioned-singles': "区块数已达到面积上限。同材质的两格相连会使区块数不足，因此要画边界。",
    'sectioned-budget': "每区需要的跨材质连接数至少是区块数减一。全盘不能只分一区，而两区刚好用尽全部跨材质连接，因此这些边都必须连通。",
    'quota-island': "扣除已知面积后，剩余格数刚好够满足余下的蚀刻定额。这组相连的蚀刻格必须单独成区。",
    'sectioned-cycle': "每条跨材质连接都不可缺少。此处连通会产生重复通路，或让该区占用过多连接，因此要分开。",
    'sectioned-sealed-full': '所需分区均已封闭，区域不能继续扩张。',
    'submatch-diff': '已封闭的分区形状不同，两区不能合并。',
    'submatch-full': '该分区与已封闭的样板同形，不能再扩张。',
    'submatch-place': '所有与样板同形的分区摆法都确定了这条边。',
    'meticulous-duplicate': '合并会重复已封闭区域的形状和材质图案。',
    'replicas-diff': '不同字母必须对应不同的复制体形状。若连通这两个线索，它们就会共用同一个区域，因此要画边界。',
    'replicas-match': '带有相同字母的复制体必须形状和朝向一致，由此封口或确定边界。',
    'calipers-bounds': '为满足卡尺标注的高宽比较关系（高/宽/等），排除会突破外接框上限的扩展边。',
    'anchor-reach': '切断此边会使区域无法触及锚点指定的外框或孔洞边，因此必须连通。',
    'balloon-edge': '热气球禁止区域触及指定边，相邻边上的目标边界格不可并入。',
    'balance-count': '当前某一材质数量已达平衡上限，不能再并入该材质的相邻格。',
    'sectioned-single': '分区数为 1 时每个区域只能含单一材质，不同材质之间必须画边界。',
    'affinity-full': '区域内指定材质的格数已达亲和数字，不可再并入同材质格。',
    'affinity-reach': '切断此边会使可达的指定材质格数不足以满足亲和数字，因此必须连通。',
    'poly-affinity-full': '区域内指定材质已匹配目标多格骨牌轮廓，不可再并入该材质格。',
    'etched-quota-full': '该区域蚀刻格数已达配额上限，不可再并入新的蚀刻格。',
    'etched-quota-reach': '切断此边会使可达蚀刻格数低于配额要求，因此必须连通。',
    'crossbridge-split': '交叉桥顶点周围的四条正交邻边必须全部保持为边界。',
    lookahead: '若假设此边取相反状态，单轮规则传播就会立刻导出明显矛盾，因此当前选择必然成立。',
    bifurcation: '假设此边取反并沿逻辑链推演，在较短步数内即触及僵局与矛盾，故原边必定成立。',
    'complete-search': '暂时没有找到下一步逻辑推导。这里按一个已验证的解演示，尚未证明其他解也必须这样走。',
  },
  en: {
    'fixed-wall': 'This border is printed directly on the board and cannot be crossed.',
    'bridge-join': 'A solid glass bridge permanently connects its two diagonal cells into the same region.',
    'marker-wall': 'An edge clue sits here, forcing this edge to stay a border.',
    'same-symbol': 'The active rules forbid joining these two cells into one region, so separate them with a border.',
    'one-symbol': 'Each region may hold only one clue symbol of this kind, forcing a border between the two.',
    'pocket-indivisible': 'Any region in this pocket must exceed half its size, so it cannot split into two valid regions and fills as one.',
    'pocket-exit': 'This single-exit pocket cannot hold a separate sub-region smaller than the required minimum, so its cells merge.',
    'pocket-count': 'Splitting across this edge would leave a pocket whose cell count cannot form valid regions.',
    'boxy-fill': 'Under Boxy, every region is a rectangle; three corners already belong together, so the fourth corner must join.',
    'boxy-unique-owner': 'Only one valid rectangular owner can cover this cell, forcing the path connecting them.',
    palisade: 'The Palisade clue fixes how many borders surround this cell, locking its adjacent edges.',
    compass: 'The Compass direction count caps how far this region can extend; edges beyond reach must close.',
    'compass-reach': 'To reach the required count in that Compass direction, the region must expand through this bridge edge.',
    'fence-comp': 'Matching rotated or reflected Fence shapes leaves only one valid edge configuration here.',
    'fence-deadend': 'Each cell has only one exit. Joining them would seal a two-cell region, but at least one of them needs a region of three or more cells. Draw a border between them.',
    'shape-bank-geom': 'No allowed shape in the bank permits a 2×2 block or straight run exceeding this span, forcing a border.',
    'mismatch-count': 'Smaller polyomino shapes are exhausted under Mismatch, so this component cannot seal off prematurely.',
    'mismatch-partition': 'No two or more unused shapes can fill this pocket exactly. Keep it in one piece.',
    'mismatch-cover': 'Discard placements that leave a cell uncovered or force a repeated shape. The remaining placements agree on this edge.',
    'match-cover': 'Every cell needs a copy of the same shape. Remove placements that block another copy to settle this edge.',
    'candidate-support': 'Regions must coincide or be disjoint.',
    'replicas-domain': 'Other replicas constrain the available shapes.',
    'match-feature': 'Every placement of the feature requires this join.',
    'match-twins': 'Slide, turn or reflect one half onto the other. Every pairing consistent with the known edges gives the same result here.',
    'region-options': 'Grow every connected outline that fits the clues. All surviving outlines agree on this edge.',
    'owner-quota': 'Count cells already reserved for each symbol against its area and compass limits. Compare the possible owners on either side.',
    'owner-cases': 'Try each possible Compass owner for a cell. Check whether it can reach the cell within its directional and area limits. Mark only edges forced in every surviving case.',
    'both-ways': 'Try a wall and a join at the same undecided edge. Both choices force this result elsewhere.',
    'cover-table': 'Start with a cell with few options. Combine its possible outlines with those for the next required cell. Drop overlaps and incompatible shapes. Keep only marks required in every remaining combination.',
    'strip-support': 'Sweep one row or column at a time. Track which pieces can still connect across the cut. Discard arrangements that strand a piece or break a clue. All remaining arrangements agree on these edges.',
    'rose-paths': 'Each region needs a path between the two symbol types. Different regions cannot share cells. Try joining and separating the cells, then keep the edges forced by every viable routing.',
    'compass-paths': 'There are too few reachable cells for two separate regions of the required size. Compare the possible shortest paths within their shared region, leaving room for the other clues. Mark only edges forced in every case.',
    'edge-links': 'If A forces B, ruling out B also rules out A. Combine these links to reject a conflicting mark or keep a consequence common to both cases.',
    'tower-path': 'The tower count puts the diagonal cells in one region. Avoid the other cells at the tower. Every path between the diagonal cells needs this edge.',
    'match-cases': 'Try each allowed common area that divides the board. Every surviving size forces this edge.',
    'region-cases': 'Seal each candidate outline in turn and follow its effects on nearby clues. Keep only conclusions shared by all surviving cases.',
    'junction-cases': 'Test all border patterns around one or two neighboring junctions. Every pattern that avoids contradiction gives this result.',
    'difference-path': 'Add or subtract each marked difference along the paths between these cells. The paths cannot agree on zero, so the cells must be separate.',
    'difference-reach': 'For each possible area, count connected cells that allow that size. Every feasible size needs the cells across this edge.',
    'mingle-merge': 'Leaving a border here would force two identical shapes to touch; Mingle requires merging them.',
    bricky: 'Bricky forbids four walls meeting at one vertex. With three walls present, the fourth edge must join.',
    'bricky-size-sep': 'Combining Bricky with Size Separation forces diagonally linked regions to connect safely.',
    'bricky-loopy': 'With only two allowed areas forming closed loops, vertices avoid 3-way junctions, fixing this edge.',
    loopy: 'Loopy requires an even number of walls at every vertex; parity forces the remaining edge.',
    'loopy-parity': 'Two-coloring loops inside vs outside determines whether adjacent cells share the same parity region.',
    'loopy-corner': 'At this concave corner, parity color propagates diagonally across the vertex to settle the edge.',
    'loopy-no-cross': 'Two-color checkerboard crossings at a vertex are forbidden, forcing this corner pair to align.',
    'loopy-fence': 'Matching the Fence border pattern against loop parity coloring leaves only one valid edge state.',
    watchtower: 'The Watchtower count around this vertex hits an extreme bound, directly forcing these edges.',
    'watchtower-local': 'Analyzing all valid 4-cell partitions around this Watchtower vertex eliminates impossible border patterns.',
    'two-region-diagonal': 'When only two global regions exist, no 2×2 block can form an alternating checkerboard.',
    'two-region-boundary': 'With only two global regions, frame perimeter connectivity restricts how borders cross the outside ring.',
    'difference-domain': 'Narrowing discrete area domains and parity across Difference clues resolves this edge.',
    'nonboxy-cavity': 'Under Non-Boxy, no region may be a rectangle; sealing this small pocket would trap a forbidden rectangle or 1–2 cell cavity.',
    'rose-bridge': 'This edge is a bridge required for the region to reach a missing Rose symbol.',
    'rose-narrow-exit': 'Through a narrow bottleneck, competing Rose components must claim separate exits without cutting each other off.',
    'solitude-owner': 'This cell can only belong to one reachable symbol owner under Solitude.',
    'compass-axis-balance': "Subtract the vertical and horizontal totals from the area to find the remaining row and column counts.",
    'compass-solitude': "Each active cell on the line belongs to one symbol. Subtract the other regions’ shares to bound this one.",
    'material-budget': "Compare required and available cells of each glass type. Reject assignments that exceed a quota or leave too few cells.",
    'calipers-owner': "The required width plus height minus one must fit the owner’s area limit.",
    'calipers-span': "Block the exit and check whether the remaining growth can reach the required span.",
    'mismatch-census': "Remove used patterns. If every remaining pattern is needed, each must have a possible holder.",
    'compass-complement': 'Subtract the directional count from the region size. The remaining cells, including the axis, must fill that quota.',
    'watchtower-owner': 'Count the distinct regions that can reach the tower. Each required region must have an affordable path to an incident cell.',
    'area-budget': 'The minimum sizes of regions that must stay separate already use every cell. This group fits only one of those regions. Its neighbor cannot belong to that region, so draw a border.',
    'size-full': 'This component already reached its exact maximum area, so all remaining open exits must close as borders.',
    'merge-conflict': 'Joining these two components would immediately violate area, shape, or neighbor rules, forcing a border.',
    'forced-exit': 'This region still needs more cells and has only one open exit left to grow through.',
    'reach-exact': 'The entire reachable envelope is just enough to satisfy the area lower bound, so all reachable bridges must join.',
    'reach-bridge': 'Closing this bridge edge would cut the reachable area below the required minimum size, so it must join.',
    'shape-place': 'Checking every legal polyomino placement shows all surviving layouts agree on this edge.',
    'anchor-distance': 'The region has just enough room to reach the required side by a shortest path. Crossing a marked edge would take a detour, so draw a border there.',
    'balance-reach': 'Blocking this edge leaves too few cells of the required material to balance the region.',
    'mat-boxy-fill': 'Fill the gaps inside the material rectangle.',
    'mat-nonboxy-exit': 'This section must extend through its only exit to avoid a rectangle.',
    'poly-affinity-place': 'Every fitting material shape agrees on this edge.',
    'replicas-place': 'Every placement of the known replica in its original orientation agrees on this edge.',
    'replicas-shift': 'All feasible translations between matching letters agree on this edge.',
    'sectioned-full': 'Merging would exceed the section limit.',
    'sectioned-reach': 'Blocking this edge leaves too few reachable material transitions.',
    'replicas-fuse': "Separate copies of the same letter would have equal shapes and areas. The neighboring-region rule forbids that, so join the letters.",
    'sectioned-singles': "The section count uses every available cell. Joining these two panes of one material would leave too few sections.",
    'sectioned-budget': "Each region needs at least one fewer material transition than its section count. One region cannot cover the board, and two use every transition. Join all marked pairs.",
    'quota-island': "The numbered regions leave just enough space for the remaining etched quotas. This connected group must form one all-etched region.",
    'sectioned-cycle': "The material transitions are all needed. This join would create a redundant connection or put too many transitions in one region. Keep the two groups separate.",
    'sectioned-sealed-full': 'All required sections are sealed, so the region cannot grow.',
    'submatch-diff': 'Sealed sections of different shapes cannot share a region.',
    'submatch-full': 'This section already matches the sealed template and cannot grow.',
    'submatch-place': 'Every section placement matching the template agrees on this edge.',
    'meticulous-duplicate': 'Merging would repeat a closed region’s shape and material pattern.',
    'replicas-diff': 'Different letters require different replica shapes. Joining the marked cells would put both letters in the same region, so draw a border.',
    'replicas-match': 'Matching replica letters must share the exact translated shape and orientation, sealing this region.',
    'calipers-bounds': 'Expanding across this edge would break the required Calipers height-vs-width comparison.',
    'anchor-reach': 'Closing this edge cuts off every route to the required frame side, so it must join.',
    'balloon-edge': 'Balloon forbids touching that frame side, so this edge to a forbidden border cell must close.',
    'balance-count': 'One glass material has reached the balance limit for this region, so adjacent cells of that material must stay out.',
    'sectioned-single': 'With section count 1, every region uses a single material, so different materials must be separated.',
    'affinity-full': 'This region already has its required count of the target material, so more cells of that material cannot join.',
    'affinity-reach': 'Closing this edge leaves too few reachable cells of the target material, so it must join.',
    'poly-affinity-full': 'The target material inside this region already matches its required polyomino shape.',
    'etched-quota-full': 'This region already contains the exact quota of etched cells, so no more etched cells may join.',
    'etched-quota-reach': 'Closing this edge leaves too few reachable etched cells to meet the quota, so it must join.',
    'crossbridge-split': 'All four orthogonal edges meeting at a crossbridge vertex must remain borders.',
    lookahead: 'Flipping this edge triggers an immediate contradiction within one propagation pass.',
    bifurcation: 'Assuming the opposite state leads a short hypothetical chain straight to contradiction.',
    'complete-search': 'No further deduction was found. This move follows one verified solution. Other solutions may differ.',
  },
  ko: {
    'fixed-wall': '처음부터 퍼즐에 주어진 경계선입니다.',
    'bridge-join': '유리 다리로 이어진 양쪽 칸은 자를 수 없어 항상 같은 구역에 속합니다.',
    'marker-wall': '변 위 단서 표식으로 인해 경계선이 고정됩니다.',
    'same-symbol': '같은 조건 칸끼리는 한 구역으로 합칠 수 없어 경계를 긋습니다.',
    'one-symbol': '한 구역에는 핵심 기호가 하나만 들어갈 수 있어 두 기호 사이를 나눕니다.',
    'pocket-indivisible': '이 주머니 속 어떤 구역도 주머니 절반보다 커야 하므로 둘 이상으로 나뉠 수 없어 전체가 하나로 채워집니다.',
    'pocket-exit': '유일한 출구를 가진 이 주머니는 최소 넓이 이하라 내부가 나뉠 수 없으므로 한 구역으로 합쳐집니다.',
    'pocket-count': '이 변을 잘못 막으면 고립된 빈칸 수가 가능한 구역 넓이 조건과 맞지 않게 됩니다.',
    'boxy-fill': '직사각형 규칙에서 세 귀퉁이가 같으면 안쪽 네 번째 칸도 반드시 연결되어야 합니다.',
    'boxy-unique-owner': '이 칸을 덮을 수 있는 직사각형 주인이 하나뿐이므로 연결 경로가 확정됩니다.',
    palisade: '울타리 숫자가 주변 경계선 개수를 정해주어 남은 변이 바로 결정됩니다.',
    compass: '나침반 방향 숫자가 최대 뻗어 나갈 범위를 제한하여 벗어나는 변을 막습니다.',
    'compass-reach': '나침반이 요구하는 방향 칸 수를 채우려면 이 필수 연결선을 지나야 합니다.',
    'fence-comp': '회전과 반사를 고려해 울타리 모양을 맞추면 이 변의 상태가 하나로 정해집니다.',
    'fence-deadend': '두 칸 모두 출구가 하나뿐입니다. 서로 이으면 두 칸짜리 구역이 닫히지만 적어도 한 칸은 세 칸 이상의 구역에 속해야 합니다. 두 칸 사이에 경계를 그으세요.',
    'shape-bank-geom': '도형 창고 전체가 공유하는 2×2 금지 또는 최대 직선 길이 제한에 따라 이 변이 경계선으로 확정됩니다.',
    'mismatch-count': '작은 모양들이 이미 쓰였기 때문에 이 구역은 더 작은 모양으로 닫을 수 없습니다.',
    'mismatch-partition': '남은 서로 다른 모양 둘 이상으로 이 공간을 채울 수 없어 한 구역으로 이어요.',
    'mismatch-cover': '다른 칸을 덮지 못하거나 모양이 겹치는 배치를 제외하면 이 변이 정해집니다.',
    'match-cover': '모든 칸을 같은 모양으로 덮어야 합니다. 다른 조각을 막는 배치를 빼면 이 변이 정해집니다.',
    'candidate-support': '영역은 같거나 겹치지 않아야 합니다.',
    'replicas-domain': '다른 복제가 후보 모양을 제한합니다.',
    'match-feature': '모든 특징 배치에서 연결됩니다.',
    'match-twins': '두 구역을 옮기거나 돌리거나 뒤집어 맞춰 보세요. 기존 경계와 맞는 모든 대응에서 이 변이 같습니다.',
    'region-options': '단서에 맞는 모든 연결된 윤곽에서 이 변의 상태가 같습니다.',
    'owner-quota': '각 기호에 속해야 하는 칸을 넓이와 나침반 한도에 반영한 뒤 양쪽의 가능한 주인을 비교합니다.',
    'owner-cases': '각 칸이 어느 나침반에 속할 수 있는지 하나씩 확인합니다. 방향별 개수와 넓이 제한 안에서 그 칸에 도달할 수 있는 경우만 남기고, 모든 경우에 공통인 변만 표시합니다.',
    'both-ways': '한 변을 막거나 이어 보아도 두 경우 모두 이 변의 결론이 같습니다.',
    'cover-table': '후보가 적은 칸부터 가능한 윤곽을 다음 칸의 후보와 조합합니다. 겹치거나 모양 조건을 어기는 경우를 빼고 남은 모든 조합에서 일치하는 변만 표시합니다.',
    'strip-support': '한 줄씩 진행하며 경계 너머로 연결할 조각을 기록합니다. 조각이 고립되거나 단서를 어기는 배치를 제외하면 이 변의 표시가 일치합니다.',
    'rose-paths': '각 구역은 두 종류의 기호를 연결해야 하며 서로 다른 구역의 경로는 칸을 공유할 수 없습니다. 잇거나 나누어 보고 모든 가능한 경로가 요구하는 변만 표시합니다.',
    'compass-paths': '두 나침반이 도달할 수 있는 칸이 부족해 필요한 넓이의 구역 두 개를 따로 만들 수 없습니다. 같은 구역 안에서 가능한 최단 경로를 비교하고 다른 단서에 필요한 공간을 남긴 뒤 모든 경우에 공통인 변만 표시합니다.',
    'edge-links': 'A이면 B일 때 B가 불가능하면 A도 불가능합니다. 이 관계를 이어 모순을 지우거나 두 경우의 공통 결과를 남깁니다.',
    'tower-path': '감시탑 수에 따라 대각선 두 칸은 같은 구역입니다. 다른 칸들을 피해 두 칸을 잇는 모든 경로가 이 변을 지납니다.',
    'match-cases': '전체 넓이의 약수인 후보를 각각 적용하면 남은 모든 경우에서 이 변이 정해집니다.',
    'region-cases': '각 윤곽을 닫고 주변 단서를 적용해 남은 모든 경우에 공통인 결론을 사용합니다.',
    'junction-cases': '인접한 꼭짓점 한두 곳의 경계 배치를 모두 비교합니다. 모순이 없는 모든 경우에서 결과가 같습니다.',
    'difference-path': '경로를 따라 넓이 차이를 더하거나 빼도 모든 경로에서 차이가 0이 될 수 없으므로 두 칸을 나눕니다.',
    'difference-reach': '가능한 넓이마다 그 넓이를 허용하는 연결된 칸을 세어 보면 모두 이 변 너머의 칸이 필요합니다.',
    'mingle-merge': '여기를 막으면 같은 모양 두 구역이 맞닿아 규칙에 어긋나므로 합쳐야 합니다.',
    bricky: '한 꼭짓점에 경계선 넷이 모일 수 없으므로 이미 벽 세 개가 모인 남은 변은 이어집니다.',
    'bricky-size-sep': '벽돌 규칙과 차이화 규칙이 결합해 대각선 칸들의 연결 여부가 정해집니다.',
    'bricky-loopy': '두 넓이 고리 조건에서는 삼거리 경계 분기가 금지되어 남은 변이 결정됩니다.',
    loopy: '고리 규칙상 꼭짓점마다 경계선 수가 짝수여야 하므로 남은 변이 결정됩니다.',
    'loopy-parity': '고리 안팎을 흑백으로 칠하면 같은 색끼리만 인접할 수 있어 이 변이 정해집니다.',
    'loopy-corner': '오목 모서리 꼭짓점을 따라 대각선 색칠 정보가 전달되어 변이 결정됩니다.',
    'loopy-no-cross': '네 갈래 흑백 교차 배치는 불가능하므로 모서리 쌍이 정렬됩니다.',
    'loopy-fence': '울타리 변 패턴과 고리 홀짝 색칠을 비교하면 가능한 경우가 하나뿐입니다.',
    watchtower: '감시탑이 바라보는 구역 수가 극값에 도달해 인접 변이 즉시 결정됩니다.',
    'watchtower-local': '감시탑 주변 4칸의 가능한 분할을 확인하면 이 배치가 유일하게 가능합니다.',
    'two-region-diagonal': '전체가 두 구역뿐일 때 2×2 격자 교차(체크무늬)는 만들 수 없습니다.',
    'two-region-boundary': '전체가 두 구역뿐일 때 바깥 테두리 구간 연결 제약으로 이 변이 정해집니다.',
    'difference-domain': '차이 단서로 가능한 넓이 집합과 홀짝 조건을 좁히면 이 변이 확정됩니다.',
    'nonboxy-cavity': '모든 구역이 직사각형이면 안 되므로 작은 틈이나 1~2칸 모서리를 막아 고립시킬 수 없습니다.',
    'rose-bridge': '이 변을 막으면 필요한 기호 칸에 닿을 수 없으므로 반드시 이어져야 하는 다리입니다.',
    'rose-narrow-exit': '좁은 병목 출구마다 각 기호 구역이 나누어 빠져나가야 합니다.',
    'solitude-owner': '독거 칸이 도달하여 속할 수 있는 기호 주인이 단 하나뿐입니다.',
    'compass-axis-balance': "넓이에서 상하와 좌우의 합을 각각 빼면 행과 열의 칸 수가 정해집니다.",
    'compass-solitude': "같은 줄에서 다른 기호의 몫을 빼면 이 구역에 배정할 수 있는 칸 수가 정해집니다.",
    'material-budget': "두 유리 종류별로 필요한 칸 수와 가능한 칸 수를 비교하세요.",
    'calipers-owner': "필요한 너비와 높이의 합에서 1을 뺀 값이 구역의 최대 넓이 이하여야 합니다.",
    'calipers-span': "출구를 막고 남은 칸으로 필요한 길이에 도달할 수 있는지 확인하세요.",
    'mismatch-census': "사용한 무늬를 제외하세요. 남은 무늬가 모두 필요하면 각각 들어갈 구역이 있어야 합니다.",
    'compass-complement': '구역 넓이에서 해당 방향의 칸 수를 빼면 축을 포함한 나머지 칸 수가 정해집니다.',
    'watchtower-owner': '망루에 닿는 서로 다른 구역 수를 맞추세요. 각 필수 구역에는 넓이 안에서 닿을 수 있는 경로가 필요합니다.',
    'area-budget': '서로 분리해야 하는 구역의 최소 넓이를 더하면 모든 칸이 채워집니다. 이 칸 묶음이 들어갈 수 있는 구역은 하나뿐이고 이웃 칸은 그 구역에 들어갈 수 없으므로 경계를 그으세요.',
    'size-full': '이미 최대 넓이를 채웠으므로 열려 있는 나머지 변은 모두 경계선으로 닫힙니다.',
    'merge-conflict': '양쪽을 합치면 넓이·모양·인접 규칙에 즉시 위배되므로 경계선이 됩니다.',
    'forced-exit': '더 커져야 하는 구역에 남은 확장 출구가 이 한 곳뿐입니다.',
    'reach-exact': '도달 가능한 모든 칸을 다 합쳐야 하한 넓이를 채우므로 전부를 포함해야 합니다.',
    'reach-bridge': '이 다리 변을 막으면 도달 가능한 넓이가 최소 필요 넓이보다 줄어들므로 반드시 이어져야 합니다.',
    'shape-place': '가능한 모든 모양 배치를 놓아 보아도 이 변의 결론이 모두 일치합니다.',
    'anchor-distance': '남은 칸으로는 지정된 테두리까지 최단 경로로만 갈 수 있습니다. 표시된 변을 지나면 돌아가야 하므로 그곳에 경계를 그으세요.',
    'balance-reach': '여기를 막으면 균형에 필요한 재질 칸이 부족합니다.',
    'mat-boxy-fill': '같은 재질의 직사각형 안을 채웁니다.',
    'mat-nonboxy-exit': '직사각형을 피하려면 유일한 출구로 늘려야 합니다.',
    'poly-affinity-place': '가능한 모든 재질 도형 배치에서 이 변의 상태가 같습니다.',
    'replicas-place': '방향을 유지한 모든 복제 배치에서 이 변의 상태가 같습니다.',
    'replicas-shift': '같은 기호 사이의 모든 가능한 평행 이동에서 이 변의 상태가 같습니다.',
    'sectioned-full': '합치면 재질 구획 수가 상한을 넘습니다.',
    'sectioned-reach': '여기를 막으면 필요한 재질 구획을 만들 수 없습니다.',
    'replicas-fuse': "같은 글자를 나누면 모양과 넓이가 같은 구역이 맞닿아 조건을 어깁니다. 두 칸을 이으세요.",
    'sectioned-singles': "조각 수가 최대 넓이와 같습니다. 같은 재질 두 칸을 이으면 조각 수가 부족해지므로 경계를 그으세요.",
    'sectioned-budget': "각 구역에는 조각 수보다 하나 적은 만큼의 재질 간 연결이 필요합니다. 한 구역으로는 불가능하고 두 구역이면 연결이 모두 필요합니다. 표시한 칸을 이으세요.",
    'quota-island': "숫자 구역을 빼면 남은 칸이 식각 할당량과 정확히 같습니다. 이 식각 묶음은 따로 한 구역이 됩니다.",
    'sectioned-cycle': "재질 사이의 연결이 모두 필요합니다. 여기서 이으면 길이 중복되거나 한 구역에 연결이 너무 많아지므로 분리하세요.",
    'sectioned-sealed-full': '필요한 구획이 모두 닫혀 더 늘릴 수 없습니다.',
    'submatch-diff': '닫힌 구획의 모양이 달라 합칠 수 없습니다.',
    'submatch-full': '닫힌 구획의 모양과 일치하므로 더 늘릴 수 없습니다.',
    'submatch-place': '본보기와 일치하는 모든 구획 배치에서 이 변의 상태가 같습니다.',
    'meticulous-duplicate': '합치면 닫힌 구역의 모양과 재질 무늬가 반복됩니다.',
    'replicas-diff': '서로 다른 문자는 서로 다른 복제 모양을 나타냅니다. 두 칸을 이으면 두 문자가 같은 구역에 들어가므로 경계를 그으세요.',
    'replicas-match': '같은 레플리카 기호는 같은 모양과 방향이어야 하므로 이 변을 막습니다.',
    'calipers-bounds': '이 변을 이으면 캘리퍼스의 가로·세로 비교 조건을 위반합니다.',
    'anchor-reach': '이 변을 막으면 지정된 테두리에 도달할 수 없으므로 반드시 이어져야 합니다.',
    'balloon-edge': '풍선이 금지하는 테두리 칸과는 이어질 수 없습니다.',
    'balance-count': '한쪽 재질 수가 이미 균형 한도에 도달해 해당 재질 칸을 더 들일 수 없습니다.',
    'sectioned-single': '구역 분할 수가 1일 때는 다른 재질 사이를 모두 경계로 나누어야 합니다.',
    'affinity-full': '지정된 재질 칸 수가 이미 목표에 도달했습니다.',
    'affinity-reach': '이 변을 막으면 필요한 재질 칸 수를 채울 수 없으므로 반드시 이어집니다.',
    'poly-affinity-full': '지정된 재질 도형이 이미 완성되어 더 들일 수 없습니다.',
    'etched-quota-full': '구역의 식각 유리 칸 수가 이미 목표에 도달했습니다.',
    'etched-quota-reach': '이 변을 막으면 목표 식각 유리 칸 수를 채울 수 없으므로 반드시 이어집니다.',
    'crossbridge-split': '교차 다리 꼭짓점의 네 직교 변은 모두 경계여야 합니다.',
    lookahead: '반대로 놓아 보면 한 단계 만에 규칙 모순이 발생해 현재 선택이 확정됩니다.',
    bifurcation: '반대로 가정해 짧게 따라가면 모순에 부딪히므로 원래 값이 참입니다.',
    'complete-search': '다음 추론을 찾지 못해 검증된 풀이 하나를 따릅니다. 다른 풀이에서는 이 선택이 달라질 수 있습니다.',
  },
};

function formatCoord(g: Grid, cell: number): string {
  const [x, y] = cellXY(g, cell);
  return `R${y + 1}C${x + 1}`;
}

function summarizeChanges(
  lang: WalkthroughLang,
  g: Grid,
  changes: WalkthroughEdgeChange[],
): { actionLabel: string; coordsText: string } {
  let walls = 0;
  let joins = 0;
  const coords: string[] = [];
  for (const ch of changes) {
    if (ch.value === WALL) walls++;
    else joins++;
    coords.push(edgePairText(g, ch.edge));
  }
  // For mixed steps, say which coordinates belong to each action.
  const coordsText = walls && joins
    ? changes.map((ch, i) => edgeActionText(lang, ch) + ' ' + coords[i]).join(', ')
    : coords.join(', ');

  if (lang === 'zh') {
    const parts: string[] = [];
    if (walls) parts.push(`画边界 ×${walls}`);
    if (joins) parts.push(`连成同区 ×${joins}`);
    return { actionLabel: parts.join('、'), coordsText };
  }
  if (lang === 'ko') {
    const parts: string[] = [];
    if (walls) parts.push(`경계선 ${walls}개`);
    if (joins) parts.push(`연결 ${joins}개`);
    return { actionLabel: parts.join(' · '), coordsText };
  }
  const parts: string[] = [];
  if (walls) parts.push(`Draw ${walls} ${walls === 1 ? 'border' : 'borders'}`);
  if (joins) parts.push(`Join ${joins} ${joins === 1 ? 'edge' : 'edges'}`);
  return { actionLabel: parts.join(' & '), coordsText };
}

const RULE_LABELS: Record<WalkthroughLang, Record<string, string>> = {
  zh: {
    core: '基础面积与形状规则',
    rose: '玫瑰窗规则',
    solitude: '独居规则',
    boxy: '方块矩形规则',
    nonBoxy: '非方块规则',
    inequality: '大小不等号规则',
    difference: '面积差值规则',
    mingle: '相邻异形（混合）规则',
    match: '全盘同形规则',
    mismatch: '全盘异形规则',
    palisade: '围栏数字规则',
    bricky: '砖墙禁四壁规则',
    loopy: '环纹偶度规则',
    watchtower: '瞭望塔计数规则',
    fenceShape: '旋转栅栏规则',
    compass: '罗盘计数规则',
    replicas: '复制体（DLC）规则',
    calipers: '卡尺（DLC）规则',
    anchor: '锚点（DLC）规则',
    balloon: '热气球（DLC）规则',
    balance: '平衡（DLC）规则',
    sectioned: '分区（DLC）规则',
    submatch: '子区匹配（DLC）规则',
    areaAffinity: '区域亲和力（DLC）规则',
    polyominoAffinity: '拼块亲和力（DLC）规则',
    etchedPrecision: '蚀刻精确值（DLC）规则',
    meticulous: '细致（DLC）规则',
    crossbridge: '交叉桥（DLC）规则',
    etchedBoxy: '蚀刻方块（DLC）规则',
    etchedNonBoxy: '蚀刻非方块（DLC）规则',
    'two-region': '全局双区域拓扑规则',
    'conflict-edge': '强制连边/画界冲突',
    verify: '终盘规则校验不通过',
    rule: '规则传播矛盾',
  },
  en: {
    core: 'Core area & shape rules',
    rose: 'Rose Window rules',
    solitude: 'Solitude rules',
    boxy: 'Boxy rectangle rules',
    nonBoxy: 'Non-Boxy rules',
    inequality: 'Inequality rules',
    difference: 'Difference rules',
    mingle: 'Mingle Shape rules',
    match: 'Match rules',
    mismatch: 'Mismatch rules',
    palisade: 'Palisade rules',
    bricky: 'Bricky 4-wall rule',
    loopy: 'Loopy vertex parity rule',
    watchtower: 'Watchtower count rules',
    fenceShape: 'Fence Shape rules',
    compass: 'Compass count rules',
    replicas: 'Replicas (DLC) rules',
    calipers: 'Calipers (DLC) rules',
    anchor: 'Anchor (DLC) rules',
    balloon: 'Balloon (DLC) rules',
    balance: 'Balance (DLC) rules',
    sectioned: 'Sectioned (DLC) rules',
    submatch: 'Submatch (DLC) rules',
    areaAffinity: 'Area Affinity (DLC) rules',
    polyominoAffinity: 'Polyomino Affinity (DLC) rules',
    etchedPrecision: 'Etched Precision (DLC) rules',
    meticulous: 'Meticulous (DLC) rules',
    crossbridge: 'Crossbridges (DLC) rules',
    etchedBoxy: 'Etched Boxy (DLC) rules',
    etchedNonBoxy: 'Etched Non-Boxy (DLC) rules',
    'two-region': 'Two-region topology rule',
    'conflict-edge': 'Forced edge contradiction',
    verify: 'Final solution verification failure',
    rule: 'Rule propagation contradiction',
  },
  ko: {
    core: '기본 넓이·도형 규칙',
    rose: '장미창 규칙',
    solitude: '유일 기호 규칙',
    boxy: '사각틀 규칙',
    nonBoxy: '비직사각형 규칙',
    inequality: '부등호 크기 규칙',
    difference: '넓이 차이 규칙',
    mingle: '어우러진 모양 규칙',
    match: '전체 일치 규칙',
    mismatch: '전체 불일치 규칙',
    palisade: '울타리 숫자 규칙',
    bricky: '네 갈래 벽 금지 규칙',
    loopy: '고리 꼭짓점 짝수 규칙',
    watchtower: '감시탑 개수 규칙',
    fenceShape: '울타리 회전 규칙',
    compass: '나침반 방향 규칙',
    replicas: '레플리카 (DLC) 규칙',
    calipers: '캘리퍼스 (DLC) 규칙',
    anchor: '닻 (DLC) 규칙',
    balloon: '풍선 (DLC) 규칙',
    balance: '균형 (DLC) 규칙',
    sectioned: '구역 분할 (DLC) 규칙',
    submatch: '동형 구역 (DLC) 규칙',
    areaAffinity: '재질 넓이 (DLC) 규칙',
    polyominoAffinity: '재질 도형 (DLC) 규칙',
    etchedPrecision: '식각 정밀 (DLC) 규칙',
    meticulous: '세심함 (DLC) 규칙',
    crossbridge: '교차 다리 (DLC) 규칙',
    etchedBoxy: '식각 사각틀 (DLC) 규칙',
    etchedNonBoxy: '식각 사각틀 금지 (DLC) 규칙',
    'two-region': '두 구역 연결 규칙',
    'conflict-edge': '모순된 변 충돌',
    verify: '최종 규칙 검증 실패',
    rule: '규칙 전파 모순',
  },
};

function edgePairText(g: Grid, edge: number): string {
  return `${formatCoord(g, g.edgeA[edge])}–${formatCoord(g, g.edgeB[edge])}`;
}

function edgeActionText(lang: WalkthroughLang, ch: { value: EdgeValue }): string {
  if (lang === 'zh') return ch.value === WALL ? '画边界' : '连成同区';
  if (lang === 'ko') return ch.value === WALL ? '경계선 긋기' : '같은 구역으로 연결';
  return ch.value === WALL ? 'border' : 'join';
}

export function explainContradictionChain(
  chain: ContradictionChain,
  _puzzle: Puzzle,
  g: Grid,
  lang: WalkthroughLang,
): ContradictionChainExplanation {
  const names = TECHNIQUE_NAMES[lang];
  const ruleNames = RULE_LABELS[lang];
  const assumePair = edgePairText(g, chain.assumption.edge);
  const conclPair = edgePairText(g, chain.conclusion.edge);
  const conflictTarget = chain.clueCell !== undefined ? formatCoord(g, chain.clueCell)
    : chain.conflictEdges.map(fe => edgePairText(g, fe.edge)).join(', ');
  const conflictLabel = ruleNames[chain.conflictRule] ?? names[chain.conflictRule] ?? chain.conflictRule;

  const assumptionText =
    lang === 'zh'
      ? `假设 ${assumePair} 取「${edgeActionText(lang, chain.assumption)}」`
      : lang === 'ko'
        ? `가정: ${assumePair} 변을 '${edgeActionText(lang, chain.assumption)}'로 두기`
        : `Assume ${assumePair} is a ${edgeActionText(lang, chain.assumption)}`;

  const subSteps = chain.steps.map((s) => {
    const tName = names[s.technique] ?? s.technique;
    const { actionLabel, coordsText } = summarizeChanges(lang, g, s.deducedEdges);
    const detail =
      lang === 'zh'
        ? `${tName}：${actionLabel}（${coordsText}）`
        : lang === 'ko'
          ? `${tName}: ${actionLabel} (${coordsText})`
          : `${tName}: ${actionLabel} at ${coordsText}`;
    return { title: tName, detail: s.note ? detail + ' · ' + s.note[lang] : detail };
  });

  let conflictText =
    lang === 'zh'
      ? `矛盾：在 ${conflictTarget} 处违反了「${conflictLabel}」`
      : lang === 'ko'
        ? `모순: ${conflictTarget} 부근에서 '${conflictLabel}'에 위배됨`
        : `Contradiction: violates ${conflictLabel} around ${conflictTarget}`;
  if (chain.linkedSides) {
    const [a, b] = chain.linkedSides.map(c => formatCoord(g, c));
    conflictText = lang === 'zh'
      ? `${a} 和 ${b} 已连成同一区域。因此 ${conflictTarget} 朝向它们的两边必须同时有墙或同时连通。但该格的旋转栅栏无论怎样转，这两边总是一边有墙、一边连通。`
      : lang === 'ko'
        ? `${a}와 ${b}는 같은 구역입니다. 따라서 ${conflictTarget}에서 두 칸을 향한 변은 모두 벽이거나 모두 열려야 합니다. 하지만 울타리를 어떻게 돌려도 둘 중 한 변만 벽입니다.`
        : `${a} and ${b} now belong to the same region. At ${conflictTarget}, the sides facing them must both be walls or both be open. Every rotation of this fence puts a wall on exactly one of those sides.`;
  } else if (chain.clueCell !== undefined && chain.conflictRule === 'fenceShape') {
    conflictText = lang === 'zh' ? `${conflictTarget} 的栅栏没有任何旋转方向能同时满足现有边界和区域限制。`
      : lang === 'ko' ? `${conflictTarget}의 울타리를 어떻게 돌려도 경계와 구역 조건을 동시에 만족할 수 없습니다.`
      : `No rotation of the fence at ${conflictTarget} fits the borders and region constraints.`;
  } else if (!conflictTarget) {
    conflictText = lang === 'zh' ? `继续推导将无法满足「${conflictLabel}」。`
      : lang === 'ko' ? `이 가정에서는 ${conflictLabel} 조건을 만족할 수 없습니다.`
      : `The resulting regions cannot satisfy ${conflictLabel}.`;
  }

  if (chain.conflictNote && !chain.linkedSides) conflictText = chain.conflictNote[lang];
  if (chain.clash) {
    const [x, y] = chain.clash.map(d => (names[d.technique] ?? d.technique) +
      (d.source === undefined ? '' : ' (' + formatCoord(g, d.source) + ')') + ' → ' + edgeActionText(lang, d));
    conflictText = { en: `Conflicting requirements at ${conflictTarget}. ${x} / ${y}.`,
      zh: `${conflictTarget} 出现冲突。${x} / ${y}。`, ko: `${conflictTarget}에서 충돌합니다. ${x} / ${y}.` }[lang];
  }
  const conclusionText =
    lang === 'zh'
      ? `结论：原假设不成立，因此 ${conclPair} 必须「${edgeActionText(lang, chain.conclusion)}」`
      : lang === 'ko'
        ? `결론: 가정이 모순이므로 ${conclPair} 변은 반드시 '${edgeActionText(lang, chain.conclusion)}'여야 합니다`
        : `Conclusion: assumption fails, so ${conclPair} must be a ${edgeActionText(lang, chain.conclusion)}`;

  return { assumptionText, subSteps, conflictText, conclusionText };
}

// Recognise a short alternate route using only the visible marks. A fence
// with three walls can end that route but cannot carry it any farther.
function explainShortExit(state: State, puzzle: Puzzle, anchor: number, edge: number) {
  const g = state.grid;
  const range = puzzle.clues.find(c => c.type === 'range');
  if (!range?.min || range.min <= 3 || !range.max || state.comp(anchor).cells.length !== 1 ||
      !g.adjEdge[anchor].includes(edge)) return;
  const excluded = state.comp(otherCell(g, edge, anchor));
  const alternatives = g.adj[anchor].filter((_, i) => g.adjEdge[anchor][i] !== edge &&
    state.edge[g.adjEdge[anchor][i]] === UNKNOWN);
  if (alternatives.length !== 1) return;
  const via = alternatives[0];
  if (state.comp(via).cells.length !== 1) return;
  let tip: number | undefined, large: number | undefined;
  for (const n of g.adj[via]) {
    if (n === anchor || state.comp(n) === excluded || state.edge[edgeBetween(g, via, n)] === WALL) continue;
    const size = state.comp(n).cells.length;
    if (size + 2 > range.max && large === undefined) large = size;
    else if (size === 1 && tip === undefined && puzzle.clues.some(c =>
      c.type === 'fenceShape' && c.cell === n && popcount4(c.sides) === 3)) tip = n;
    else return;
  }
  if (tip !== undefined && large !== undefined) return { via, tip, min: range.min, max: range.max, large };
}

function outlineReason(step: WalkthroughStep, g: Grid, lang: WalkthroughLang) {
  const { anchor, count } = step.outline!;
  const a = formatCoord(g, anchor);
  if (step.shortExit) {
    const { via, tip, min, max, large } = step.shortExit;
    const b = formatCoord(g, via), c = formatCoord(g, tip);
    return {
      zh: `若此处画分界线，${a} 只能走向 ${b}。接入旁边的 ${large} 格区域会超过 ${max} 格，而 ${c} 的三边围栏只能作为终点。最多 3 格，不足 ${min} 格，因此此处必须连通。`,
      en: `With a wall here, ${a} could only extend through ${b}. Joining the adjacent ${large}-cell group would exceed ${max}. The three-sided fence at ${c} ends the path at 3 cells, short of ${min}. Join here.`,
      ko: `여기를 막으면 ${a}에서 ${b}로만 나갈 수 있습니다. 옆의 ${large}칸 영역과 합치면 ${max}칸을 넘고, ${c}의 세 면 울타리에서 길이 끝나면 최대 3칸으로 최소 ${min}칸에 못 미칩니다. 여기를 이으세요.`,
    }[lang];
  }
  const wall = step.deducedEdges.every(ch => ch.value === WALL);
  const join = step.deducedEdges.every(ch => ch.value === JOIN);
  if (wall || join) {
    const why = wall ? {
      zh: '每条标记边都只有一侧属于这个区域，因此要画边界。',
      en: 'Each marked edge has one endpoint inside the region and the other outside. Draw a border there.',
      ko: '표시한 각 변의 한쪽만 이 구역에 포함되므로 그 사이에 경계를 그으세요.',
    } : {
      zh: '每条标记边两侧的格子都属于这个区域，因此要连通。',
      en: 'Both cells at each marked edge belong to the region. Join them.',
      ko: '표시한 변 양쪽의 칸이 모두 이 구역에 속하므로 이으세요.',
    };
    const start = {
      zh: `从 ${a} 出发，检查了全部 ${count} 种候选轮廓。`,
      en: `${count === 1 ? 'Only one candidate outline contains' : 'All ' + count + ' candidate outlines contain'} ${a}. `,
      ko: `${a}을 포함하는 후보 윤곽 ${count}개를 모두 확인했습니다. `,
    };
    return start[lang] + why[lang];
  }
  return {
    zh: `从 ${a} 出发，符合条件的连通轮廓有 ${count} 种。它们在标出的边上结论一致。`,
    en: `Starting at ${a}, the number of possible connected outlines is ${count}. They agree on the marked edges.`,
    ko: `${a}에서 시작하는 가능한 연결 윤곽은 ${count}개입니다. 모두 표시된 변에서 같은 결론을 냅니다.`,
  }[lang];
}

function fenceReason(step: WalkthroughStep, puzzle: Puzzle, g: Grid, lang: WalkthroughLang) {
  if (step.deducedEdges.length !== 1 || step.deducedEdges[0].value !== WALL) return;
  const { edge } = step.deducedEdges[0];
  for (const cell of [g.edgeA[edge], g.edgeB[edge]]) {
    const clue = puzzle.clues.find(c => c.type === 'fenceShape' && c.cell === cell);
    if (clue?.type !== 'fenceShape' || popcount4(clue.sides) !== 2) continue;
    const joined = g.adj[cell].filter((_, i) => step.beforeEdges[g.adjEdge[cell][i]] === JOIN);
    if (joined.length !== 2) continue;
    const [a, b, c] = [cell, ...joined].map(n => formatCoord(g, n));
    return {
      zh: `${a} 的围栏只允许两面连通。它已连到 ${b} 和 ${c}，因此此处必须画分界线。`,
      en: `The fence at ${a} allows exactly two open sides. It already joins ${b} and ${c}, so this edge must be a wall.`,
      ko: `${a}의 울타리는 두 면만 열립니다. 이미 ${b}, ${c}와 연결되어 있으므로 여기를 막아야 합니다.`,
    }[lang];
  }
}

function directionalReason(step: WalkthroughStep, lang: WalkthroughLang): string | undefined {
  if (!step.deducedEdges.length) return;
  const wall = step.deducedEdges.every(ch => ch.value === WALL);
  const join = step.deducedEdges.every(ch => ch.value === JOIN);
  if (step.technique === 'affinity-reach' && wall) return {
    en: 'These panes can supply only one remaining material count. Joining the neighboring group would prevent them from reaching that region.',
    zh: '这些格子只能分给一个尚未满足的材料数字。若与邻组相连，就无法归入该区，因此要画边界。',
    ko: '이 칸들을 받을 수 있는 재질 단서는 하나뿐입니다. 옆 묶음과 이으면 그 구역에 들어갈 수 없으니 경계를 그으세요.',
  }[lang];
  if (step.technique === 'calipers-bounds' && join) return {
    en: 'A border here would cut off a row or column needed for the required height or width. Keep the route open.',
    zh: '在这里画边界会挡住达到所需高度或宽度的必经通路。连通这条边。',
    ko: '여기를 막으면 필요한 높이나 너비를 채울 행이나 열에 닿을 수 없습니다. 이 길을 이으세요.',
  }[lang];
  if (step.technique === 'calipers-bounds' && !wall) return {
    en: 'Keep enough rows and columns reachable for the indicated proportions.',
    zh: '为满足卡尺要求，必须保留足够的可达行数和列数。',
    ko: '캘리퍼스 조건을 만족하도록 필요한 행과 열을 남겨 두세요.',
  }[lang];
}

export function explainWalkthroughStep(
  step: WalkthroughStep,
  puzzle: Puzzle,
  g: Grid,
  lang: WalkthroughLang,
): WalkthroughExplanation {
  const names = TECHNIQUE_NAMES[lang];
  const reasons = TECHNIQUE_REASONS[lang];
  const fence = step.technique === 'palisade' && step.lessonId === 'fenceRotate';
  const solitudeBridge = step.technique === 'rose-bridge' && step.lessonId === 'solitudeEmpty';
  const title = solitudeBridge ? {
    en: 'Only route to a clue', zh: '通往线索的唯一路径', ko: '단서로 가는 유일한 경로',
  }[lang] : names[fence ? 'fence-comp' : step.technique] ?? step.technique;
  const reason = solitudeBridge ? {
    en: 'Each region needs exactly one clue. A border here would leave a group of cells unable to reach any clue, so join across this edge.',
    zh: '每个区域必须恰好包含一个线索。在这里画边界会使一组格子无法到达任何线索，因此要连通两侧。',
    ko: '각 구역에는 단서가 정확히 하나 있어야 합니다. 여기에 경계를 그으면 단서에 닿을 수 없는 칸들이 생기므로 양쪽을 이으세요.',
  }[lang] : step.matchEvidence ? explainMatch(step.matchEvidence, g, lang)
    : step.note ? (fence && fenceReason(step, puzzle, g, lang)) || step.note[lang]
    : step.outline ? outlineReason(step, g, lang)
    : fence ? fenceReason(step, puzzle, g, lang) ?? reasons['fence-comp']
    : directionalReason(step, lang) ?? reasons[step.technique] ?? '';
  const intro = step.index === 0 && puzzle.clues.some(c => c.type === 'match') ? matchIntro(puzzle, g, lang) + '\n' : '';
  const { actionLabel, coordsText } = summarizeChanges(lang, g, step.deducedEdges);

  if (step.contradictionChain) {
    const ce = explainContradictionChain(step.contradictionChain, puzzle, g, lang);
    ce.assumptionText = intro + ce.assumptionText;
    const chainSummary = [
      ce.assumptionText,
      ...ce.subSteps.map((s, idx) => `${idx + 1}. ${s.detail}`),
      ce.conflictText,
      ce.conclusionText,
    ].join(' → ');
    return {
      title,
      actionLabel,
      summary: chainSummary,
      lessonId: step.lessonId,
      chainExplanation: ce,
    };
  }

  const inside = step.internalJoins?.map(e => edgePairText(g, e)).join(', ');
  const closure = !inside ? '' : {
    en: ' Both sides of ' + inside + ' now belong to the same region, so ' + (step.internalJoins?.length === 1 ? 'this edge also opens.' : 'these edges also open.'),
    zh: ' ' + inside + ' 两侧已连成同一区域，因此也必须连通。',
    ko: ' ' + inside + ' 양쪽이 같은 구역에 속하므로 이 변도 연결됩니다.',
  }[lang];
  const locationHint =
    step.focusVertices.length > 0
      ? lang === 'zh'
        ? `顶点 (${step.focusVertices[0].x}, ${step.focusVertices[0].y})｜`
        : lang === 'ko'
          ? `꼭짓점 (${step.focusVertices[0].x}, ${step.focusVertices[0].y}) · `
          : `Vertex (${step.focusVertices[0].x}, ${step.focusVertices[0].y}) · `
      : '';

  const summary =
    lang === 'zh'
      ? `${locationHint}${reason}${closure} 位置：${coordsText}。`
      : lang === 'ko'
        ? `${locationHint}${reason}${closure} 위치: ${coordsText}.`
        : `${locationHint}${reason}${closure} Target: ${coordsText}.`;

  return {
    title,
    actionLabel,
    summary: intro + summary,
    lessonId: step.lessonId,
  };
}
