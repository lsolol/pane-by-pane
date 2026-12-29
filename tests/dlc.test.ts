import { readFileSync } from 'node:fs';
import { coverSupport, majoritySizes } from '../src/engine/cover.ts';
import { pairedOutlines } from '../src/engine/rules/pairedOutlines.ts';
import { EtchedPrecisionRule, type MeticulousOptions } from '../src/engine/rules/dlc.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createEngine, initialState, propagate, verify } from '../src/engine/engine.ts';
import { solve } from '../src/engine/solver.ts';
import { solveLogically } from '../src/engine/logical.ts';
import { generate, pairwiseRuleConflict, ruleConflict } from '../src/engine/generator/generate.ts';
import { parsePresetPack } from '../src/presets.ts';
import { JOIN, WALL, State, stateFromLabels } from '../src/engine/state.ts';
import type { Deduction } from '../src/engine/rules/rule.ts';
import { AreaAffinityRule, BalanceRule, CalipersRule, MeticulousRule, AnchorRule, SectionedRule, ReplicasRule, SubmatchRule, PolyominoAffinityRule, CrossbridgeRule, buildEtchedMask, materialSections, regionAspect, touchesFrameSide, translationKey } from '../src/engine/rules/dlc.ts';
import { regionKey } from '../src/engine/shape.ts';
import { DLC_RULE_KINDS, type Puzzle } from '../src/engine/types.ts';
import { RandomRuleCycle, DLC_GENERATOR_RULES, buildDlcRandomOptions } from '../src/web/randomGenerator.ts';
import { PlayerState } from '../src/web/model.ts';
import { findViolations } from '../src/web/analysis.ts';
import { validateScenes } from '../src/web/tipScenes.ts';
import { allLessons } from '../src/web/tipGallery.ts';
import { edgeBetween, makeGrid } from '../src/engine/grid.ts';

test('DLC rule helpers: translationKey, regionAspect, touchesFrameSide, materialSections', () => {
  const g = makeGrid(4, 3);
  // L3 upright vs L3 rotated 90° must have DIFFERENT translationKeys
  const upright = [0, 4, 5]; // (0,0),(0,1),(1,1)
  const shifted = [2, 6, 7]; // (2,0),(2,1),(3,1)
  const rotated = [0, 1, 4]; // (0,0),(1,0),(0,1)
  assert.equal(translationKey(g.w, upright), translationKey(g.w, shifted));
  assert.notEqual(translationKey(g.w, upright), translationKey(g.w, rotated));

  assert.equal(regionAspect(g.w, [0, 4, 8]), 'tall');
  assert.equal(regionAspect(g.w, [0, 1, 2]), 'wide');
  assert.equal(regionAspect(g.w, [0, 1, 4, 5]), 'equal');

  assert.equal(touchesFrameSide(g, 0, 'up'), true);
  assert.equal(touchesFrameSide(g, 0, 'left'), true);
  assert.equal(touchesFrameSide(g, 0, 'right'), false);
  assert.equal(touchesFrameSide(g, 5, 'up'), false);

  const etched = buildEtchedMask(g, [0, 1, 5]);
  assert.equal(materialSections(g, [0, 1, 2, 5], etched).length, 2);
});

test('Replicas allow only matching symbols in one region, including under Meticulous', () => {
  for (const meticulous of [false, true]) {
    for (const symbol of [0, 1]) {
      const same = symbol === 0;
      const puzzle: Puzzle = {
        width: 2, height: 2,
        clues: [
          { type: 'replicas', cell: 0, symbol: 0 },
          { type: 'replicas', cell: 1, symbol },
        ],
      };
      if (meticulous) puzzle.clues.push({ type: 'meticulous' });
      const engine = createEngine(puzzle);
      const rows = Int32Array.from([0, 0, 1, 1]);
      const columns = Int32Array.from([0, 1, 0, 1]);
      assert.equal(verify(engine, rows), same);
      assert.equal(verify(engine, columns), same);
      if (meticulous) assert.equal(verify(createEngine({ ...puzzle, etched: [0] }), columns), !same);

      const rule = engine.rules.find(r => r.kind === (meticulous ? 'meticulous' : 'replicas'))!;
      const state = new State(engine.grid);
      const edge = edgeBetween(engine.grid, 0, 1);
      const out: Parameters<typeof rule.init>[1] = [];
      assert.ok(rule.init(state, out));
      assert.deepEqual(out, same ? [] : [{ edge, value: WALL, technique: 'replicas-diff', tier: 1 }]);
      assert.equal(rule.mergeConflict!(state, state.comp(0), state.comp(1)), !same);
      assert.equal(rule.placementConflict!(state, state.comp(0), [0, 1], Int32Array.from([1, 1, 0, 0]), 1), !same);
      assert.ok(state.setEdge(edge, JOIN));
      assert.equal(rule.propagate(state, []), same);
      assert.equal(rule.propagate(stateFromLabels(engine.grid, rows), []), same);
      const closed = stateFromLabels(engine.grid, columns);
      assert.equal(rule.propagate(closed, []), same);
      assert.equal(rule.placementConflict!(closed, closed.comp(0), [0, 2], Int32Array.from([1, 0, 1, 0]), 1), !same);
    }
  }
});

test('Crossbridges and standalone corner bridges force every glass channel to join', () => {
  const puzzles: Puzzle[] = [
    { width: 2, height: 2, clues: [{ type: 'crossbridge', x: 1, y: 1, pair: 'main' }] },
    { width: 2, height: 2, clues: [], cornerBridges: [{ a: 0, b: 3 }] },
  ];
  for (const puzzle of puzzles) {
    const engine = createEngine(puzzle);
    assert.equal(verify(engine, Int32Array.from([0, 1, 2, 3])), false);
    assert.equal(engine.grid.extraEdges?.length, puzzle.cornerBridges ? 1 : 2);
    const { solutions } = solve(puzzle, { limit: 20 });
    assert.ok(solutions.length);
    for (const labels of solutions) {
      for (const [a, b] of engine.grid.extraEdges!) assert.equal(labels[a], labels[b]);
    }
  }
});

test('Positive material requirements apply even to regions with none of that material', () => {
  for (const clue of [
    { type: 'etchedPrecision', count: 1 },
    { type: 'etchedRange', min: 1 },
    { type: 'pristineRange', min: 1 },
  ] as const) {
    const puzzle = { width: 2, height: 1, etched: [0], clues: [clue] };
    const engine = createEngine(puzzle);
    assert.equal(verify(engine, Int32Array.from([0, 1])), false);
    assert.ok(verify(engine, Int32Array.from([0, 0])));
    const rule = engine.rules.find(r => r.kind === clue.type)!;
    const state = new State(engine.grid);
    const cell = clue.type === 'pristineRange' ? 0 : 1;
    assert.ok(rule.placementConflict!(state, state.comp(cell), [cell], Int32Array.from([1 - cell, cell]), 1));
    const out: Parameters<typeof rule.init>[1] = [];
    assert.ok(rule.init(state, out));
    assert.ok(rule.propagate(state, out));
    assert.ok(out.some(d => d.value === JOIN && d.edge === 0));
    assert.equal(rule.propagate(stateFromLabels(engine.grid, Int32Array.from([0, 1])), []), false);
  }
});

test('Adjacent three-sided fences can extend through a bridge beside a hole', () => {
  const puzzle: Puzzle = {
    width: 3, height: 2, holes: [2, 3, 4], cornerBridges: [{ a: 1, b: 5 }],
    clues: [
      { type: 'fenceShape', cell: 0, sides: 7 },
      { type: 'fenceShape', cell: 1, sides: 7 },
      { type: 'range', min: 3 },
    ],
  };
  const engine = createEngine(puzzle);
  const rule = engine.rules.find(r => r.kind === 'fenceShape')!;
  const state = new State(engine.grid);
  const out: Parameters<typeof rule.init>[1] = [];
  assert.ok(state.narrow(state.comp(0), 3, 3));
  assert.ok(rule.init(state, out));
  assert.ok(rule.propagate(state, out));
  assert.ok(!out.some(d => d.value === WALL && d.edge === edgeBetween(engine.grid, 0, 1)));
  assert.ok(solveLogically(puzzle).solved);
});

