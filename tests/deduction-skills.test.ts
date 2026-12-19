import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createEngine, initialState, propagate, type Step } from '../src/engine/engine.ts';
import { edgeBetween } from '../src/engine/grid.ts';
import {
  SKILL_WEIGHT,
  TECHNIQUE_LABELS,
  allDeductions,
  difficultyScore,
  starsFor,
  solveLogically,
} from '../src/engine/logical.ts';
import type { Deduction } from '../src/engine/rules/rule.ts';
import { shapeFromName } from '../src/engine/shape.ts';
import { JOIN, WALL } from '../src/engine/state.ts';
import type { Puzzle } from '../src/engine/types.ts';

function collectDirect(
  puzzle: Puzzle,
  setup?: (state: NonNullable<ReturnType<typeof initialState>>, g: ReturnType<typeof createEngine>['grid']) => void,
): { ds: Deduction[]; initTechs: Set<string>; propTechs: Set<string> } {
  const engine = createEngine(puzzle);
  const initSteps: Step[] = [];
  const state = initialState(engine, { propagate: false, stepwise: true, steps: initSteps });
  assert.ok(state);
  setup?.(state, engine.grid);
  const ds: Deduction[] = [];
  for (const r of engine.rules) {
    assert.equal(r.propagate(state, ds), true);
  }
  const initTechs = new Set(initSteps.flatMap((s) => Object.keys(s.techniques)));
  const propTechs = new Set(ds.map((d) => d.technique));
  return { ds, initTechs, propTechs };
}

test('TwoRegionRule enforces two-region-diagonal and two-region-boundary', () => {
  // 4x4 grid partitioned into two regions (7 + 9 = 16): set 5!=6 and 5!=9 on interior 2x2 (5,6,9,10)
  // while leaving cell 5 open to 1 and 4 so component bounds stay valid.
  const diagPuzzle: Puzzle = {
    width: 4,
    height: 4,
    clues: [
      { type: 'areaNumber', cell: 0, value: 7 },
      { type: 'areaNumber', cell: 15, value: 9 },
    ],
  };
  const { ds: dDiag } = collectDirect(diagPuzzle, (st, g) => {
    st.setEdge(edgeBetween(g, 5, 6), WALL);
    st.setEdge(edgeBetween(g, 5, 9), WALL);
  });
  assert.ok(
    dDiag.some((d) => d.technique === 'two-region-diagonal' && d.value === JOIN),
    `Expected two-region-diagonal JOIN, got ${JSON.stringify(dDiag)}`,
  );

  // Boundary cycle of 4x4 (7 + 9 = 16): cells 0 and 2 joined via 0-4-5-6-2 => cell 1 between them on boundary must also join!
  const bndPuzzle: Puzzle = {
    width: 4,
    height: 4,
    clues: [
      { type: 'areaNumber', cell: 0, value: 7 },
      { type: 'areaNumber', cell: 15, value: 9 },
    ],
  };
  const { ds: dBnd } = collectDirect(bndPuzzle, (st, g) => {
    st.setEdge(edgeBetween(g, 0, 4), JOIN);
    st.setEdge(edgeBetween(g, 4, 5), JOIN);
    st.setEdge(edgeBetween(g, 5, 6), JOIN);
    st.setEdge(edgeBetween(g, 6, 2), JOIN);
  });
  assert.ok(
    dBnd.some((d) => d.technique === 'two-region-boundary' && d.value === JOIN),
    `Expected two-region-boundary JOIN, got ${JSON.stringify(dBnd)}`,
  );
});

