import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createEngine, verify } from '../src/engine/engine.ts';
import { edgeBetween } from '../src/engine/grid.ts';
import { solve } from '../src/engine/solver.ts';
import { TECHNIQUE_LABELS } from '../src/engine/logical.ts';
import { JOIN as ENGINE_JOIN, UNKNOWN, WALL as ENGINE_WALL } from '../src/engine/state.ts';
import { RULE_KINDS, type Puzzle, type RuleKind } from '../src/engine/types.ts';
import {
  buildWalkthrough,
  explainContradictionChain,
  explainWalkthroughStep,
  TECHNIQUE_TO_LESSON,
} from '../src/engine/walkthrough.ts';
import { HUES, NONE as PLAYER_NONE, WALL as PLAYER_WALL } from '../src/web/model.ts';
import { allLessons } from '../src/web/tipGallery.ts';
import { playerStateFromEdges } from '../src/web/walkthroughUi.ts';
import { parsePresetPack, type PresetLevel } from '../src/presets.ts';

test('a short alternate route forces the join before the fence closes R4C5–R4C6', () => {
  const puzzle: Puzzle = {
    width: 7, height: 7,
    clues: [
      ...[[4, 3], [6, 3], [9, 7], [11, 5], [17, 7], [18, 3], [22, 0],
        [25, 3], [27, 7], [28, 3], [30, 1], [38, 7], [40, 0]]
        .map(([cell, sides]) => ({ type: 'fenceShape' as const, cell, sides })),
      { type: 'range', min: 5, max: 10 },
    ],
  };
  const g = createEngine(puzzle).grid;
  const left = edgeBetween(g, 24, 25), right = edgeBetween(g, 25, 26);
  const trace = buildWalkthrough(puzzle);
  assert.ok(trace.solved && !trace.usedSearchFallback);
  const join = trace.steps.find(s => s.afterEdges[left] !== UNKNOWN)!;
  const wall = trace.steps.find(s => s.afterEdges[right] !== UNKNOWN)!;
  assert.equal(join.afterEdges[left], ENGINE_JOIN);
  assert.equal(join.afterEdges[right], UNKNOWN);
  assert.equal(join.outline?.anchor, 24);
  assert.equal(wall.beforeEdges[left], ENGINE_JOIN);
  assert.equal(wall.afterEdges[right], ENGINE_WALL);
  assert.equal(wall.lessonId, 'fenceRotate');
  for (const lang of ['zh', 'en', 'ko'] as const) {
    assert.match(explainWalkthroughStep(join, puzzle, g, lang).summary, /R6C4/);
    assert.match(explainWalkthroughStep(wall, puzzle, g, lang).summary, /R5C5/);
  }
  const exact = solve(puzzle);
  assert.ok(!exact.aborted && exact.solutions.length === 1);
  assert.notEqual(exact.solutions[0][25], exact.solutions[0][26]);
  // Without the three-sided fence, the same edge can genuinely be open.
  const relaxed = { ...puzzle, clues: puzzle.clues.filter(c => !('cell' in c && c.cell === 38)) };
  const alternatives = solve(relaxed, { limit: 20 });
  assert.ok(alternatives.solutions.some(a => a[25] === a[26] && verify(createEngine(relaxed), a)));
});

function arraysEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

test('dependent exits stay separate and contradictions identify the blocked route', () => {
  const puzzle: Puzzle = {
    width: 7, height: 9, holes: [0,6,9,10,11,35,36,40,41,42,47,48],
    clues: [{ type: 'nonBoxy' }, { type: 'delta', edge: { a: 43, b: 44 } }],
    walls: [[25,32],[52,53],[7,8],[51,58],[39,46],[30,37],[24,31],[50,51],[20,27],[46,53],
      [30,31],[19,20],[38,39],[29,30],[16,17],[43,44],[27,34],[14,15],[22,23],[26,33],
      [16,23],[17,18],[53,60],[45,52],[44,51],[54,61],[2,3],[24,25],[15,22]].map(([a,b]) => ({a,b})),
  };
  const { grid } = createEngine(puzzle);
  const trace = buildWalkthrough(puzzle);
  assert.ok(trace.solved && !trace.usedSearchFallback);
  const first = (a: number, b: number) => trace.steps.findIndex(s => s.afterEdges[edgeBetween(grid,a,b)] === ENGINE_JOIN);
  assert.ok(first(3,4) >= 0 && first(3,4) < first(4,5) && first(4,5) < first(5,12));
  for (const lang of ['en','zh','ko'] as const) {
    const step = trace.steps.find(s => s.contradictionChain?.assumption.edge === edgeBetween(grid,21,22))!;
    assert.match(explainWalkthroughStep(step, puzzle, grid, lang).chainExplanation!.conflictText, /R5C1–R5C2/);
  }
});