test('DLC rules verify valid and reject invalid solutions', () => {
  // Replicas: A matches A by translation, B differs
  const repPuz: Puzzle = {
    width: 4, height: 2,
    clues: [
      { type: 'replicas', cell: 0, symbol: 0 },
      { type: 'replicas', cell: 2, symbol: 0 },
      { type: 'replicas', cell: 1, symbol: 1 },
    ],
  };
  assert.equal(verify(createEngine(repPuz), Int32Array.from([0, 1, 2, 1, 0, 1, 2, 1])), false);
  const repPuz2: Puzzle = {
    width: 4, height: 2,
    clues: [
      { type: 'replicas', cell: 0, symbol: 0 },
      { type: 'replicas', cell: 2, symbol: 0 },
    ],
  };
  assert.equal(verify(createEngine(repPuz2), Int32Array.from([0, 1, 2, 3, 0, 1, 2, 3])), true);

  // Calipers
  const calPuz: Puzzle = {
    width: 2, height: 2,
    clues: [{ type: 'calipers', cell: 0, aspect: 'tall' }],
  };
  assert.equal(verify(createEngine(calPuz), Int32Array.from([0, 1, 0, 1])), true);
  assert.equal(verify(createEngine(calPuz), Int32Array.from([0, 0, 1, 1])), false);

  // Anchor & Balloon
  const abPuz: Puzzle = {
    width: 3, height: 3,
    clues: [
      { type: 'anchor', cell: 4, side: 'up' },
      { type: 'balloon', cell: 4, side: 'down' },
    ],
  };
  assert.equal(verify(createEngine(abPuz), Int32Array.from([0, 1, 0, 0, 1, 0, 0, 0, 0])), true);
  assert.equal(verify(createEngine(abPuz), Int32Array.from([0, 1, 0, 0, 1, 0, 0, 1, 0])), false);

  // Balance, Sectioned, Submatch, AreaAffinity, PolyominoAffinity
  const matPuz: Puzzle = {
    width: 4, height: 2,
    etched: [0, 1, 4, 5],
    clues: [
      { type: 'sectioned', count: 2 },
      { type: 'submatch' },
      { type: 'balance', cell: 0, lean: 'equal' },
      { type: 'areaAffinity', cell: 0, material: 'etched', value: 2 },
      { type: 'polyominoAffinity', cell: 0, material: 'etched', shape: regionKey(4, [0, 1]) },
    ],
  };
  // Region 0 = [0,1,2,3] (2 etched + 2 pristine = 2 domino sections), Region 1 = [4,5,6,7]
  assert.equal(verify(createEngine(matPuz), Int32Array.from([0, 0, 0, 0, 1, 1, 1, 1])), true);
  assert.equal(verify(createEngine(matPuz), Int32Array.from([0, 1, 0, 1, 0, 1, 0, 1])), false);
});

test('DLC live violations flag invalid enclosed regions', () => {
  const puzzle: Puzzle = {
    width: 2, height: 2,
    clues: [
      { type: 'calipers', cell: 0, aspect: 'tall' },
      { type: 'balloon', cell: 0, side: 'right' },
    ],
  };
  const ps = new PlayerState(puzzle);
  // Enclose & paint top row as one wide region touching right frame -> violates both!
  const id = ps.newRegion(0);
  ps.extend(1, id);
  ps.setEdge(edgeBetween(ps.grid, 0, 2), 1); // edge between 0 and 2
  ps.setEdge(edgeBetween(ps.grid, 1, 3), 1); // edge between 1 and 3
  const v = findViolations(puzzle, ps);
  assert.ok(v.cells.has(0) && v.cells.has(1));
});

test('DLC solving guide scenes and rule groups are valid in all 3 languages', () => {
  assert.equal(validateScenes(), true);
  for (const lang of ['zh', 'en', 'ko'] as const) {
    const lessons = allLessons(lang);
    for (const kind of DLC_RULE_KINDS) {
      assert.ok(lessons.some((l) => l.rules.includes(kind)), `missing ${kind} lesson in ${lang}`);
    }
  }
});

test('DLC random generator keeps separate rule list and produces valid solvable puzzles', () => {
  assert.deepEqual(new Set(DLC_GENERATOR_RULES), new Set(DLC_RULE_KINDS));
  for (const [size, min, max, expectedFamilies] of [['small', 4, 6, 18], ['medium', 7, 11, 11], ['large', 12, 20, 7]] as const) {
    const cycle = new RandomRuleCycle();
    const control = new RandomRuleCycle();
    const seen = new Set<string>();
    const draw = (bag: RandomRuleCycle, retry = false) => buildDlcRandomOptions([6, 7], () => 0.7, size, retry, bag);
    for (let i = 0; i < expectedFamilies; i++) {
      const retry = draw(cycle, true);
      assert.ok(retry.rules.some(r => ['anchor', 'balance', 'sectioned'].includes(r)));
      const opts = draw(cycle);
      assert.deepEqual(opts, draw(control));
      assert.ok(opts.rules.some(r => DLC_GENERATOR_RULES.includes(r)));
      assert.ok(opts.rules.includes('areaNumber') || opts.rules.includes('range') || opts.rules.includes('polyomino'));
      if (opts.rules.includes('crossbridge')) assert.equal(size, 'small');
      assert.equal(ruleConflict(opts.rules), null);
      assert.ok([opts.width, opts.height].every(n => n >= min && n <= max));
      seen.add(opts.rules.join(','));
    }
    assert.equal(seen.size, expectedFamilies);
  }
  for (let n = 4; n <= 20; n++) {
    const opts = buildDlcRandomOptions([6, 7], () => 0.1, `${n}`, true);
    assert.deepEqual([opts.width, opts.height], [n, n]);
  }
  const r = generate({ width: 4, height: 4, rules: ['anchor', 'areaNumber'], seed: 7, attempts: 120, maxMs: 5000 });
  assert.ok(r && verify(createEngine(r.puzzle), r.solution));
  const ls = solveLogically(r.puzzle);
  assert.ok(ls.solved);
});

test('Etched Precision (Quota) and Meticulous verify exact rules from gameplay cards', () => {
  // Etched Precision (2): every region has exactly 2 etched cells
  const ep: Puzzle = {
    width: 4, height: 2,
    etched: [0, 1, 4, 5],
    clues: [{ type: 'etchedPrecision', count: 2 }],
  };
  assert.equal(verify(createEngine(ep), Int32Array.from([0, 0, 0, 0, 1, 1, 1, 1])), true);
  assert.equal(verify(createEngine(ep), Int32Array.from([0, 0, 1, 1, 0, 0, 1, 1])), false);

  // Meticulous: identical rectangles with different etched cells do NOT match
  const met: Puzzle = {
    width: 4, height: 2,
    etched: [0],
    clues: [
      { type: 'meticulous' },
      { type: 'replicas', cell: 0, symbol: 0 },
      { type: 'replicas', cell: 2, symbol: 0 },
    ],
  };
  assert.equal(verify(createEngine(met), Int32Array.from([0, 0, 1, 1, 0, 0, 1, 1])), false);
  const metOk: Puzzle = { ...met, etched: [0, 2] };
  assert.equal(verify(createEngine(metOk), Int32Array.from([0, 0, 1, 1, 0, 0, 1, 1])), true);
});

test('Crossbridge separates all four orthogonal pairs in both orientations', () => {
  const grid = makeGrid(2, 2);
  for (const pair of ['main', 'anti'] as const) {
    const rule = new CrossbridgeRule([{ type: 'crossbridge', x: 1, y: 1, pair }]);
    for (const labels of [[0, 1, 2, 3], [0, 1, 1, 0]]) {
      assert.ok(rule.check(grid, Int32Array.from(labels)));
    }
    for (let e = 0; e < grid.edges; e++) {
      const labels = Int32Array.from([0, 1, 2, 3]);
      labels[grid.edgeA[e]] = labels[grid.edgeB[e]];
      assert.equal(rule.check(grid, labels), false);
      const state = new State(grid);
      assert.ok(state.setEdge(e, JOIN));
      assert.equal(rule.propagate(state, []), false);
    }
  }
});