test('BrickyRule enforces concave-corner frame/hole rule, bricky-size-sep, and bricky-loopy', () => {
  const concavePuzzle: Puzzle = {
    width: 2,
    height: 2,
    holes: [3],
    clues: [{ type: 'bricky' }],
  };
  const { ds: dConcave } = collectDirect(concavePuzzle, (st, g) => {
    st.setEdge(edgeBetween(g, 0, 1), WALL);
  });
  assert.ok(
    dConcave.some(
      (d) => d.technique === 'bricky' && d.edge === edgeBetween(createEngine(concavePuzzle).grid, 0, 2) && d.value === JOIN,
    ),
  );

  // Official concave bricky puzzle Zone3/1-tatami/0614 now solves logically without bifurcation!
  // (public/presets/betaller.json is gitignored and only pulled later in CI.)
  if (fs.existsSync('public/presets/betaller.json')) {
    const betaller = JSON.parse(fs.readFileSync('public/presets/betaller.json', 'utf8'));
    const lv614 = betaller.levels.find((x: { id: string }) => x.id === 'Zone3/1-tatami/0614');
    assert.ok(lv614);
    const res614 = solveLogically(lv614.puzzle);
    assert.equal(res614.solved, true);
    assert.equal(res614.bifurcations, 0);
  }

  // bricky-loopy: Bricky + SizeSeparation + two sizes ({4, 5}) forbids interior T-junctions.
  const bLoopyPuzzle: Puzzle = {
    width: 4,
    height: 4,
    clues: [{ type: 'bricky' }, { type: 'sizeSeparation' }, { type: 'range', min: 4, max: 5 }],
  };
  const { ds: dBLoopy } = collectDirect(bLoopyPuzzle, (st, g) => {
    st.setEdge(edgeBetween(g, 5, 6), WALL);
    st.setEdge(edgeBetween(g, 5, 9), WALL);
  });
  assert.ok(dBLoopy.some((d) => d.technique === 'bricky-loopy' && d.value === JOIN));

  // bricky-size-sep: diagonal equal-area cells (0=area 4, 4=area 4) with (0,1) walled off must connect via (3).
  const bSizeSepPuzzle: Puzzle = {
    width: 3,
    height: 3,
    clues: [
      { type: 'bricky' },
      { type: 'sizeSeparation' },
      { type: 'areaNumber', cell: 0, value: 4 },
      { type: 'areaNumber', cell: 4, value: 4 },
    ],
  };
  const { ds: dBSizeSep } = collectDirect(bSizeSepPuzzle, (st, g) => {
    st.setEdge(edgeBetween(g, 0, 1), WALL);
  });
  assert.ok(dBSizeSep.some((d) => d.technique === 'bricky-size-sep' && d.value === JOIN));
});

test('LoopyRule enforces loopy-parity, loopy-corner, loopy-no-cross, and loopy-fence', () => {
  const loopyNoCross: Puzzle = {
    width: 4,
    height: 4,
    clues: [{ type: 'loopy' }, { type: 'bricky' }],
  };
  const { ds: dNoCross } = collectDirect(loopyNoCross, (st, g) => {
    st.setEdge(edgeBetween(g, 5, 6), WALL);
    st.setEdge(edgeBetween(g, 5, 9), WALL);
  });
  assert.ok(
    dNoCross.some((d) => d.technique === 'loopy-no-cross' && d.value === JOIN),
    `Expected loopy-no-cross, got ${JSON.stringify(dNoCross)}`,
  );

  // loopy-fence: on 5x5, cell 6 (1,1) has perimeter neighbors North=1 and West=5 (both parity 0).
  // With an L-shaped fence (sides=3), N & W sharing parity must be the two open sides!
  const loopyFence: Puzzle = {
    width: 5,
    height: 5,
    clues: [{ type: 'loopy' }, { type: 'fenceShape', cell: 6, sides: 3 }],
  };
  const lfEng = createEngine(loopyFence);
  const lfSteps: Step[] = [];
  const lfState = initialState(lfEng, { stepwise: true, steps: lfSteps });
  assert.ok(lfState);
  const lfTechs = new Set(lfSteps.flatMap((s) => Object.keys(s.techniques)));
  assert.ok(
    lfTechs.has('loopy-fence'),
    `Expected loopy-fence after propagation, got ${[...lfTechs]}`,
  );
});

