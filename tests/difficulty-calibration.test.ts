import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEngine, verify, type Step } from '../src/engine/engine.ts';
import { difficultyScore, SKILL_WEIGHT, solveLogically, starsFor } from '../src/engine/logical.ts';
import { vector, spatial } from '../src/engine/difficultyFeatures.ts';
import { infer } from '../src/engine/difficultyModel.ts';
import type { Puzzle } from '../src/engine/types.ts';

const board: Puzzle = {
  width: 5,
  height: 5,
  clues: [{ type: 'mismatch' }, { type: 'boxy' }],
  holes: [0, 1, 5, 6, 7, 8, 16, 17, 18, 23],
};
const engine = createEngine(board);
const full = solveLogically(engine);
function step(techniques: Step['techniques']): Step {
  return { tier: 3, edges: 1, techniques };
}
const steps = [step({ 'size-full': 1, lookahead: 3 }), step({ 'cover-table': 1 })];
const score = (trace: Step[]) => difficultyScore({ ...full, steps: trace }, engine);

test('only positive technique presence matters across counts, order and batching', () => {
  const base = score(steps);
  const changed = steps.map((s) => ({
    ...s,
    tier: 6,
    edges: 999,
    techniques: Object.fromEntries(Object.keys(s.techniques).map((k) => [k, 999])),
  }));
  const split = changed.flatMap((s) => Object.keys(s.techniques).map((k) => step({ [k]: 1 }))).reverse();
  for (const trace of [
    changed,
    changed.concat(changed),
    split,
    [step(Object.assign({}, ...split.map((s) => s.techniques)))],
  ]) {
    const r = { ...full, steps: trace, deductions: 999, bifurcations: 98, maxTier: 0 };
    assert.equal(difficultyScore(r, engine), base);
  }
  assert.deepEqual(
    vector({ ...full, steps: [step({ 'size-full': 0, bifurcation: 0 })] }, board, SKILL_WEIGHT),
    vector({ ...full, steps: [] }, board, SKILL_WEIGHT),
  );
});
test('board metadata and requested rating have no influence', () => {
  const other = {
    ...board,
    id: 'x',
    pack: 'other',
    officialDifficulty: 7,
    stars: [6, 7],
    seed: 432,
    targetStars: 7,
    solution: [1],
    name: 'custom',
    extra: true,
  };
  assert.equal(difficultyScore(full, createEngine(other)), full.difficulty);
});
test('bifurcation adds one fixed increment regardless of repeats', () => {
  const once = [...steps, step({ bifurcation: 1 })];
  assert.ok(Math.abs(score(once) - score(steps) - 1.14 * 0.14) < 1e-12);
  assert.equal(score([...once, step({ bifurcation: 9 })]), score(once));
});
test('plain, guided and capped solves preserve the entire proof and accepted table evidence', () => {
  assert.ok(full.solved && full.labels);
  assert.ok(full.telemetry?.width && full.telemetry.cases);
  assert.deepEqual(full.telemetry.direct, [15, 15]);
  assert.deepEqual(full.telemetry.look, [15, 15]);
  assert.equal(full.difficulty, infer(vector(full, board, SKILL_WEIGHT)));
  assert.equal(full.stars, starsFor(full.difficulty));
  for (const opts of [{ knownSolution: full.labels }, { maxStars: full.stars }, { maxStars: 1 }]) {
    assert.deepEqual(solveLogically(board, opts), full);
  }
  const ambiguous = createEngine({ width: 2, height: 1, clues: [] });
  const knownSolution = Int32Array.of(0, 0);
  const guided = solveLogically(ambiguous, { knownSolution });
  assert.ok(guided.altSolution && verify(ambiguous, guided.altSolution));
  assert.notEqual(guided.altSolution[0], guided.altSolution[1]);
  assert.equal(guided.difficulty, solveLogically(ambiguous).difficulty);
});
test('stars use inclusive half-star cutoffs and clamp to 1–7', () => {
  assert.equal(starsFor(-Infinity), 1);
  for (let i = 1; i <= 6; i++) {
    assert.equal(starsFor(i + 0.4999), i);
    assert.equal(starsFor(i + 0.5), i + 1);
  }
  assert.equal(starsFor(Infinity), 7);
});
test('legacy traces without telemetry use only peak skill and bifurcation', () => {
  const legacy = (...steps: Step[]) => difficultyScore({ steps, maxTier: 6, solved: true }, engine);
  assert.equal(legacy(), 1);
  assert.equal(legacy(step({ unknown: 5 })), 1 + 1.8 * 0.5);
  assert.equal(legacy(step({ 'size-full': 1 })), 1 + 1.8 * SKILL_WEIGHT['size-full']);
  assert.equal(legacy(step({ 'cover-table': 3, bifurcation: 4 })), 1 + 4.4 + 4.5);
});
test('empty and singleton playable sets and missing model keys stay finite', () => {
  assert.ok(Number.isFinite(infer({})));
  assert.equal(infer({}), infer({ bif: 0 }));
  for (const holes of [[0], []]) {
    const p = { width: 1, height: 1, holes, clues: [] };
    const r = solveLogically(p);
    assert.ok(Object.values(vector(r, p, SKILL_WEIGHT)).every(Number.isFinite));
    assert.ok(Number.isFinite(r.difficulty));
    assert.ok(r.stars >= 1 && r.stars <= 7);
  }
});
test('unsolved results cannot supply partition features through labels or guidance', () => {
  const r = { ...full, solved: false, knownSolution: full.labels };
  const keys = (solved: boolean) =>
    Object.keys(vector({ ...r, solved }, board, SKILL_WEIGHT)).filter((k) => k.startsWith('r.'));
  assert.equal(keys(true).length, 7);
  assert.deepEqual(keys(false), []);
});
test('fixed walls block multi-source clue distances', () => {
  const p: Puzzle = {
    width: 6,
    height: 1,
    clues: [
      { type: 'areaNumber', cell: 0, value: 1 },
      { type: 'areaNumber', cell: 1, value: 1 },
    ],
  };
  const open = spatial(p),
    blocked = spatial({ ...p, walls: [{ a: 2, b: 3 }] });
  assert.equal(open['geo.far'], 4);
  assert.equal(blocked['geo.far'], 1);
  assert.ok(blocked['geo.distance'] < open['geo.distance']);
  assert.equal(open['geo.unreachable'], 0);
  assert.equal(blocked['geo.unreachable'], 0.5);
});