test('DLC conflicts and companion guards', () => {
  for (const [kind, reason] of [['etchedBoxy', 'etched-boxy-nonboxy'], ['boxy', 'boxy-etched-nonboxy']] as const) {
    assert.equal(ruleConflict([kind, 'etchedNonBoxy']), reason);
    assert.equal(pairwiseRuleConflict(['etchedNonBoxy'], kind), reason);
    assert.equal(pairwiseRuleConflict([kind], 'etchedNonBoxy'), reason);
  }
  assert.equal(ruleConflict(['meticulous']), 'meticulous-needs-replicas');
  assert.equal(ruleConflict(['meticulous', 'replicas']), null);
});

test('preset imports validate DLC fields even without solution verification', () => {
  const parse = (etched: unknown, clues: unknown[]) => parsePresetPack({
    puzzle: { width: 2, height: 2, etched, clues }, solution: [0, 0, 1, 1],
  }, 'test', { verifySolutions: false });
  for (const etched of ['1', [-1], [4], [0.5]]) assert.throws(() => parse(etched, []), /etched/);
  const valid = [
    { type: 'replicas', cell: 0, symbol: 1 }, { type: 'calipers', cell: 1, aspect: 'wide' },
    { type: 'anchor', cell: 2, side: 'up' }, { type: 'balloon', cell: 3, side: 'down' },
    { type: 'balance', cell: 0, lean: 'equal' }, { type: 'sectioned', count: 2 },
    { type: 'areaAffinity', cell: 1, material: 'etched', value: 1 },
    { type: 'polyominoAffinity', cell: 1, material: 'pristine', shape: '0,0' },
    { type: 'etchedPrecision', count: 1 }, { type: 'crossbridge', x: 1, y: 1, pair: 'main' },
  ];
  assert.doesNotThrow(() => parse([0, 3], [...valid, { type: 'meticulous' }, { type: 'submatch' },
    { type: 'etchedBoxy' }, { type: 'etchedNonBoxy' }]));
  for (const c of valid) assert.throws(() => parse([], [{ type: c.type }]), /malformed/);
  for (const c of [{ ...valid[0], cell: 4 }, { ...valid[6], material: 'bad' },
    { ...valid[7], shape: 'bad' }, { ...valid[9], x: 2 }]) {
    assert.throws(() => parse([], [c]), /malformed/);
  }
});

test('non-rectangular etchings combine with quota and retain essential visible clues', () => {
  const result = generate({
    width: 5, height: 5, rules: ['areaNumber', 'etchedPrecision', 'etchedNonBoxy'],
    seed: 17, attempts: 120, maxMs: 5000,
  });
  assert.ok(result);
  const { puzzle, solution } = result;
  assert.ok(verify(createEngine(puzzle), solution));
  assert.ok(puzzle.clues.some(c => c.type === 'etchedPrecision' && c.count >= 3));
  assert.ok(puzzle.clues.some(c => c.type === 'etchedNonBoxy'));
  assert.equal(solve(puzzle, { limit: 2 }).solutions.length, 1);
  for (const clue of puzzle.clues) {
    if (clue.type !== 'areaNumber') continue;
    const trial = { ...puzzle, clues: puzzle.clues.filter(c => c !== clue) };
    assert.equal(solve(trial, { limit: 2 }).solutions.length, 2);
  }
});

test('meticulous overrides mismatch, match, and mingle with etched-aware symmetry keys', () => {
  // Two 1x2 horizontal bars: same plain shape, different etched patterns (one etched, one pristine).
  const labels = Int32Array.from([0, 0, 1, 1]);
  const mismatchDiff = { width: 2, height: 2, etched: [0], clues: [{ type: 'meticulous' as const }, { type: 'mismatch' as const }] };
  assert.equal(verify(createEngine(mismatchDiff), labels), true);
  // Two 1x2 bars with matching etched patterns (one etched cell at one end of each) must fail mismatch.
  const mismatchSame = { width: 2, height: 2, etched: [0, 3], clues: [{ type: 'meticulous' as const }, { type: 'mismatch' as const }] };
  assert.equal(verify(createEngine(mismatchSame), labels), false);
  // Under match, matching etched patterns (even rotated/reflected) pass; differing etched patterns fail.
  const matchSame = { width: 2, height: 2, etched: [0, 3], clues: [{ type: 'meticulous' as const }, { type: 'match' as const }] };
  assert.equal(verify(createEngine(matchSame), labels), true);
  const matchDiff = { width: 2, height: 2, etched: [0], clues: [{ type: 'meticulous' as const }, { type: 'match' as const }] };
  assert.equal(verify(createEngine(matchDiff), labels), false);
  // Adjacent 1x2 bars under mingle follow the same etched-aware rule.
  const mingleDiff = { width: 2, height: 2, etched: [0], clues: [{ type: 'meticulous' as const }, { type: 'mingle' as const }] };
  assert.equal(verify(createEngine(mingleDiff), labels), true);
  const mingleSame = { width: 2, height: 2, etched: [0, 3], clues: [{ type: 'meticulous' as const }, { type: 'mingle' as const }] };
  assert.equal(verify(createEngine(mingleSame), labels), false);
});