test('both cases name the pivot and show each path to the common mark', () => {
  const puzzle: Puzzle = { width: 6, height: 6, clues: [{ type: 'match' }, { type: 'nonBoxy' }],
    holes: [2,3,8,9,12,17,30,31,35], walls: [{ a: 22, b: 28 }] };
  const step = buildWalkthrough(puzzle).steps.find(s => s.technique === 'both-ways')!;
  for (const lang of ['en','zh','ko'] as const) {
    const text = explainWalkthroughStep(step, puzzle, createEngine(puzzle).grid, lang).summary;
    assert.ok(text.includes('R1C2 ↔ R2C2') && text.includes('R1C2 | R2C2'));
  }
});

test('TECHNIQUE_TO_LESSON covers all techniques and targets valid guide lessons', () => {
  const validLessons = new Set(allLessons('en').map((l) => l.id));
  const expectedKeys = [...Object.keys(TECHNIQUE_LABELS), 'complete-search'];

  for (const tech of expectedKeys) {
    const target = TECHNIQUE_TO_LESSON[tech];
    assert.ok(target, `Missing TECHNIQUE_TO_LESSON entry for "${tech}"`);
    assert.ok(validLessons.has(target as never), `Unknown lesson id "${target}" for "${tech}"`);
  }

  for (const [tech, lesson] of Object.entries(TECHNIQUE_TO_LESSON)) {
    assert.ok(validLessons.has(lesson as never), `Invalid mapped lesson "${lesson}" on "${tech}"`);
  }
});

test('buildWalkthrough produces sound, complete, explained step-by-step traces on diverse official puzzles', (t) => {
  if (!fs.existsSync(path.resolve('public/presets/betaller.json'))) {
    t.skip('public/presets/betaller.json is gitignored and pulled during CI build');
    return;
  }
  const raw = fs.readFileSync(path.resolve('public/presets/betaller.json'), 'utf8');
  const pack = parsePresetPack(JSON.parse(raw), 'betaller', { verifySolutions: false });
  const levels = pack.levels;
  assert.ok(levels.length > 100, 'Expected official pack to contain levels');

  // Pick one compact/medium level for as many distinct rule kinds as available (at least 14 diverse puzzles).
  const picked: PresetLevel[] = [];
  const pickedIds = new Set<string>();
  const targetRules: RuleKind[] = [
    'areaNumber',
    'bricky',
    'loopy',
    'boxy',
    'nonBoxy',
    'palisade',
    'fenceShape',
    'watchtower',
    'compass',
    'difference',
    'inequality',
    'rose',
    'solitude',
    'mingle',
    'match',
    'mismatch',
    'gemini',
    'delta',
    'range',
    'shapeBank',
    'sizeSeparation',
  ];
  for (const rule of targetRules) {
    const candidate = levels.find(
      (lv) =>
        !pickedIds.has(lv.id) &&
        lv.puzzle.width * lv.puzzle.height <= 64 &&
        lv.puzzle.clues.some((c) => c.type === rule),
    );
    if (candidate) {
      picked.push(candidate);
      pickedIds.add(candidate.id);
    }
  }
  assert.ok(picked.length >= 12, `Expected at least 12 diverse rule puzzles, got ${picked.length}`);

  const validLessons = new Set(allLessons('en').map((l) => l.id));

  for (const lv of picked) {
    const engine = createEngine(lv.puzzle);
    const res = buildWalkthrough(lv.puzzle, { deadlineMs: Date.now() + 5000 });
    assert.equal(res.broken, false, `${lv.id}: walkthrough marked broken`);
    assert.equal(res.solved, true, `${lv.id}: walkthrough failed to reach complete solution`);
    assert.ok(res.labels, `${lv.id}: missing solution labels`);
    assert.equal(verify(engine, res.labels), true, `${lv.id}: verified labels failed engine.verify`);
    assert.ok(res.steps.length > 0, `${lv.id}: expected at least 1 walkthrough step`);
    assert.ok(
      arraysEqual(res.steps[0].beforeEdges, res.initialEdges),
      `${lv.id}: step 0 beforeEdges must match initialEdges`,
    );

    for (let i = 0; i < res.steps.length; i++) {
      const s = res.steps[i];
      if (i + 1 < res.steps.length) {
        const nextStep = res.steps[i + 1];
        assert.ok(
          arraysEqual(s.afterEdges, nextStep.beforeEdges),
          `${lv.id}: step ${i} afterEdges must equal step ${i + 1} beforeEdges`,
        );
        // Successive rounds may need the same skill. All targets must
        // remain visible, including automatic edges closed by a join.
        const text = explainWalkthroughStep(s, lv.puzzle, engine.grid, 'en').summary;
        if (!s.contradictionChain) for (const { edge } of s.deducedEdges) {
          const coord = (c: number) => `R${1 + Math.floor(c / engine.grid.w)}C${1 + c % engine.grid.w}`;
          assert.ok(text.includes(`${coord(engine.grid.edgeA[edge])}–${coord(engine.grid.edgeB[edge])}`));
        }
      }

      // Check deducedEdges match the exact transition diff between beforeEdges and afterEdges.
      const diffMap = new Map<number, number>();
      for (let e = 0; e < engine.grid.edges; e++) {
        if (s.beforeEdges[e] !== s.afterEdges[e]) diffMap.set(e, s.afterEdges[e]);
      }
      assert.equal(s.deducedEdges.length, diffMap.size, `${lv.id}: step ${i} deducedEdges diff count mismatch`);
      for (const ch of s.deducedEdges) {
        assert.equal(diffMap.get(ch.edge), ch.value, `${lv.id}: step ${i} deduced edge ${ch.edge} value mismatch`);
      }

      assert.ok(s.focusCells.length > 0, `${lv.id}: step ${i} expected non-empty focusCells`);
      assert.ok(s.focusEdges.length > 0, `${lv.id}: step ${i} expected non-empty focusEdges`);

      for (const lang of ['zh', 'en', 'ko'] as const) {
        const exp = explainWalkthroughStep(s, lv.puzzle, engine.grid, lang);
        assert.ok(exp.title.trim().length > 0, `${lv.id}: empty title in ${lang}`);
        assert.ok(exp.actionLabel.trim().length > 0, `${lv.id}: empty actionLabel in ${lang}`);
        assert.ok(exp.summary.trim().length > 0, `${lv.id}: empty summary in ${lang}`);
        assert.ok(validLessons.has(exp.lessonId as never), `${lv.id}: invalid lessonId ${exp.lessonId}`);
      }
    }

    const lastAfter = res.steps[res.steps.length - 1].afterEdges;
    for (let e = 0; e < lastAfter.length; e++) {
      assert.notEqual(lastAfter[e], UNKNOWN, `${lv.id}: edge ${e} left UNKNOWN after final step`);
    }
  }
  void RULE_KINDS;
});

