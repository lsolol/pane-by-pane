import test from 'node:test';
import assert from 'node:assert/strict';
import { createEngine, verify } from '../src/engine/engine.ts';
import { solve } from '../src/engine/solver.ts';
import { solveLogically } from '../src/engine/logical.ts';
import { generate, pairwiseRuleConflict, ruleConflict } from '../src/engine/generator/generate.ts';
import { parsePresetPack } from '../src/presets.ts';
import { JOIN, State } from '../src/engine/state.ts';
import { CrossbridgeRule, buildEtchedMask, materialSections, regionAspect, touchesFrameSide, translationKey } from '../src/engine/rules/dlc.ts';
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
  assert.equal(DLC_GENERATOR_RULES.length, 14);
  for (const [size, min, max, expectedFamilies] of [['small', 4, 6, 13], ['medium', 7, 8, 11], ['large', 12, 20, 7]] as const) {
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
      assert.ok(!opts.rules.includes('crossbridge'));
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
