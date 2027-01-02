import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { nestedCases } from '../src/engine/nestedCases.ts';
import { JOIN, WALL, State } from '../src/engine/state.ts';
import { apply, combineInner, newInner, recordDifficulty, createEngine, verify, type DifficultyTelemetry, type Step } from '../src/engine/engine.ts';
import { allDeductions, difficultyScore, SKILL_WEIGHT, TECHNIQUE_LABELS, solveLogically, starsFor } from '../src/engine/logical.ts';
import { INNER_CLASS } from '../src/engine/skillWeights.ts';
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
  assert.equal(full.stars, 6);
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
  assert.equal(rating('bifurcation', { bifCog: innerRef, maxInner: 500 }), 3.75);
  assert.equal(rating('both-ways', { bothCog: combineInner(innerRef, innerRef) }), 4.10);
  const cached = newInner(innerRef);
  assert.ok(round('forced-exit', 'region-options', 'region-options'));
  assert.equal(innerRef.lightRounds, 10);
  assert.equal(innerRef.cogEvents, 1);
  assert.equal(rating('bifurcation', { bifCog: innerRef }), 5.00);
  assert.equal(cached.cogEvents, 0);
  assert.equal(rating('both-ways', { bothCog: combineInner(innerRef, cached) }), 5.10);
  assert.equal(rating('both-ways', { bothCog: combineInner(innerRef, innerRef) }), 6.55);
  for (let i = 1; i < 50; i++) assert.ok(round('region-options'));
  assert.equal(innerRef.cogDistinct, 1);
  assert.equal(innerRef.cogEvents, 50);
  assert.equal(starsFor(rating('bifurcation', { bifCog: innerRef })), 5);
  assert.equal(rating('both-ways', { bothCog: combineInner(innerRef, innerRef) }), 6.55);
  const saved = newInner(innerRef);
  assert.equal(apply(state, ([WALL, JOIN] as const).map(value => ({ edge: 0, value, technique: 'match-cover', tier: 3 })),
    { innerRef, settledRef }), false);
  assert.deepEqual(innerRef, saved);
  assert.ok(round('region-options', 'match-cover'));
  assert.equal(innerRef.cogEvents, 52);
  assert.equal(saved.cogDistinct, 1);
  assert.equal(innerRef.rawEdges, settledRef.count);
  assert.equal(rating('bifurcation', { bifCog: innerRef }), 5.00);
  assert.deepEqual(saved.globalSkills, ['region-options']);
  assert.deepEqual(innerRef.globalSkills, ['region-options', 'match-cover']);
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
  const routine = { ...newInner(), innerClass: 1 as const, cogRounds: 50 };
  const global = { ...newInner(), innerClass: 2 as const, cogRounds: 1 };
  for (const innerCog of [routine, global, routine, { ...global }])
    recordDifficulty(t, { ...mark, technique: 'bifurcation', innerCog });
  assert.equal(t.bifCog, global);
  const mixed = combineInner(global, routine);
  for (const innerCog of [combineInner(global, newInner()), mixed, combineInner(routine, routine), { ...mixed }])
    recordDifficulty(t, { ...mark, technique: 'both-ways', innerCog });
  assert.equal(t.bothCog, mixed);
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
  for (const [linkDepth, linkPasses, band] of [[2, 1, 5], [4, 1, 6], [4, 2, 7], [6, 2, 7]])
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

test('inner classes cover all 96 legacy techniques and all v4 producers', () => {
  const additions = ['compass-complement', 'watchtower-owner', 'candidate-support', 'replicas-domain', 'match-feature'];
  assert.deepEqual(additions.map(k => [INNER_CLASS[k], SKILL_WEIGHT[k]]), [[2, 1.15], [2, 1.25], [2, 1.2], [2, 1], [1, 1]]);
  for (const [key, weight] of [["compass-axis-balance",1.1],["compass-solitude",1.2],["material-budget",1.2],["calipers-owner",1.15],["calipers-span",1.05],["mismatch-census",1.25]] as const) {
    assert.deepEqual([INNER_CLASS[key], SKILL_WEIGHT[key]], [2, weight]);
    additions.push(key);
  }
  const legacy = Object.keys(INNER_CLASS).filter(k => !additions.includes(k));
  assert.equal(legacy.length, 96);
  assert.deepEqual(Object.keys(INNER_CLASS).sort(), Object.keys(SKILL_WEIGHT).sort());
  assert.deepEqual([0, 1, 2].map(c => legacy.filter(k => INNER_CLASS[k] === c).length), [57, 24, 15]);
});