test('playerStateFromEdges paints closed or joined regions and renders walls without leaking open singletons', () => {
  const puzzle: Puzzle = {
    width: 3,
    height: 3,
    clues: [{ type: 'areaNumber', cell: 0, value: 3 }],
  };
  const g = createEngine(puzzle).grid;
  const edges = new Uint8Array(g.edges);

  // Enclose L-shape {0, 1, 3} as one completed joined region.
  const findEdge = (a: number, b: number) => {
    for (let e = 0; e < g.edges; e++) {
      if ((g.edgeA[e] === a && g.edgeB[e] === b) || (g.edgeA[e] === b && g.edgeB[e] === a)) return e;
    }
    return -1;
  };
  edges[findEdge(0, 1)] = ENGINE_JOIN;
  edges[findEdge(0, 3)] = ENGINE_JOIN;
  edges[findEdge(1, 2)] = ENGINE_WALL;
  edges[findEdge(1, 4)] = ENGINE_WALL;
  edges[findEdge(3, 4)] = ENGINE_WALL;
  edges[findEdge(3, 6)] = ENGINE_WALL;

  const ps = playerStateFromEdges(puzzle, edges);
  assert.equal(ps.edge[findEdge(1, 2)], PLAYER_WALL);
  assert.equal(ps.edge[findEdge(0, 1)], PLAYER_NONE);

  // Cells 0, 1, 3 must share one non-zero paint region with a valid hue.
  assert.ok(ps.paint[0] > 0);
  assert.equal(ps.paint[1], ps.paint[0]);
  assert.equal(ps.paint[3], ps.paint[0]);
  const hue = ps.hue[ps.paint[0]];
  assert.ok(Number.isInteger(hue) && hue >= 0 && hue < HUES.length);

  // Open untouched singletons (such as bottom-right cell 8) must remain unpainted.
  assert.equal(ps.paint[8], 0);
});

