import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEngine, verify, type Step } from '../src/engine/engine.ts';
import { difficultyScore, SKILL_WEIGHT, TECHNIQUE_LABELS, solveLogically, starsFor } from '../src/engine/logical.ts';
import { vector, spatial } from '../src/engine/difficultyFeatures.ts';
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
test('high-skill breadth adds a bounded bonus once per distinct technique', () => {
  const once = [...steps, step({ bifurcation: 1 })];
  assert.ok(Math.abs(score(once) - score(steps) - 0.08) < 1e-12);
  assert.equal(score([...once, step({ bifurcation: 9 })]), score(once));
});
test('plain, guided and capped solves preserve the entire proof and accepted table evidence', () => {
  assert.ok(full.solved && full.labels);
  assert.ok(full.telemetry?.width && full.telemetry.cases);
  assert.deepEqual(full.telemetry.direct, [15, 15]);
  assert.deepEqual(full.telemetry.look, [15, 15]);
  assert.equal(full.difficulty, score(full.steps));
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
  assert.equal(starsFor(legacy(step({ unknown: 5 }))), 2);
  assert.equal(legacy(step({ 'size-full': 1 })), 1 + 1.5 * SKILL_WEIGHT['size-full']);
  assert.equal(legacy(step({ 'cover-table': 3, bifurcation: 4 })), 4.85 + 0.08);
});
test('empty and singleton playable sets stay finite', () => {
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

test('long direct proofs and a winding single-exit corridor stay easy', () => {
  for (const n of [12, 15]) {
    const clues = Array.from({ length: n * n }, (_, cell) => ({ type: 'areaNumber' as const, cell, value: 1 }));
    const r = solveLogically({ width: n, height: n, clues });
    assert.ok(r.solved);
    assert.equal(r.deductions, 2 * n * (n - 1));
    assert.equal(r.stars, 1);
  }
  const walls = [];
  for (let i = 0; i < 210; i++)
    if (i % 15 !== (Math.floor(i / 15) % 2 ? 0 : 14)) walls.push({ a: i, b: i + 15 });
  const clues = Array.from({ length: 15 }, (_, i) =>
    ({ type: 'areaNumber' as const, cell: i * 15 + (i % 2 ? 14 : 0), value: 15 }));
  const r = solveLogically({ width: 15, height: 15, walls, clues });
  assert.ok(r.solved);
  assert.deepEqual(r.techniques, { 'fixed-wall': 196, 'forced-exit': 210, 'size-full': 14 });
  assert.equal(r.stars, 2);
});

test('each direct band is invariant under board size and 500 repetitions', () => {
  assert.deepEqual(Object.keys(SKILL_WEIGHT).sort(), Object.keys(TECHNIQUE_LABELS).sort());
  const large = createEngine({ width: 15, height: 15, clues: [] });
  const edges = [0, 0.35, 0.75, 1.5];
  for (let band = 1; band <= 3; band++) {
    const skills = Object.entries(SKILL_WEIGHT).filter(([, w]) => w >= edges[band - 1] && w < edges[band]);
    const trace = skills.map(([key]) => step({ [key]: 1 }));
    for (const s of trace) assert.equal(starsFor(score([s])), band);
    const repeated = Array.from({ length: 500 }, () => trace).flat();
    const result = difficultyScore({ ...full, steps: repeated }, large);
    assert.equal(result, score(trace));
    assert.equal(starsFor(result), band);
    assert.ok(result <= [0, 1.45, 2.35, 3.35][band]);
  }
});

test('proof depth, comparison width and case thresholds on a small board', () => {
  const stars = (key: string, evidence = {}, tier = 6) => starsFor(difficultyScore({
    ...full, steps: [{ ...step({ [key]: 1 }), tier }], telemetry: { width: 0, cases: 0, ...evidence },
  }, engine));
  assert.equal(stars('lookahead'), 4);
  for (const cases of [4, 5]) for (const key of ['junction-cases', 'region-cases'])
    assert.equal(stars(key, { cases }), cases);
  assert.equal(stars('region-cases', { cases: 12, caseBranches: 4 }), 4);
  assert.equal(stars('match-cases'), 5);
  for (const maxInner of [0, 2, 3, 4, 6, 10, 11, 12])
    assert.equal(stars('bifurcation', { maxInner }), maxInner <= 3 ? 5 : maxInner <= 10 ? 6 : 7);
  assert.equal(stars('bifurcation'), 5);
  for (const tier of [4, 5, 6]) {
    const steps = [{ ...step({ bifurcation: 1 }), tier }, { ...step({ 'size-full': 1 }), tier: 6 }];
    assert.equal(starsFor(difficultyScore({ ...full, steps, telemetry: undefined }, engine)), tier + 1);
  }
  assert.equal(stars('edge-links'), 6);
  for (const key of ['both-ways', 'bifurcation']) {
    assert.equal(stars(key, { maxNestedDepth: 1 }), 5);
    assert.equal(stars(key, { maxNestedDepth: 2 }), 7);
  }
  for (const key of ['strip-support', 'cover-table', 'owner-cases', 'boundary-table', 'compass-paths', 'rose-paths'])
    for (const width of [1, 16, 17, 24, 63, 64, 80])
      assert.equal(stars(key, { width }), width <= 16 ? 5 : width < 64 ? 6 : 7);
});

test('timeouts and contradictions never masquerade as genuine stalls', () => {
  const timed = solveLogically(board, { deadlineMs: 0 });
  assert.ok(timed.telemetry?.timedOut);
  for (const key of ['size-full', 'forced-exit']) {
    const steps = [step({ [key]: 1 })];
    assert.equal(difficultyScore({ ...timed, steps }, engine), score(steps));
    assert.equal(difficultyScore({ ...timed, steps, telemetry: undefined, broken: true }, engine), score(steps));
  }
  const stall = solveLogically({ width: 2, height: 1, clues: [] });
  assert.ok(!stall.solved && !stall.broken && !stall.telemetry?.timedOut);
  assert.equal(stall.difficulty, 7);
});

test('immediate Compass contradictions take precedence over an owner table', () => {
  // Zone3/6-compass-main/0083 has 56 unknown edges after direct propagation.
  const readings = [
    [8, 2, -1, 2, -1], [10, 2, -1, 2, 0], [12, 0, -1, -1, 3],
    [22, 0, -1, 1, -1], [24, 0, 0, 1, 1], [26, -1, 1, -1, 1],
    [36, -1, 3, 1, -1], [38, -1, 4, 3, 0], [40, -1, 0, -1, 2],
  ];
  const puzzle: Puzzle = { width: 7, height: 7, clues: [{ type: 'solitude' },
    ...readings.map(([cell, up, down, left, right]) => ({ type: 'compass' as const, cell, up, down, left, right })),
  ] };
  const immediate = solveLogically(puzzle, { allowBifurcation: false });
  assert.ok(immediate.solved && immediate.techniques.lookahead);
  assert.equal(immediate.stars, 4);
  assert.deepEqual(solveLogically(puzzle), immediate);
  assert.deepEqual(solveLogically(puzzle, { deadlineMs: Date.now() + 5000 }), immediate);
});