test('repeated reach checks stay routine and both branches contribute their own class', () => {
  const state = new State(createEngine({ width: 10, height: 10, clues: [] }).grid);
  const routine = newInner();
  for (let edge = 0; edge < 50; edge++) {
    const technique = edge % 2 ? 'reach-exact' : 'reach-bridge';
    assert.ok(apply(state, [{ edge, technique, value: WALL, tier: 3 }], { innerRef: routine }));
    assert.equal(rating('bifurcation', { bifCog: routine }), 4.30);
  }
  assert.equal(routine.cogRounds, 50);
  assert.equal(routine.cogEvents, 50);
  const global = { ...newInner(), innerClass: 2 as const };
  assert.equal(rating('both-ways', { bothCog: combineInner(routine, newInner()) }), 4.40);
  assert.equal(rating('both-ways', { bothCog: combineInner(routine, routine) }), 5.65);
  assert.equal(rating('both-ways', { bothCog: combineInner(routine, global) }), 5.95);
  assert.equal(rating('both-ways', { bothCog: combineInner(global, global) }), 6.55);
});

test('consistent DLC anchor ratings', () => {
  const levels = JSON.parse(readFileSync(new URL('../public/presets/lunar-light.json', import.meta.url), 'utf8')).levels;
  for (const [id, bands] of Object.entries({ 'MET-060': [5], 'AFF-050': [6, 7], 'GRD-006': [6], 'GRD-005': [7] })) {
    const { puzzle } = levels.find((level: { id: string }) => level.id === id);
    const r = solveLogically(puzzle, { consistentProof: true });
    assert.ok(bands.includes(r.stars), id + ' scored ' + r.stars);
  }
});

test('playtest #76 has a 4-star reach witness and a stronger region-options witness', () => {
  const puzzle: Puzzle = {
    width: 10, height: 10,
    clues: [
      ...[
        [45, 3], [27, 4], [9, 2], [91, 4], [78, 3], [51, 3], [3, 2], [10, 2], [60, 4], [88, 4],
        [52, 4], [26, 4], [62, 2], [49, 3], [57, 3], [28, 2], [96, 4], [43, 2], [86, 3], [6, 2],
        [29, 2], [72, 2], [20, 4], [64, 4], [55, 2], [93, 4], [0, 2], [25, 2], [69, 2], [2, 2],
        [40, 2], [67, 4], [14, 4], [38, 2],
      ].map(([cell, value]) => ({ type: 'areaNumber' as const, cell, value })),
      { type: 'areaAffinity', cell: 95, material: 'pristine', value: 1 },
      { type: 'areaAffinity', cell: 5, material: 'etched', value: 1 },
    ],
    walls: [
      [0, 10], [1, 2], [1, 11], [2, 3], [5, 6], [5, 15], [6, 7], [8, 9], [8, 18], [10, 20], [11, 12],
      [13, 14], [13, 23], [14, 15], [15, 16], [16, 17], [16, 26], [17, 18], [18, 19], [22, 32],
      [23, 33], [24, 25], [25, 26], [25, 35], [26, 27], [27, 28], [27, 37], [28, 29], [28, 38],
      [30, 31], [30, 40], [33, 34], [34, 35], [34, 44], [35, 45], [36, 37], [37, 47], [38, 39],
      [38, 48], [41, 42], [42, 43], [43, 44], [43, 53], [45, 55], [46, 47], [46, 56], [48, 49],
      [50, 51], [51, 52], [53, 54], [53, 63], [54, 55], [54, 64], [55, 65], [56, 57], [61, 62],
      [62, 72], [63, 64], [63, 73], [64, 65], [66, 76], [67, 77], [68, 69], [71, 72], [72, 82],
      [75, 85], [76, 86], [78, 79], [78, 88], [83, 84], [84, 85], [84, 94], [86, 96], [87, 88],
      [91, 92], [93, 94], [97, 98], [71, 81],
    ].map(([a, b]) => ({ a, b })),
    etched: [
      1, 3, 4, 6, 7, 8, 11, 12, 14, 15, 18, 19, 20, 21, 22, 24, 26, 27, 29, 34, 36, 38, 40, 41, 42,
      43, 46, 51, 52, 54, 55, 57, 59, 63, 64, 66, 67, 68, 70, 72, 74, 76, 77, 79, 81, 82, 84, 85, 86,
      89, 90, 91, 94, 95, 98, 99,
    ],
  };
  const r = solveLogically(puzzle, { consistentProof: true });
  assert.ok(r.solved);
  // Replay the witness retained by v2 before checking the maximum across the full solve.
  const reach = { rawEdges: 23, innerPeak: 0.95, cogRounds: 5, cogEvents: 6, cogDistinct: 2, lightRounds: 2,
    substantive: ['reach-bridge', 'reach-exact'] };
  assert.equal(starsFor(rating('bifurcation', { bifCog: reach })), 4);
  assert.deepEqual(r.telemetry?.bifCog?.globalSkills, ['region-options']);
  assert.equal(r.stars, 5);
});