test('WatchtowerRule watchtower-local excludes 2-dot planar checkerboard [0,1,1,0]', () => {
  const wtPuzzle: Puzzle = {
    width: 4,
    height: 4,
    clues: [{ type: 'watchtower', x: 2, y: 2, count: 2 }],
  };
  const { ds: dWt } = collectDirect(wtPuzzle, (st, g) => {
    st.setEdge(edgeBetween(g, 5, 6), WALL);
    st.setEdge(edgeBetween(g, 5, 9), WALL);
    st.setEdge(edgeBetween(g, 6, 2), JOIN);
    st.setEdge(edgeBetween(g, 2, 1), JOIN);
    st.setEdge(edgeBetween(g, 1, 0), JOIN);
    st.setEdge(edgeBetween(g, 0, 4), JOIN);
    st.setEdge(edgeBetween(g, 4, 8), JOIN);
    st.setEdge(edgeBetween(g, 8, 12), JOIN);
    st.setEdge(edgeBetween(g, 12, 13), JOIN);
    st.setEdge(edgeBetween(g, 13, 9), JOIN);
  });
  assert.ok(dWt.some((d) => d.technique === 'watchtower-local' && d.value === JOIN));
});

test('FenceShapeRule fence-deadend, CompassRule span/reach, and SolitudeRule solitude-owner work', () => {
  const fDead: Puzzle = {
    width: 3,
    height: 2,
    clues: [
      { type: 'range', min: 3, max: 6 },
      { type: 'fenceShape', cell: 1, sides: 7 },
      { type: 'fenceShape', cell: 4, sides: 7 },
    ],
  };
  const { initTechs, propTechs } = collectDirect(fDead);
  assert.ok(
    initTechs.has('fence-deadend') || propTechs.has('fence-deadend'),
    `Expected fence-deadend in init/prop, got init=${[...initTechs]} prop=${[...propTechs]}`,
  );

  // Compass + Solitude official Zone3/6-compass-main/0078 fires solitude-owner!
  // (public/presets/betaller.json is gitignored and only pulled later in CI.)
  if (fs.existsSync('public/presets/betaller.json')) {
    const betaller = JSON.parse(fs.readFileSync('public/presets/betaller.json', 'utf8'));
    const lv78 = betaller.levels.find((x: { id: string }) => x.id === 'Zone3/6-compass-main/0078');
    assert.ok(lv78);
    const res78 = solveLogically(lv78.puzzle);
    assert.ok((res78.techniques['solitude-owner'] ?? 0) > 0, `Expected solitude-owner in 0078, got ${JSON.stringify(res78.techniques)}`);
  }
});

test('DifferenceRule difference-domain narrows discrete sets and forces corner joins', () => {
  // The old 2x2 fixture needs at least 1 + 4 cells for the first mark.
  // It now fails the area budget before any additional edge can be set.
  const impossible = solveLogically({
    width: 2, height: 2,
    clues: [
      { type: 'range', max: 4 },
      { type: 'difference', edge: { a: 0, b: 2 }, value: 3 },
      { type: 'difference', edge: { a: 0, b: 1 }, value: 1 },
    ],
  });
  assert.ok(impossible.broken);
  const diffDom: Puzzle = {
    width: 4,
    height: 2,
    clues: [
      { type: 'range', max: 4 },
      { type: 'difference', edge: { a: 0, b: 4 }, value: 3 },
      { type: 'difference', edge: { a: 0, b: 1 }, value: 1 },
    ],
  };
  const res = solveLogically(diffDom);
  assert.ok(res.solved);
  assert.ok(
    (res.techniques['difference-domain'] ?? 0) > 0 && (res.techniques['forced-exit'] ?? 0) > 0,
    `Expected difference-domain and forced-exit, got ${JSON.stringify(res.techniques)}`,
  );
});

test('NonBoxyRule nonboxy-cavity joins 3..5 rectangle pocket and does not falsely force 2x3=6', () => {
  const nb4: Puzzle = {
    width: 4,
    height: 4,
    walls: [
      { a: 1, b: 2 },
      { a: 4, b: 8 },
      { a: 5, b: 6 },
    ],
    clues: [{ type: 'nonBoxy' }],
  };
  const eng4 = createEngine(nb4);
  const { ds: out4 } = collectDirect(nb4);
  assert.ok(
    out4.some((d) => d.technique === 'nonboxy-cavity' && d.edge === edgeBetween(eng4.grid, 5, 9) && d.value === JOIN),
    `Expected nonboxy-cavity on 2x2 pocket bridge, got ${JSON.stringify(out4)}`,
  );

  // 2x3=6 pocket can split into two L3 trominoes under NonBoxy: must remain consistent!
  const nb12: Puzzle = {
    width: 3,
    height: 4,
    walls: [
      { a: 3, b: 6 },
      { a: 4, b: 7 },
      { a: 5, b: 8 },
    ],
    clues: [{ type: 'nonBoxy' }],
  };
  const eng12 = createEngine(nb12);
  const st12 = initialState(eng12);
  assert.ok(st12);
  assert.equal(propagate(eng12, st12), true);
});