test('HTML and main web app wire walkthrough button, chatbox panel, and controller', () => {
  const html = fs.readFileSync(path.resolve('index.html'), 'utf8');
  for (const id of [
    'id="done-walkthrough"',
    'id="walkthrough-panel"',
    'id="walkthrough-chat"',
    'id="walkthrough-next"',
    'id="walkthrough-prev"',
    'id="walkthrough-close"',
  ]) {
    assert.ok(html.includes(id), `Expected ${id} in index.html`);
  }

  const mainSrc = fs.readFileSync(path.resolve('src/web/main.ts'), 'utf8');
  assert.match(mainSrc, /createWalkthroughController\(/);
  assert.match(mainSrc, /\$\('done-walkthrough'\)\.addEventListener\('click'/);

  const uiSrc = fs.readFileSync(path.resolve('src/web/walkthroughUi.ts'), 'utf8');
  assert.match(uiSrc, /phase === 'explain'[\s\S]*:\s*null/);
  assert.match(uiSrc, /wt-chain-btn/);
  assert.match(uiSrc, /explainContradictionChain/);
});

test('contradiction chains for lookahead/bifurcation record full chain steps without vague wording', (t) => {
  if (!fs.existsSync(path.resolve('public/presets/betaller.json'))) {
    t.skip('public/presets/betaller.json is gitignored and pulled during CI build');
    return;
  }
  // Craft a puzzle needing lookahead/bifurcation or search official levels with lookahead/bifurcation.
  const raw = fs.readFileSync(path.resolve('public/presets/betaller.json'), 'utf8');
  const pack = parsePresetPack(JSON.parse(raw), 'betaller', { verifySolutions: false });
  let testedChainCount = 0;
  for (const lv of pack.levels) {
    if (lv.stars < 3 || lv.stars > 5 || lv.puzzle.width * lv.puzzle.height > 49) continue;
    const res = buildWalkthrough(lv.puzzle, { deadlineMs: Date.now() + 2500 });
    const g = createEngine(lv.puzzle).grid;
    for (const step of res.steps) {
      if (!step.contradictionChain) continue;
      testedChainCount++;
      const ch = step.contradictionChain;
      assert.ok(ch.conflictRule.length > 0);
      assert.notEqual(ch.assumption.value, ch.conclusion.value);
      for (const lang of ['zh', 'en', 'ko'] as const) {
        const exp = explainWalkthroughStep(step, lv.puzzle, g, lang);
        assert.ok(exp.chainExplanation, `Expected chainExplanation in ${lang}`);
        const ce = explainContradictionChain(ch, lv.puzzle, g, lang);
        assert.ok(ce.assumptionText.length > 0);
        assert.ok(ce.conflictText.length > 0);
        assert.ok(ce.conclusionText.length > 0);
        assert.doesNotMatch(exp.summary, /within one propagation pass|short hypothetical|短步数内|짧게 따라가면/);
      }
      break;
    }
    if (testedChainCount >= 3) break;
  }
  assert.ok(testedChainCount >= 1, 'Expected to exercise at least 1 lookahead/bifurcation contradiction chain');
});

test('A fallback move demonstrates one solution without implying a forced edge', () => {
  const puzzle: Puzzle = { width: 2, height: 2, clues: [] };
  const engine = createEngine(puzzle);
  assert.equal(solve(engine, { limit: 2 }).solutions.length, 2);
  const trace = buildWalkthrough(puzzle);
  assert.ok(trace.solved && trace.usedSearchFallback);
  const step = trace.steps.find(s => s.technique === 'complete-search')!;
  for (const [lang, pattern] of [['en', /one verified solution/], ['zh', /一个已验证的解/], ['ko', /풀이 하나/]] as const) {
    assert.match(explainWalkthroughStep(step, puzzle, engine.grid, lang).summary, pattern);
  }
  const expired = buildWalkthrough(puzzle, { deadlineMs: 0 });
  assert.ok(!expired.solved && !expired.broken);
});

test('Solitude bridges explain clue reachability without introducing Rose Window', () => {
  const puzzle: Puzzle = { width: 3, height: 1, clues: [{ type: 'solitude' }, { type: 'calipers', cell: 0, aspect: 'wide' }] };
  const trace = buildWalkthrough(puzzle);
  const step = trace.steps.find(s => s.technique === 'rose-bridge')!;
  assert.ok(step);
  assert.equal(step.lessonId, 'solitudeEmpty');
  const text = explainWalkthroughStep(step, puzzle, createEngine(puzzle).grid, 'en');
  assert.doesNotMatch(text.title + text.summary, /Rose/i);
  assert.match(text.summary, /exactly one clue/);
});
