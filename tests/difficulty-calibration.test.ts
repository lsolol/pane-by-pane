import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nestedCases } from '../src/engine/nestedCases.ts';
import { JOIN, WALL, State } from '../src/engine/state.ts';
import { apply, combineInner, newInner, recordDifficulty, createEngine, verify, type DifficultyTelemetry, type Step } from '../src/engine/engine.ts';
import { allDeductions, difficultyScore, SKILL_WEIGHT, TECHNIQUE_LABELS, solveLogically, starsFor } from '../src/engine/logical.ts';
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
  const once = [...steps, step({ 'junction-cases': 1 })];
  assert.ok(Math.abs(score(once) - score(steps) - 0.08) < 1e-12);
  assert.equal(score([...once, step({ 'junction-cases': 9 })]), score(once));
});
test('plain, guided and capped solves preserve the entire proof and accepted branch evidence', () => {
  assert.ok(full.solved && full.labels);
  assert.ok(full.telemetry?.bifCog && full.telemetry.cases);
  assert.equal(full.telemetry.width, 0);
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
  assert.equal(legacy(step({ 'cover-table': 3, bifurcation: 4 })), 4.65 + 0.08);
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

function rating(key: string, evidence: Partial<DifficultyTelemetry> = {}, tier = 6) {
  return difficultyScore({
    ...full, steps: [{ ...step({ [key]: 1 }), tier }], telemetry: { width: 0, cases: 0, ...evidence },
  }, engine);
}

test('lookahead distinguishes immediate and substantive checks even on a repeated 15x15 trace', () => {
  const large = createEngine({ width: 15, height: 15, clues: [] });
  for (const lookSubstantive of [false, true]) {
    const steps = Array.from({ length: 500 }, () => step({ lookahead: 1 }));
    const telemetry = { width: 0, cases: 0, lookSubstantive };
    assert.equal(difficultyScore({ ...full, steps, telemetry }, large), lookSubstantive ? 3.65 : 3.40);
  }
  // A contradiction during the rule check itself emits no edge deductions.
  for (const kind of ['size-full', 'region-options']) {
    const e = createEngine({ width: 2, height: 1, clues: [] });
    e.rules.push({ kind, init: () => true, propagate: s => s.edge[0] !== JOIN, check: () => true });
    const result = solveLogically(e);
    assert.equal(result.telemetry?.lookSubstantive, kind === 'region-options');
  }
});

test('only accepted marks count, and substantive techniques deduplicate within a round', () => {
  const state = new State(createEngine({ width: 15, height: 15, clues: [] }).grid);
  const innerRef = newInner(), settledRef = { count: 0 };
  const round = (...names: string[]) => apply(state,
    names.map((technique, i) => ({ technique, edge: settledRef.count + i, value: WALL, tier: 2 })),
    { innerRef, settledRef });
  for (let i = 0; i < 10; i++) assert.ok(round('forced-exit', 'size-full', 'loopy-parity'));
  assert.equal(innerRef.lightRounds, 10);
  assert.equal(innerRef.cogRounds, 0);
  assert.equal(rating('bifurcation', { bifCog: innerRef, maxInner: 500 }), 4.20);
  assert.equal(rating('both-ways', { bothCog: combineInner(innerRef, innerRef) }), 4.10);
  const cached = newInner(innerRef);
  assert.ok(round('forced-exit', 'region-options', 'region-options'));
  assert.equal(innerRef.lightRounds, 10);
  assert.equal(innerRef.cogEvents, 1);
  assert.equal(rating('bifurcation', { bifCog: innerRef }), 4.30);
  assert.equal(cached.cogEvents, 0);
  assert.equal(rating('both-ways', { bothCog: combineInner(innerRef, cached) }), 4.90);
  assert.equal(rating('both-ways', { bothCog: combineInner(innerRef, innerRef) }), 5.10);
  for (let i = 1; i < 50; i++) assert.ok(round('region-options'));
  assert.equal(innerRef.cogDistinct, 1);
  assert.equal(innerRef.cogEvents, 50);
  assert.equal(starsFor(rating('bifurcation', { bifCog: innerRef })), 6);
  assert.equal(rating('both-ways', { bothCog: combineInner(innerRef, innerRef) }), 5.80);
  const saved = newInner(innerRef);
  assert.equal(apply(state, ([WALL, JOIN] as const).map(value => ({ edge: 0, value, technique: 'match-cover', tier: 3 })),
    { innerRef, settledRef }), false);
  assert.deepEqual(innerRef, saved);
  assert.ok(round('region-options', 'match-cover'));
  assert.equal(innerRef.cogEvents, 52);
  assert.equal(saved.cogDistinct, 1);
  assert.equal(innerRef.rawEdges, settledRef.count);
  assert.equal(rating('bifurcation', { bifCog: innerRef }), 6.65);
});

test('DLC cache preserves the first substantive round without counting the pivot', () => {
  const e = createEngine({ width: 6, height: 1, clues: [{ type: 'anchor', cell: 0, side: 'up' }] });
  const rule = e.rules.find(r => r.kind === 'anchor')!;
  rule.propagate = (s, out) => {
    if (s.edge[0] !== JOIN) return true;
    if (s.edge[3] === WALL) return false;
    const edge = s.edge[1] === WALL ? 3 : 1;
    out.push({ edge, value: WALL, technique: edge === 1 ? 'anchor-reach' : 'size-full', tier: 2 });
    return true;
  };
  const marks = allDeductions(e, new State(e.grid));
  const d = marks?.find(m => m.edge === 0 && m.technique === 'bifurcation');
  assert.equal(d?.innerCog?.rawEdges, 2);
  assert.equal(d?.innerCog?.cogRounds, 1);
  assert.equal(d?.innerCog?.cogEvents, 1);
  assert.deepEqual(d?.innerCog?.substantive, ['anchor-reach']);
});

test('root witnesses cannot pool independent branches, link passes or table widths', () => {
  const t: DifficultyTelemetry = { width: 0, cases: 0 };
  const mark = { edge: 0, value: WALL, tier: 6 } as const;
  for (const [linkDepth, linkPasses] of [[6, 1], [2, 2]])
    recordDifficulty(t, { ...mark, technique: 'edge-links', linkDepth, linkPasses });
  assert.equal(starsFor(rating('edge-links', t)), 6);
  for (const [cogRounds, cogDistinct] of [[6, 1], [2, 3]])
    recordDifficulty(t, { ...mark, technique: 'bifurcation', innerCog: {
      ...newInner(), cogRounds, cogDistinct, cogEvents: 6, innerPeak: 1,
    } });
  assert.equal(starsFor(rating('bifurcation', t)), 6);
  assert.equal(rating('lookahead', t), 3.40);
  recordDifficulty(t, { ...mark, technique: 'cover-table', tableMaxWidth: 79 });
  recordDifficulty(t, { ...mark, technique: 'match-cases', cases: 2 });
  assert.equal(rating('match-cases', t), 4.20);
  assert.equal(rating('owner-cases', t), 4.65);
});

test('nested pivot measures the refutation, independent of surviving splits', () => {
  for (const dead of [JOIN, WALL]) for (const levels of [1, 2, 3]) {
    const e = createEngine({ width: 6, height: 1, clues: [] });
    const state = new State(e.grid);
    let pivot = -1;
    e.rules.push({ kind: 'test', init: () => true, check: () => true, propagate(s) {
      if (pivot < 0) pivot = s.edge.findIndex(v => !!v);
      return s.edge[pivot] !== dead || e.grid.edges - s.unknownCount < levels;
    } });
    const [d] = nestedCases(e, state, Infinity);
    assert.equal(d.edge, pivot);
    assert.notEqual(d.value, dead);
    assert.equal(d.nestedDepth, levels);
  }
});

test('consistent CAL-040 uses local proofs before the width-79 cover table', () => {
  const p = JSON.parse(readFileSync(new URL('../dlc-puzzle-json/CAL/CAL-040.json', import.meta.url), 'utf8')).levels[0].puzzle;
  const r = solveLogically(p, { consistentProof: true });
  assert.ok(r.solved && r.techniques.bifurcation && !r.techniques['cover-table']);
  assert.ok(r.stars < 7);
  assert.deepEqual(solveLogically(p), r);
});

test('depth, comparison width, case thresholds and legacy tiers', () => {
  for (const [linkDepth, linkPasses, band] of [[2, 1, 5], [4, 1, 6], [6, 2, 7]])
    assert.equal(starsFor(rating('edge-links', { linkDepth, linkPasses })), band);
  for (const key of ['region-cases', 'junction-cases', 'match-cases'])
    for (const cases of [2, 3, 4, 5, 16, 17, 63, 64])
      assert.equal(starsFor(rating(key, { cases })), cases <= (key === 'match-cases' ? 2 : 4) ? 4 : cases <= 16 ? 5 : cases < 64 ? 6 : 7);
  for (const key of ['both-ways', 'bifurcation']) {
    assert.equal(rating(key, { maxNestedDepth: 2 }), 6.80);
    for (const tier of [4, 5, 6]) {
      const steps = [{ ...step({ [key]: 1 }), tier }, { ...step({ 'size-full': 1 }), tier: 6 }];
      assert.equal(starsFor(difficultyScore({ ...full, steps, telemetry: undefined }, engine)), tier);
      assert.equal(starsFor(rating(key, { maxInner: 500 }, tier)), tier);
    }
  }
  for (const key of ['strip-support', 'cover-table', 'owner-cases', 'boundary-table', 'compass-paths', 'rose-paths'])
    for (const width of [1, 16, 17, 24, 25, 63, 64, 80])
      assert.equal(starsFor(rating(key, { width })), width <= 24 ? 5 : width < 64 ? 6 : 7);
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
  assert.equal(immediate.stars, 3);
  assert.deepEqual(solveLogically(puzzle, { consistentProof: true }), immediate);
  assert.deepEqual(solveLogically(puzzle), immediate);
  assert.deepEqual(solveLogically(puzzle, { deadlineMs: Date.now() + 5000 }), immediate);
});