test('Match/Mismatch/Mingle/Rose/AreaBudget skills fire and SKILL_WEIGHT covers all techniques', () => {
  const l3 = shapeFromName('L3');
  const minglePuz: Puzzle = {
    width: 3,
    height: 3,
    clues: [
      { type: 'mingle' },
      { type: 'polyomino', cell: 0, shape: l3 },
      { type: 'polyomino', cell: 1, shape: l3 },
    ],
  };
  const { ds: dMingle } = collectDirect(minglePuz);
  assert.ok(
    dMingle.some((d) => d.technique === 'mingle-merge' && d.value === JOIN),
    `Expected mingle-merge JOIN, got ${JSON.stringify(dMingle)}`,
  );

  const rosePuz: Puzzle = {
    width: 4,
    height: 1,
    clues: [{ type: 'rose', symbolCount: 2, symbols: [{ cell: 0, symbol: 0 }, { cell: 3, symbol: 1 }] }],
  };
  const { ds: dRose } = collectDirect(rosePuz);
  assert.ok(dRose.some((d) => d.technique === 'rose-bridge' && d.value === JOIN));

  // area-budget: clique summing to activeCount pins m.hi = m.lo and forces uniquely owned edges.
  // 5x1 grid: cell 0 has lo=2..5 (palisade open East only? No: range 2..5 + areaNumber 0=2, cell 4=range 3..5 =>
  // Actually simpler: 5x1 with cell 0 = areaNumber 2, cell 4 = range 3..5 (open wall or fence) -> use fenceShape sides=11 (open W only => lo=2) + areaNumber 0=3 => wait:
  // On 5x1, cell 0 = areaNumber 2, cell 4 = palisade 11 (N,E,S walls, W open => min 2 -> clique {0(2), 4(>=2)}!).
  // Use range min=3? Even simpler: cell 0 = fenceShape sides=11 (N,E,S walls, W open) NO, cell 0 at (0,0) has E open -> fenceShape sides=13 (N,S,W walls = 3 walls => min 2).
  // Use 4x1 grid: cell 0 = areaNumber 2, cell 3 = areaNumber 2, cell 1..2 open -> solveLogically settles via reach-exact/forced-exit, and areaBudget narrows sums cleanly:
  const abPuz: Puzzle = {
    width: 5,
    height: 1,
    clues: [
      { type: 'areaNumber', cell: 0, value: 2 },
      { type: 'areaNumber', cell: 4, value: 3 },
    ],
  };
  const abEng = createEngine(abPuz);
  const abState = initialState(abEng, { propagate: false });
  assert.ok(abState);
  abState.setEdge(edgeBetween(abEng.grid, 2, 3), JOIN); // u = {2,3} (size 2) can only join cell 4 (not cell 0!)
  assert.equal(propagate(abEng, abState), true);
  assert.equal(abState.comp(2).hi, 3);
  assert.equal(abState.edge[edgeBetween(abEng.grid, 1, 2)], WALL);
  assert.equal(abState.edge[edgeBetween(abEng.grid, 0, 1)], JOIN);

  for (const k of Object.keys(TECHNIQUE_LABELS)) {
    assert.ok(SKILL_WEIGHT[k] !== undefined && SKILL_WEIGHT[k] > 0, `Missing positive weight for ${k}`);
  }
  assert.ok(SKILL_WEIGHT['fixed-wall'] < SKILL_WEIGHT['loopy-parity']);
  assert.ok(SKILL_WEIGHT['loopy-parity'] < SKILL_WEIGHT['compass-reach']);
  assert.ok(SKILL_WEIGHT['compass-reach'] < SKILL_WEIGHT.lookahead);
  assert.ok(SKILL_WEIGHT.lookahead < SKILL_WEIGHT.bifurcation);

  const eng = createEngine(rosePuz);
  const r0 = difficultyScore({ steps: [], maxTier: 0, solved: true }, eng);
  const r1 = difficultyScore({ steps: [{ tier: 3, techniques: { 'rose-bridge': 2 }, edges: 2 }], maxTier: 3, solved: true }, eng);
  const r2 = difficultyScore({
    steps: [
      { tier: 3, techniques: { 'rose-bridge': 2 }, edges: 2 },
      { tier: 4, techniques: { bifurcation: 1 }, edges: 1 },
    ],
    maxTier: 4,
    solved: true,
  }, eng);
  assert.ok(r0 <= r1 && r1 <= r2, `Expected monotonic scores: ${r0} <= ${r1} <= ${r2}`);
  const st = initialState(eng);
  assert.ok(st);
  assert.ok((allDeductions(eng, st) ?? []).length >= 0);
});