test('polyominoAffinity separate mode matches multiset of disconnected components', () => {
  // 4x2 grid with two non-adjacent etched cells at (0,0) and (3,1) in one region.
  const okPuzzle = {
    width: 4,
    height: 2,
    etched: [0, 7],
    clues: [{ type: 'polyominoAffinity' as const, cell: 0, material: 'etched' as const, shape: '0,0;2,0', separate: true }],
  };
  const oneRegion = new Int32Array([0, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal(verify(createEngine(okPuzzle), oneRegion), true);
  // Two adjacent etched cells form a 1x2 domino, not two 1x1 components.
  const badDomino = {
    width: 4,
    height: 2,
    etched: [0, 1],
    clues: [{ type: 'polyominoAffinity' as const, cell: 0, material: 'etched' as const, shape: '0,0;2,0', separate: true }],
  };
  assert.equal(verify(createEngine(badDomino), oneRegion), false);
});

test('new DLC partial propagators solve sectioned, balance, submatch, and material boxy safely', () => {
  // Balance mergeConflict rejects opposite leans in one component and solves BAL-009-style lean cleanly.
  const balPuzzle = {
    width: 3,
    height: 2,
    etched: [0, 1, 2],
    clues: [
      { type: 'balance' as const, cell: 0, lean: 'etched' as const },
      { type: 'balance' as const, cell: 3, lean: 'pristine' as const },
    ],
  };
  const eng = createEngine(balPuzzle);
  const res = solve(eng, { limit: 2 });
  assert.equal(res.aborted, false);
  assert.ok(res.solutions.length >= 1);
  assert.ok(verify(eng, res.solutions[0]));

  // Sectioned(2) + EtchedBoxy + PristineNonBoxy on a small 3x2 grid (1 etched corner + 5-cell non-rect pristine).
  const secPuzzle = {
    width: 3,
    height: 2,
    etched: [0],
    clues: [
      { type: 'sectioned' as const, count: 2 },
      { type: 'etchedBoxy' as const },
      { type: 'pristineNonBoxy' as const },
    ],
  };
  const secEng = createEngine(secPuzzle);
  const secRes = solve(secEng, { limit: 2 });
  assert.equal(secRes.aborted, false);
  assert.ok(secRes.solutions.length >= 1);
  assert.ok(verify(secEng, secRes.solutions[0]));
});

test('closed replicas constrain translation and etched alignment', () => {
  const g = makeGrid(3, 3);
  const state = new State(g);
  const clues = [0, 6].map(cell => ({ type: 'replicas' as const, cell, symbol: 1 }));
  assert.ok(state.setEdge(edgeBetween(g, 0, 1), JOIN));
  for (const [a, b] of [[0, 3], [1, 4], [1, 2]]) assert.ok(state.setEdge(edgeBetween(g, a, b), WALL));
  const out: Parameters<ReplicasRule['propagate']>[1] = [];
  assert.ok(new ReplicasRule(clues).propagate(state, out));
  assert.ok(out.some(d => d.technique === 'replicas-place' && d.edge === edgeBetween(g, 6, 7) && d.value === JOIN));
  assert.ok(out.some(d => d.technique === 'replicas-place' && d.edge === edgeBetween(g, 6, 3) && d.value === WALL));
  assert.equal(new ReplicasRule(clues, buildEtchedMask(g, [0, 7])).propagate(state, []), false);
});

test('Submatch and exact affinity extend a straight triple and exclude turns', () => {
  const g = makeGrid(3, 3);
  const etched = buildEtchedMask(g, [0, 1, 2]);
  const clue = { type: 'polyominoAffinity' as const, cell: 3, material: 'pristine' as const, shape: regionKey(3, [0, 1, 2]) };
  for (const rule of [new SubmatchRule(etched), new PolyominoAffinityRule([clue], etched)]) {
    const state = new State(g);
    for (const [a, b] of [[0, 1], [1, 2], [0, 3], [3, 4]]) assert.ok(state.setEdge(edgeBetween(g, a, b), JOIN));
    const out: Parameters<typeof rule.propagate>[1] = [];
    assert.ok(rule.propagate(state, out));
    const technique = rule.kind === 'submatch' ? 'submatch-place' : 'poly-affinity-place';
    assert.ok(out.some(d => d.technique === technique && d.edge === edgeBetween(g, 4, 5) && d.value === JOIN));
    assert.ok(out.some(d => d.technique === technique && d.edge === edgeBetween(g, 3, 6) && d.value === WALL));
    const separate = new PolyominoAffinityRule([{ ...clue, separate: true }], etched);
    const other: typeof out = [];
    assert.ok(separate.propagate(state, other));
    assert.deepEqual(other, []);
    assert.ok(state.setEdge(edgeBetween(g, 4, 5), WALL));
    assert.equal(rule.propagate(state, []), false);
  }
});

test('tight anchor preserves both shortest paths around a wall', () => {
  const g = makeGrid(3, 3);
  const state = new State(g);
  assert.ok(state.setEdge(edgeBetween(g, 4, 1), WALL));
  assert.ok(state.narrow(state.comp(4), 3, 3));
  const rule = new AnchorRule([{ type: 'anchor', cell: 4, side: 'up' }]);
  const out: Parameters<typeof rule.propagate>[1] = [];
  assert.ok(rule.propagate(state, out));
  assert.deepEqual(out.map(d => [d.edge, d.value]), [[edgeBetween(g, 4, 7), WALL]]);
});

test('Sectioned requires the only exit leading to a material change', () => {
  const g = makeGrid(3, 1);
  const rule = new SectionedRule([{ type: 'sectioned', count: 2 }], buildEtchedMask(g, [2]));
  const out: Parameters<typeof rule.propagate>[1] = [];
  assert.ok(rule.propagate(new State(g), out));
  assert.ok(out.some(d => d.technique === 'sectioned-reach' && d.edge === edgeBetween(g, 1, 2) && d.value === JOIN));
});

test('NonBoxy allows a 2-cell diagonal region across a crossbridge', () => {
  const puzzle: Puzzle = {
    width: 2,
    height: 2,
    walls: [{ a: 0, b: 1 }, { a: 2, b: 3 }, { a: 0, b: 2 }, { a: 1, b: 3 }],
    clues: [{ type: 'nonBoxy' }, { type: 'crossbridge', x: 1, y: 1, pair: 'main' }],
  };
  const eng = createEngine(puzzle);
  const res = solve(eng, { limit: 2 });
  assert.equal(res.aborted, false);
  assert.equal(res.solutions.length, 1);
  assert.ok(verify(eng, res.solutions[0]));
});

test('Meticulous mismatch rejects a duplicate at capacity and a final singleton extension', () => {
  const g = makeGrid(5, 1);
  const state = new State(g);
  const rule = new MeticulousRule(buildEtchedMask(g, [0, 2]), [], { mismatch: true });
  assert.ok(state.setEdge(edgeBetween(g, 0, 1), JOIN));
  assert.ok(state.setEdge(edgeBetween(g, 1, 2), WALL));
  assert.ok(state.narrow(state.comp(2), 1, 2));
  const out: Deduction[] = [];
  assert.ok(rule.propagate(state, out));
  assert.ok(out.some(d => d.edge === edgeBetween(g, 2, 3) && d.value === WALL));
  const child = state.clone();
  assert.ok(child.setEdge(edgeBetween(g, 2, 3), JOIN));
  assert.equal(rule.propagate(child, []), false);
  assert.ok(rule.propagate(state, []));
  // The same component ID in another branch has a different cell array.
  const sibling = state.clone();
  assert.ok(sibling.setEdge(edgeBetween(g, 3, 4), JOIN));
  assert.ok(sibling.setEdge(edgeBetween(g, 2, 3), WALL));
  assert.ok(rule.propagate(sibling, []));
});

test('Submatch with Sectioned restricts multiples and pins area from a sealed section', () => {
  const engine = createEngine({ width: 8, height: 1, etched: [0, 1, 4, 5], clues: [
    { type: 'sectioned', count: 2 }, { type: 'submatch' },
  ] });
  const rule = engine.rules.find(r => r.kind === 'submatch')!;
  const state = new State(engine.grid);
  assert.ok(state.narrow(state.comp(0), 3, 7));
  assert.ok(rule.propagate(state, []));
  assert.deepEqual([state.comp(0).lo, state.comp(0).hi], [4, 6]);
  assert.equal(state.comp(0).areaMask! & (1n << 5n), 0n);
  assert.ok(state.setEdge(edgeBetween(engine.grid, 0, 1), JOIN));
  assert.ok(rule.propagate(state, []));
  assert.equal(state.comp(0).hi, 4);
  const small = new State(engine.grid);
  assert.ok(small.setEdge(edgeBetween(engine.grid, 0, 1), JOIN));
  assert.ok(small.narrow(small.comp(0), 2, 2));
  assert.equal(rule.propagate(small, []), false);
});

test('Balance rounds equal bounds and forces the majority implied by minimum area', () => {
  const g = makeGrid(7, 1);
  const etched = buildEtchedMask(g, [0, 1, 4]);
  const state = new State(g);
  assert.ok(state.narrow(state.comp(2), 3, 7));
  assert.ok(new BalanceRule([{ type: 'balance', cell: 2, lean: 'equal' }], etched).propagate(state, []));
  assert.deepEqual([state.comp(2).lo, state.comp(2).hi], [4, 6]);
  const out: Deduction[] = [];
  assert.ok(new BalanceRule([{ type: 'balance', cell: 2, lean: 'etched' }], etched).propagate(state, out));
  for (const nb of [1, 3]) assert.ok(out.some(d => d.edge === edgeBetween(g, 2, nb) && d.value === JOIN));
});

test('Calipers forces the only route to the necessary extreme row or column', () => {
  for (const aspect of ['wide', 'tall'] as const) {
    const g = makeGrid(2, 2);
    const state = new State(g);
    const next = aspect === 'wide' ? 1 : 2;
    assert.ok(state.setEdge(edgeBetween(g, 3 - next, 3), WALL));
    const out: Deduction[] = [];
    assert.ok(new CalipersRule([{ type: 'calipers', cell: 0, aspect }]).propagate(state, out));
    assert.ok(out.some(d => d.edge === edgeBetween(g, 0, next) && d.value === JOIN));
  }
});

test('Area affinity accounts for non-target area and respects other rules on a path', () => {
  const engine = createEngine({ width: 4, height: 1, etched: [2, 3], clues: [
    { type: 'areaAffinity', cell: 0, material: 'etched', value: 2 },
    { type: 'replicas', cell: 0, symbol: 0 }, { type: 'replicas', cell: 1, symbol: 1 },
  ] });
  const rule = engine.rules.find(r => r instanceof AreaAffinityRule)!;
  const state = new State(engine.grid);
  assert.equal(rule.propagate(state, []), false);
  assert.equal(rule.mergeConflict(state, state.comp(0), state.comp(1)), false);
  assert.ok(state.narrow(state.comp(0), 1, 3));
  assert.equal(rule.mergeConflict(state, state.comp(0), state.comp(1)), true);
});

test('DLC witnesses preserve all verified partitions on seeded holed grids with bridges', () => {
  let seed = 971;
  const random = () => (seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 2 ** 32;
  let solvable = 0;
  for (let trial = 0; trial < 48; trial++) {
    const w = 4 + trial % 2;
    const offset = Math.floor(random() * (w - 2)) + w * Math.floor(random() * (w - 1));
    const cells = [0, 1, 2, w, w + 1, w + 2].map(c => c + offset);
    const holes = Array.from({ length: w * w }, (_, i) => i).filter(i => !cells.includes(i));
    const etched = cells.filter(() => random() < 0.5);
    const cell = cells[Math.floor(random() * cells.length)];
    const cases: Puzzle['clues'][] = [
      [{ type: 'sectioned', count: 2 }, { type: 'submatch' }],
      [{ type: 'meticulous' }, { type: 'mismatch' }],
      [{ type: 'areaAffinity', cell, material: 'etched', value: 2 }],
      [{ type: 'balance', cell, lean: random() < 0.5 ? 'etched' : 'equal' }],
      [{ type: 'anchor', cell, side: 'left' }, { type: 'calipers', cell, aspect: 'wide' }],
      [{ type: 'sectioned', count: 2 }],
    ];
    const engine = createEngine({ width: w, height: w, holes, etched, clues: cases[trial % cases.length],
      cornerBridges: trial % 4 < 2 ? [{ a: cells[0], b: cells[4] }] : [] });
    const g = engine.grid;
    // Independently enumerate edge assignments without invoking any propagator.
    const expected = new Set<string>();
    for (let mask = 0; mask < 1 << g.edges; mask++) {
      const candidate = new State(g);
      let valid = true;
      for (let e = 0; e < g.edges; e++) {
        if (!candidate.setEdge(e, mask & (1 << e) ? JOIN : WALL)) { valid = false; break; }
      }
      if (valid && verify(engine, candidate.labels())) expected.add(candidate.labels().join());
    }
    const result = solve(engine, { limit: 100 });
    assert.ok(!result.aborted && result.solutions.length < 100);
    assert.deepEqual(new Set(result.solutions.map(l => l.join())), expected, 'trial ' + trial);
    if (!expected.size) continue;
    solvable++;
    const state = initialState(engine, { propagate: false });
    assert.ok(state && propagate(engine, state));
    for (const labels of result.solutions) {
      for (let e = 0; e < g.edges; e++) if (state.edge[e]) {
        assert.equal(state.edge[e], labels[g.edgeA[e]] === labels[g.edgeB[e]] ? JOIN : WALL);
      }
    }
    const logical = solveLogically(engine, { deadlineMs: Date.now() + 100 });
    assert.ok(!logical.broken);
    if (logical.solved) assert.ok(expected.has(logical.labels!.join()));
  }
  assert.ok(solvable >= 20);
});

test('DLC frame masks and shape signatures reject only incompatible clues', () => {
  const engine = createEngine({ width: 3, height: 3, clues: [
    { type: 'anchor', cell: 4, side: 'up' }, { type: 'balloon', cell: 5, side: 'up' },
  ] });
  const state = new State(engine.grid);
  const anchor = engine.rules.find(r => r instanceof AnchorRule)!;
  assert.ok(anchor.mergeConflict(state, state.comp(4), state.comp(5)));
  assert.ok(anchor.mergeConflict(state, state.comp(5), state.comp(4)));
  const clue = { type: 'polyominoAffinity', cell: 0, material: 'etched', shape: '0,0;1,0;2,0' } as const;
  const bend = { ...clue, shape: '0,0;1,0;1,1' };
  const mask = buildEtchedMask(engine.grid, [0, 1, 2]);
  assert.equal(new PolyominoAffinityRule([clue, bend], mask).init(state), false);
  const rule = new PolyominoAffinityRule([clue, { ...bend, cell: 1 }], mask);
  assert.ok(rule.mergeConflict(state, state.comp(0), state.comp(1)));
  const compatible = new PolyominoAffinityRule([clue, { ...clue, separate: true }], mask);
  assert.ok(compatible.init(state));
});

test('Submatch with two sections requires equal totals and caps each material', () => {
  const g = makeGrid(4, 2);
  assert.equal(new SubmatchRule(buildEtchedMask(g, [0, 1]), 2).init(new State(g)), false);
  const rule = new SubmatchRule(buildEtchedMask(g, [0, 1, 2, 3]), 2);
  const state = new State(g);
  assert.ok(state.setEdge(edgeBetween(g, 0, 1), JOIN));
  assert.ok(state.narrow(state.comp(0), 2, 4));
  assert.ok(rule.mergeConflict(state, state.comp(0), state.comp(2)));
  const out: Deduction[] = [];
  assert.ok(rule.propagate(state, out));
  assert.equal(state.comp(0).lo, 4);
  assert.ok(out.some(d => d.edge === edgeBetween(g, 1, 2) && d.value === WALL));
});

test('Meticulous Match intersects pocket sizes and material capacities', () => {
  const g = makeGrid(4, 2);
  const rule = new MeticulousRule(buildEtchedMask(g, [0, 1, 2, 3]), [], { match: true });
  const state = new State(g);
  assert.ok(rule.isMatch() && rule.init(state, []));
  for (const a of [1, 5]) assert.ok(state.setEdge(edgeBetween(g, a, a + 1), WALL));
  assert.ok(rule.propagate(state, []));
  assert.equal(state.comp(0).areaMask, 20n); // two or four
  assert.ok(state.narrow(state.comp(0), 2, 2));
  assert.ok(rule.mergeConflict(state, state.comp(0), state.comp(1)));
  const uneven = new MeticulousRule(buildEtchedMask(g, [0, 1, 4, 2]), [], { match: true });
  const other = new State(g);
  assert.ok(uneven.init(other, []));
  for (const a of [1, 5]) assert.ok(other.setEdge(edgeBetween(g, a, a + 1), WALL));
  assert.ok(uneven.propagate(other, []));
  assert.equal(other.comp(0).hi, 2);
});

test('empty material affinity needs an actual placement and a path to every common cell', () => {
  const g = makeGrid(5, 1);
  const clue = { type: 'polyominoAffinity', cell: 0, material: 'etched', shape: '0,0;1,0' } as const;
  const rule = new PolyominoAffinityRule([clue], buildEtchedMask(g, [3, 4]));
  const state = new State(g), out: Deduction[] = [];
  assert.ok(rule.propagate(state, out));
  assert.equal(state.comp(0).lo, 5);
  assert.ok(out.some(d => d.value === JOIN && d.edge === edgeBetween(g, 0, 1)));
  assert.equal(new PolyominoAffinityRule([clue], buildEtchedMask(g, [2, 4])).propagate(new State(g), []), false);
});

test('Area Affinity clique cannot spend the same material twice', () => {
  const g = makeGrid(3, 2);
  const clue = { type: 'areaAffinity', cell: 0, material: 'etched', value: 1 } as const;
  const clues = [clue, { ...clue, cell: 2, value: 2 }];
  const scarce = new AreaAffinityRule(clues, buildEtchedMask(g, [3, 5]));
  assert.equal(scarce.propagate(new State(g), []), false);
  const exact = new AreaAffinityRule(clues, buildEtchedMask(g, [0, 3, 5]));
  exact.setConflictRules([exact]);
  const state = new State(g);
  assert.ok(state.narrow(state.comp(2), 1, 4));
  assert.ok(exact.propagate(state, []));
  assert.equal(state.comp(3).hi, 4);
});

test('Sectioned non-boxy lower bounds respect balance, symmetry and bridges', () => {
  for (const etched of [false, true]) for (const bridge of [false, true]) {
    const engine = createEngine({ width: 4, height: 2, etched: [0, 2, 3, 5],
      cornerBridges: bridge ? [{ a: 0, b: 5 }] : [], clues: [
        { type: 'sectioned', count: 2 }, { type: etched ? 'etchedNonBoxy' : 'pristineNonBoxy' },
        { type: 'balance', cell: 1, lean: 'equal' },
        { type: 'balance', cell: 2, lean: etched ? 'pristine' : 'etched' },
      ] });
    const state = new State(engine.grid);
    assert.ok(engine.rules.find(r => r instanceof SectionedRule)!.init(state, []));
    assert.deepEqual([0, 1, 2].map(c => state.comp(c).lo), bridge ? [2, 2, 2] : [4, 6, 7]);
  }
});

test('DLC root probes preserve exhaustive randomized Meticulous Match partitions', () => {
  let seed = 897;
  const cells = Array.from({ length: 12 }, (_, i) => i);
  for (let trial = 0; trial < 5; trial++) {
    for (let i = 11; i > 0; i--) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const j = seed % (i + 1);
      [cells[i], cells[j]] = [cells[j], cells[i]];
    }
    const engine = createEngine({ width: 4, height: 3, etched: cells.slice(0, 6),
      clues: [{ type: 'meticulous' }, { type: 'match' }] });
    assert.ok(initialState(engine)!.unknownCount >= 16);
    // Enumerate all equal-size partitions independently, fixing the least
    // remaining cell in each group to avoid permutations of region labels.
    const expected = new Set<string>(), labels = new Int32Array(12);
    function visit(rest: number, size: number, id: number) {
      if (!rest) {
        if (verify(engine, labels)) expected.add(labels.join());
        return;
      }
      const first = rest & -rest;
      for (let group = rest; group; group = (group - 1) & rest) {
        if (!(group & first)) continue;
        let n = 0;
        for (let bits = group; bits; bits &= bits - 1) n++;
        if (n !== size) continue;
        for (let i = 0; i < 12; i++) if (group & (1 << i)) labels[i] = id;
        visit(rest ^ group, size, id + 1);
      }
    }
    for (const size of [1, 2, 3, 4, 6, 12]) visit(4095, size, 0);
    const result = solve(engine, { limit: expected.size + 1 });
    assert.equal(result.aborted, false);
    assert.deepEqual(new Set(result.solutions.map(l => l.join())), expected);
    assert.equal(solve(engine, { limit: 1 }).solutions.length, 1);
  }
});

test('Meticulous cover distinguishes material patterns and skips the majority shortcut', () => {
  for (const type of ['mismatch', 'delta'] as const) for (const same of [false, true]) {
    const engine = createEngine({ width: 4, height: 1, etched: same ? [0, 3] : [0], clues: [
      { type: 'meticulous' }, { type: 'range', min: 2, max: 2 },
      type === 'delta' ? { type, edge: { a: 1, b: 2 } } : { type },
    ] });
    const state = new State(engine.grid);
    for (const c of state.comps.values()) state.narrow(c, 2, 2);
    const marks = coverSupport(engine, state, Infinity);
    assert.equal(marks.length, same ? 0 : 3);
    assert.equal(solve(engine).solutions.length, same ? 0 : 1);
  }
  const clues: Puzzle['clues'] = [{ type: 'range', min: 2 }, { type: 'mismatch' }, { type: 'sizeSeparation' },
    { type: 'areaNumber', cell: 0, value: 2 }, { type: 'areaNumber', cell: 4, value: 3 }];
  assert.ok(majoritySizes(createEngine({ width: 5, height: 1, clues })));
  assert.equal(majoritySizes(createEngine({ width: 5, height: 1, clues: [...clues, { type: 'meticulous' }] })), undefined);
});

test('Meticulous placement hooks exclude self and distinguish adjacency, pair polarity and quotas', () => {
  const g = makeGrid(6, 1), state = new State(g);
  state.setEdge(0, JOIN);
  state.setEdge(1, WALL);
  const edge = { a: 1, b: 2 };
  function reject(opts: MeticulousOptions, cells: number[], material = [0, 2, 4]) {
    const rule = new MeticulousRule(buildEtchedMask(g, material), [], opts);
    assert.ok(rule.init(state, []));
    const inside = new Int32Array(6);
    for (const c of cells) inside[c] = 1;
    return rule.placementConflict(state, state.comp(cells[0]), cells, inside, 1);
  }
  assert.ok(!reject({ mismatch: true }, [0, 1]));
  assert.ok(reject({ mismatch: true }, [4, 5]));
  assert.ok(!reject({ mingle: true }, [4, 5]));
  assert.ok(reject({ mingle: true }, [2, 3]));
  assert.ok(reject({ match: true }, [2]));
  assert.ok(reject({ match: true }, [2, 3, 4, 5]));
  assert.ok(!reject({ match: true }, [2, 3]));
  for (const same of [false, true]) {
    const opts: MeticulousOptions = same ? { gemini: [{ type: 'gemini', edge }] } : { delta: [{ type: 'delta', edge }] };
    assert.equal(reject(opts, [2, 3]), !same);
    assert.equal(reject(opts, [2, 3], [0]), same);
    assert.ok(reject(opts, [0, 1, 2]));
  }
  const pair = new State(makeGrid(4, 1));
  pair.setEdge(1, WALL);
  for (const c of pair.comps.values()) pair.narrow(c, 2, 2);
  assert.equal(pairedOutlines(pair, 1, 2, Infinity, buildEtchedMask(pair.grid, [0]))?.length, 0);
  assert.equal(pairedOutlines(pair, 1, 2, Infinity, buildEtchedMask(pair.grid, [0, 3]))?.length, 1);
  assert.equal(pairedOutlines(pair, 1, 2, 0), undefined);
});

test('Etched precision rejects empty pockets, joins indivisible cuts and fills a single-region pocket', () => {
  const g = makeGrid(4, 1);
  const rule = (cells: number[]) => new EtchedPrecisionRule([{ type: 'etchedPrecision', count: 2 }], buildEtchedMask(g, cells));
  const cut = new State(g);
  cut.setEdge(1, WALL);
  assert.equal(rule([0, 1]).propagate(cut, []), false);
  const marks: Deduction[] = [];
  assert.ok(rule([0, 1, 2, 3]).propagate(new State(g), marks));
  assert.deepEqual([...new Set(marks.filter(d => d.value === JOIN).map(d => d.edge))].sort(), [0, 2]);
  const square = makeGrid(2, 2), out: Deduction[] = [];
  assert.ok(rule([0, 3]).propagate(new State(square), out));
  assert.equal(new Set(out.filter(d => d.value === JOIN).map(d => d.edge)).size, 4);
  const blocked = new State(square);
  blocked.setEdge(0, WALL);
  assert.equal(rule([0, 3]).propagate(blocked, []), false);
});

test('Sectioned counts internal material edges including extra edges and removes cut edges from both sides', () => {
  for (const extra of [false, true]) {
    const g = extra ? makeGrid(5, 1, [2], [[1, 3]]) : makeGrid(4, 1);
    const rule = new SectionedRule([{ type: 'sectioned', count: 2 }], buildEtchedMask(g, [0, 1]));
    const state = new State(g), out: Deduction[] = [];
    assert.ok(rule.propagate(state, out));
    assert.ok(out.some(d => d.edge === edgeBetween(g, 1, extra ? 3 : 2) && d.value === JOIN));
    for (const c of state.comps.values()) state.narrow(c, 1, 2);
    assert.equal(rule.propagate(state, []), false);
  }
});

test('Submatch checks section divisibility, material balance and bounded section sums', () => {
  const g = makeGrid(6, 1);
  for (const k of [2, 3]) {
    const rule = new SubmatchRule(buildEtchedMask(g, [0, 1, 4]), k);
    const out: Deduction[] = [];
    assert.ok(rule.propagate(new State(g), out));
    assert.ok(out.some(d => d.edge === 1 && d.value === JOIN));
    const cut = new State(g);
    cut.setEdge(1, WALL);
    assert.equal(rule.propagate(cut, []), false);
  }
  const state = new State(g);
  for (const c of state.comps.values()) state.narrow(c, 4, 4);
  assert.equal(new SubmatchRule(buildEtchedMask(g, [0, 2, 4]), 2).propagate(state, []), false);
  assert.ok(new SubmatchRule(buildEtchedMask(g, [])).propagate(new State(g), []));
});

test('Selective root passes preserve all verified partitions on seeded small boards', () => {
  let seed = 93;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0);
  for (let trial = 0; trial < 10; trial++) {
    const etched = Array.from({ length: 6 }, (_, i) => i).filter(() => random() >>> 31);
    const cell = random() % 6;
    const cases: Puzzle['clues'][] = [
      [{ type: 'meticulous' }, { type: 'mismatch' }, { type: 'range', max: 4 }],
      [{ type: 'balance', cell, lean: 'equal' }, { type: 'range', max: 6 }],
      [{ type: 'match' }, { type: 'replicas', cell, symbol: 0 }],
      [{ type: 'anchor', cell, side: 'left' }],
      [{ type: 'boxy' }, { type: 'solitude' }, { type: 'calipers', cell, aspect: 'wide' },
        { type: 'calipers', cell: (cell + 3) % 6, aspect: 'wide' }],
      [{ type: 'meticulous' }, { type: 'gemini', edge: { a: 1, b: 4 } }],
      [{ type: 'sectioned', count: 2 }, { type: 'submatch' }],
      [{ type: 'etchedPrecision', count: 2 }],
    ];
    for (const clues of cases) exhaustiveDlc({ width: 3, height: 2, etched, clues });
  }
});

test('Official DLC selective roots preserve verified witnesses and known multiple solutions', () => {
  const multiple = ['ANC-026', 'BAL-030'];
  const auditedUnique = ['AFF-035', 'BLO-016', 'CAL-029', 'TSQ-002', 'TSQ-019', 'XB-057'];
  for (const id of ['CAL-055', 'CAL-056', 'MET-056', 'ANC-008', 'REP-067', 'BAL-036', 'TSQ-039',
    'MET-039', 'MET-041', 'MET-043', 'MET-054', ...auditedUnique, ...multiple]) {
    const file = 'dlc-puzzle-json/' + id.split('-')[0] + '/' + id + '.json';
    const engine = createEngine(JSON.parse(readFileSync(file, 'utf8')).levels[0].puzzle);
    // MET-043 has a verified witness but exhaustive uniqueness is expensive.
    const result = solve(engine, { limit: id === 'MET-043' ? 1 : 2, deadlineMs: Date.now() + 30000 });
    assert.equal(result.aborted, false, id);
    assert.equal(result.solutions.length, multiple.includes(id) ? 2 : 1, id);
    for (const labels of result.solutions) assert.ok(verify(engine, labels), id);
  }
});

test('Official FIN boards accept independently solved partitions', () => {
  // Each letter identifies one region. Dots mark holes.
  const solutions = {
    'FIN-001': [
      '....ABBBB..',
      '....ACCCCCD',
      'EFFAACGHHCD',
      'EFFAICGHHCD',
      'EEF.IGG.HCD',
      'JEFFIG.CHCK',
      'J.LFI.CCCCK',
      'JJLFFFCCMKK',
      'JLL...MMMKK',
    ],
    'FIN-006': [
      '....ABBBCCC....',
      '....ABDDCEE....',
      '....ADBEECE....',
      '....DDFFCCG....',
      'HHIDDJJFCGGGKLK',
      'HHIIMJNJCGGKKLK',
      'OIHMMNJJGCLLLKK',
      'OHHMNNPGGLLQQRR',
      'OSNNNTPTTLUUQUR',
      'ONSSNPTTLTTUUQR',
      'ONSSNPLLLVTTUQQ',
      '....NPLWVVT....',
      '....XXLWVYY....',
      '....LLXWYVV....',
      '....WWWWYYV....',
    ],
  };
  for (const [id, rows] of Object.entries(solutions)) {
    const file = 'dlc-puzzle-json/FIN/' + id + '.json';
    const puzzle = JSON.parse(readFileSync(file, 'utf8')).levels[0].puzzle;
    assert.equal(rows.length, puzzle.height, id);
    assert.ok(rows.every(row => row.length === puzzle.width), id);
    const labels = Int32Array.from([...rows.join('')], c => c === '.' ? -1 : c.charCodeAt(0) - 65);
    assert.ok(verify(createEngine(puzzle), labels), id);
  }
});

test('Meticulous rejects incompatible marker outlines on the earlier MET-041 transcription', () => {
  const puzzle = JSON.parse(readFileSync('dlc-puzzle-json/MET/MET-041.json', 'utf8')).levels[0].puzzle;
  // Move the etching from (row 5, column 4) back to (row 2, column 5).
  puzzle.etched = puzzle.etched.filter((cell: number) => cell !== 54).concat(25);
  const result = solve(createEngine(puzzle), { limit: 1, deadlineMs: Date.now() + 30000 });
  assert.equal(result.aborted, false);
  assert.equal(result.solutions.length, 0);
});

test('DLC whole regions and shallow probes retain every domino tiling with preference', () => {
  for (const [width, height, expected] of [[2, 2, 2], [4, 3, 11]]) {
    const engine = createEngine({ width, height, clues: [
      { type: 'anchor', cell: 0, side: 'up' }, { type: 'range', min: 2, max: 2 },
    ] });
    const prefer = Int32Array.from({ length: width * height }, (_, i) => i >> 1);
    const r = solve(engine, { limit: 100, prefer });
    assert.equal(r.aborted, false);
    assert.equal(new Set(r.solutions.map(l => l.join())).size, expected);
    assert.equal(r.solutions.length, expected);
    assert.ok(r.solutions.every(l => verify(engine, l)));
    assert.equal(solve(engine, { limit: 2, prefer }).solutions.length, 2);
  }
});

test('Replica catalogs preserve shared regions and exclude singleton keys across symbols', () => {
  const clue = (cell: number, symbol = 1) => ({ type: 'replicas' as const, cell, symbol });
  const g = makeGrid(5, 1), state = new State(g);
  state.setEdge(edgeBetween(g, 0, 1), WALL);
  state.setEdge(edgeBetween(g, 2, 3), WALL);
  const out: Deduction[] = [];
  assert.ok(new ReplicasRule([clue(0), clue(1, 2), clue(2, 2), clue(3, 2)]).propagate(state, out));
  for (const a of [1, 3]) assert.ok(out.some(d => d.edge === edgeBetween(g, a, a + 1) && d.value === JOIN));
  const corridor = makeGrid(68, 1, [65]), long = new State(corridor);
  long.narrow(long.comp(66), 2, 2);
  const marks: Deduction[] = [];
  assert.ok(new ReplicasRule([clue(0), clue(66)]).propagate(long, marks));
  assert.ok(marks.some(d => d.edge === edgeBetween(corridor, 0, 1) && d.value === JOIN));
  assert.ok(marks.some(d => d.edge === edgeBetween(corridor, 1, 2) && d.value === WALL));
  const puzzle: Puzzle = { width: 5, height: 1, holes: [2], etched: [0],
    clues: [clue(0), clue(3), { type: 'meticulous' }] };
  assert.equal(solve(puzzle).solutions.length, 0);
  assert.equal(solve({ ...puzzle, etched: [0, 3] }).solutions.length, 2);
});

test('Anchor Steiner cost counts a shared junction once and respects holes and bridges', () => {
  for (const [g, cell, size] of [
    [makeGrid(3, 3), 4, 3],
    [makeGrid(5, 5, [2]), 12, 4],
    [makeGrid(5, 5, [2], [[12, 6]]), 12, 4],
    [makeGrid(3, 3, [], [[4, 0]]), 4, 2],
  ] as const) {
    const rule = new AnchorRule([{ type: 'anchor', cell, side: 'up' }, { type: 'anchor', cell, side: 'left' }]);
    const state = new State(g), out: Deduction[] = [];
    assert.ok(rule.propagate(state, out));
    assert.equal(state.comp(cell).lo, size);
    assert.equal(out.filter(d => d.value === JOIN).length, 0);
    const capped = new State(g);
    capped.narrow(capped.comp(cell), 1, size - 1);
    assert.equal(rule.propagate(capped, []), false);
  }
});

test('Calipers filters Boxy before rectangle caps and detects incompatible clues', () => {
  const engine = createEngine({ width: 20, height: 20, clues: [
    { type: 'boxy' }, { type: 'calipers', cell: 210, aspect: 'equal' },
    { type: 'calipers', cell: 211, aspect: 'wide' },
  ] });
  const box = engine.rules.find(r => r.kind === 'boxy') as import('../src/engine/rules/boxy.ts').BoxyRule;
  const state = new State(engine.grid);
  const rects = box.ownerRectangles(state, 210);
  assert.ok(rects?.length && rects.every(c => regionAspect(20, c) === 'equal'));
  state.setEdge(edgeBetween(engine.grid, 210, 211), JOIN);
  assert.deepEqual(box.ownerRectangles(state, 210), []);
});

test('DLC cached one-pass hypothesis still reaches fixpoint and counts settled edges', async () => {
  const { allDeductions } = await import('../src/engine/logical.ts');
  const engine = createEngine({ width: 6, height: 1, clues: [{ type: 'anchor', cell: 0, side: 'up' }] });
  const anchor = engine.rules.find(r => r.kind === 'anchor')!;
  anchor.propagate = (state, out) => {
    if (state.edge[0] !== JOIN) return true;
    if (state.edge[3] === WALL) return false;
    for (const edge of [1, 2, 3]) out.push({ edge, value: WALL, technique: 'anchor-distance', tier: 2 });
    return true;
  };
  const marks = allDeductions(engine, new State(engine.grid));
  assert.ok(marks?.some(d => d.edge === 0 && d.value === WALL && d.technique === 'bifurcation' && d.tier === 5));
  const { buildWalkthrough } = await import('../src/engine/walkthrough.ts');
  const puzzle = JSON.parse(readFileSync('dlc-puzzle-json/BLO/BLO-012.json', 'utf8')).levels[0].puzzle;
  const logical = solveLogically(puzzle), trace = buildWalkthrough(puzzle);
  assert.ok(logical.solved && trace.solved && !trace.usedSearchFallback);
  for (let i = 1; i < trace.steps.length; i++) assert.deepEqual(trace.steps[i].beforeEdges, trace.steps[i - 1].afterEdges);
});

test('joint Submatch completes unsealed rotated dominoes around holes and respects extra edges', () => {
  for (const bridge of [false, true]) {
    // Either a horizontal and vertical domino or two diagonal dominoes.
    const g = bridge ? makeGrid(3, 2, [2, 3], [[0, 4], [1, 5]]) : makeGrid(3, 2, [3, 4]);
    const state = new State(g);
    const rule = new SubmatchRule(buildEtchedMask(g, bridge ? [0, 4] : [0, 1]), 2);
    assert.ok(state.setEdge(edgeBetween(g, 1, bridge ? 4 : 2), JOIN));
    assert.ok(state.narrow(state.comp(1), 4, 4));
    const marks: Deduction[] = [];
    assert.ok(rule.propagate(state, marks));
    const joint = marks.filter(d => d.technique === 'submatch-place');
    if (bridge) assert.ok(!joint.some(d => d.value === JOIN));
    else assert.ok(joint.some(d => d.edge === edgeBetween(g, 2, 5) && d.value === JOIN));
    const small: Deduction[] = [];
    assert.ok(rule.propagate(state, small, undefined, true));
    assert.ok(!small.some(d => d.technique === 'submatch-place'));
  }
});

test('joint Submatch discards truncated catalogs', () => {
  const grid = makeGrid(6, 6);
  const state = new State(grid);
  assert.ok(state.setEdge(edgeBetween(grid, 14, 15), JOIN));
  assert.ok(state.narrow(state.comp(14), 2, 12));
  const etched = Array.from({ length: 36 }, (_, i) => i).filter(i => i % 6 < 3);
  const marks: Deduction[] = [];
  assert.ok(new SubmatchRule(buildEtchedMask(grid, etched), 2).propagate(state, marks));
  assert.ok(!marks.some(d => d.technique === 'submatch-place'));
});

function exhaustiveDlc(puzzle: Puzzle) {
  const engine = createEngine(puzzle);
  const labels = new Int32Array(engine.grid.cells).fill(-1);
  const expected = new Set<string>();
  function visit(cell: number, next: number) {
    if (cell === labels.length) {
      if (verify(engine, labels)) expected.add(labels.join());
      return;
    }
    if (!engine.grid.active[cell]) return visit(cell + 1, next);
    for (let id = 0; id <= next; id++) {
      labels[cell] = id;
      visit(cell + 1, Math.max(next, id + 1));
    }
  }
  visit(0, 0);
  const result = solve(engine, { limit: expected.size + 2 });
  assert.equal(result.aborted, false);
  assert.deepEqual(new Set(result.solutions.map(l => l.join())), expected, JSON.stringify(puzzle));
  assert.equal(result.solutions.length, expected.size);
  return { engine, expected, solutions: result.solutions };
}

test('DLC shallow Rose and adaptive ordering preserve every partition and preferred branch', () => {
  const { engine, expected, solutions } = exhaustiveDlc({ width: 3, height: 3, clues: [
    { type: 'meticulous' }, { type: 'rose', symbolCount: 2, symbols: [
      { cell: 0, symbol: 0 }, { cell: 2, symbol: 0 }, { cell: 6, symbol: 1 }, { cell: 8, symbol: 1 },
    ] },
  ] });
  assert.ok(expected.size > 1);
  const prefer = solutions[solutions.length - 1];
  const ordered = solve(engine, { limit: expected.size + 1, prefer });
  assert.deepEqual(ordered.solutions[0], prefer);
  assert.deepEqual(new Set(ordered.solutions.map(l => l.join())), expected);
});

test('seeded DLC combinations agree with exhaustive connected partitions', () => {
  let seed = 1703;
  const pick = (n: number) => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 8) % n;
  for (let trial = 0; trial < 10; trial++) {
    const etched = [0, 1, 2, 3, 4, 5].filter(() => pick(2));
    const board = { width: 3, height: 2, etched };
    const a = pick(2) + 3 * pick(2), edge = { a, b: a + 1 };
    for (const type of ['mismatch', 'match', 'gemini', 'delta', 'replicas'] as const) {
      exhaustiveDlc({ ...board, clues: [{ type: 'meticulous' }, ...(
        type === 'replicas' ? [{ type, cell: a, symbol: 0 }, { type, cell: a + 1, symbol: pick(2) }] :
        type === 'gemini' || type === 'delta' ? [{ type, edge }] : [{ type }])] });
    }
    exhaustiveDlc({ ...board, holes: [pick(3)], clues: [{ type: 'anchor', cell: 3 + pick(3), side: 'up' }] });
    exhaustiveDlc({ ...board, clues: [{ type: 'sectioned', count: 2 },
      { type: 'crossbridge', x: 1 + pick(2), y: 1, pair: pick(2) ? 'main' : 'anti' }] });
    for (const count of [2, 3]) exhaustiveDlc({ ...board, clues: [
      { type: 'sectioned', count }, { type: 'submatch' }, { type: 'nonBoxy' },
    ] });
  }
});

test('New DLC glass rules and crossing routes survive clue removal and independent solving', () => {
  for (const rule of ['crossbridge', 'etchedRange', 'pristineRange', 'pristineBoxy', 'pristineNonBoxy'] as const) {
    const result = generate({ width: 5, height: 5, rules: ['areaNumber',rule], walls: true,
      seed: 798, attempts: 60, maxMs: 8000 });
    assert.ok(result, rule);
    const engine = createEngine(result.puzzle);
    assert.ok(result.puzzle.clues.some(c => c.type === rule), rule);
    assert.ok(verify(engine, result.solution), rule);
    if (rule === 'crossbridge') assert.equal(engine.grid.extraEdges?.length, 2);
    else assert.ok(result.puzzle.etched?.length && result.puzzle.etched.length < engine.grid.activeCount);
    const search = solve(engine, { limit: 2 });
    assert.ok(!search.aborted && search.solutions.length === 1, rule);
    assert.ok(solveLogically(engine).solved, rule);
  }
});