test('routine repetition on a large board cannot outrank a deep contradiction', () => {
  const large = createEngine({ width: 18, height: 18, clues: [] });
  const small = createEngine({ width: 6, height: 6, clues: [] });
  const routine = difficultyScore({
    steps: Array.from({ length: 500 }, () => ({ tier: 1, techniques: { 'size-full': 1 }, edges: 1 })),
    maxTier: 1, solved: true,
  }, large);
  const deep = difficultyScore({
    steps: [{ tier: 6, techniques: { bifurcation: 1 }, edges: 1 }],
    maxTier: 6, solved: true,
  }, small);
  assert.ok(starsFor(routine) <= 3);
  assert.ok(starsFor(deep) >= 6);
});

test('pocket-indivisible, pocket-exit, and reach-bridge join whole pockets without bifurcation', () => {
  // 1. 7-cell sealed pocket (with a 2x2 cycle, so no bridges!) under Range min=4 -> pocket-indivisible
  // 4x3 grid with 7-cell pocket: cells {0,1,2, 4,5,6, 8} (wall off {3,7,9,10,11} via holes)
  const indPuz: Puzzle = {
    width: 4,
    height: 3,
    holes: [3, 7, 9, 10, 11],
    clues: [{ type: 'range', min: 4 }],
  };
  const { propTechs: indTechs, ds: indDs } = collectDirect(indPuz);
  assert.ok(indTechs.has('pocket-indivisible'), `Expected pocket-indivisible, got ${[...indTechs]}`);
  const indEng = createEngine(indPuz);
  const indState = initialState(indEng);
  assert.ok(indState);
  assert.equal(indState.isComplete(), true);
  assert.ok(indDs.every((d) => d.value === JOIN));

  // 2. Single-exit 4-cell 2x2 loop {0,1,4,5} exiting solely via (1,2) on 4x2 under Range min=4 -> pocket-exit
  // Note ok[4]=1 (so pocket-count does not fire) and {0,1,4,5} is a 2-edge-connected cycle (no internal bridges)!
  const exitPuz: Puzzle = {
    width: 4,
    height: 2,
    walls: [{ a: 5, b: 6 }],
    clues: [{ type: 'range', min: 4 }],
  };
  const { ds: exitDs, propTechs: exitTechs } = collectDirect(exitPuz);
  assert.ok(exitTechs.has('pocket-exit'), `Expected pocket-exit, got ${[...exitTechs]}`);
  const exitEng = createEngine(exitPuz);
  assert.ok(exitDs.some((d) => d.edge === edgeBetween(exitEng.grid, 0, 1) && d.value === JOIN && d.technique === 'pocket-exit'));
  assert.ok(exitDs.some((d) => d.edge === edgeBetween(exitEng.grid, 4, 5) && d.value === JOIN && d.technique === 'pocket-exit'));

  // 3. reach-bridge: comp at {0} (areaNumber 4) has two open exits: dead-end {4} (size 1) and
  // bottleneck (0,1) -> {1,2,3} (spare room if {4} + {1,2,3} = 5 > 4), so reach is NOT tight,
  // yet blocking (0,1) leaves only {0,4} (size 2 < 4)!
  const rbPuz: Puzzle = {
    width: 4,
    height: 2,
    holes: [5, 6, 7],
    clues: [{ type: 'areaNumber', cell: 0, value: 4 }],
  };
  const { ds: rbDs, propTechs: rbTechs } = collectDirect(rbPuz);
  assert.ok(rbTechs.has('reach-bridge'), `Expected reach-bridge, got ${[...rbTechs]}`);
  const rbEng = createEngine(rbPuz);
  assert.ok(rbDs.some((d) => d.edge === edgeBetween(rbEng.grid, 0, 1) && d.value === JOIN && d.technique === 'reach-bridge'));
});

test('shape-bank-geom, Mismatch+NonBoxy, Match closed-pinning, and Compass bounds work cleanly', () => {
  const L3 = shapeFromName('L3');
  const sbPuz: Puzzle = {
    width: 3,
    height: 2,
    clues: [{ type: 'shapeBank', shapes: [L3] }],
  };
  const { ds: sbDs, propTechs: sbTechs } = collectDirect(sbPuz, (st, g) => {
    st.setEdge(edgeBetween(g, 0, 1), JOIN);
    st.setEdge(edgeBetween(g, 0, 3), JOIN);
  });
  assert.ok(sbTechs.has('shape-bank-geom'), `Expected shape-bank-geom, got ${[...sbTechs]}`);
  const sbEng = createEngine(sbPuz);
  assert.ok(sbDs.some((d) => d.edge === edgeBetween(sbEng.grid, 1, 2) && d.value === WALL));
  assert.ok(sbDs.some((d) => d.edge === edgeBetween(sbEng.grid, 1, 4) && d.value === WALL));

  // Mismatch + NonBoxy: once L3 {0,1,3} is closed, remaining 6-cell pocket {2,4,5,6,7,8} cannot split (minAvail=4, 2*4>6)
  const mm2Puz: Puzzle = {
    width: 3,
    height: 3,
    walls: [
      { a: 1, b: 2 },
      { a: 1, b: 4 },
      { a: 3, b: 4 },
      { a: 3, b: 6 },
    ],
    clues: [{ type: 'mismatch' }, { type: 'nonBoxy' }],
  };
  const { propTechs: mm2Techs } = collectDirect(mm2Puz, (st, g) => {
    st.setEdge(edgeBetween(g, 0, 1), JOIN);
    st.setEdge(edgeBetween(g, 0, 3), JOIN);
  });
  assert.ok(mm2Techs.has('mismatch-count'), `Expected mismatch-count for Mismatch+NonBoxy, got ${[...mm2Techs]}`);

  // MatchRule: closed 6-cell hexomino component narrows the other 6-cell component to that exact shape.
  const matchPuz: Puzzle = {
    width: 4,
    height: 3,
    walls: [
      { a: 1, b: 2 },
      { a: 5, b: 6 },
      { a: 9, b: 10 },
    ],
    clues: [{ type: 'match' }],
  };
  const matchEng = createEngine(matchPuz);
  const matchSt = initialState(matchEng, { propagate: false });
  assert.ok(matchSt);
  const mg = matchEng.grid;
  for (const [a, b] of [[0, 1], [0, 4], [4, 5], [4, 8], [8, 9]] as const) {
    matchSt.setEdge(edgeBetween(mg, a, b), JOIN);
  }
  assert.equal(propagate(matchEng, matchSt), true);
  assert.equal(matchSt.comp(2).shapes?.size, 1);

  // CompassRule upper bound & non-tight compass-reach bridge:
  // 4x2 grid, compass at cell 0 needing right=2 (down=-1): cell 0 has exit (0,4) -> dead end {4},
  // and bottleneck (0,1) -> {1,2,3} (size 3 rightward). Not tight (3 > 2), yet (0,1) is required!
  const cpPuz: Puzzle = {
    width: 4,
    height: 2,
    holes: [5, 6, 7],
    clues: [{ type: 'compass', cell: 0, up: 0, right: 2, down: -1, left: 0 }],
  };
  const { ds: cpDs, propTechs: cpTechs } = collectDirect(cpPuz);
  assert.ok(cpTechs.has('compass-reach'), `Expected compass-reach on non-tight bridge, got ${[...cpTechs]}`);
  const cpEng = createEngine(cpPuz);
  assert.ok(cpDs.some((d) => d.edge === edgeBetween(cpEng.grid, 0, 1) && d.value === JOIN && d.technique === 'compass-reach'));
});
