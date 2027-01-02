import { makeGrid } from '../src/engine/grid.ts';
import { dealGlass } from '../src/engine/generator/glass.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import { balanced, coupledPartition, generate, primaryWitness, sameLabels, ruleConflict } from '../src/engine/generator/generate.ts';
import { solveLogically } from '../src/engine/logical.ts';
import { solve } from '../src/engine/solver.ts';
import { Rng } from '../src/engine/random.ts';
import { buildTrueRandomOptions, buildDlcRandomOptions, RandomRuleCycle, coupledLane, retryDlc } from '../src/web/randomGenerator.ts';
import { DLC_RULE_KINDS } from '../src/engine/types.ts';

test('v4 Auto rotates hard families locally without changing the legacy defaults', () => {
  for (const build of [buildTrueRandomOptions, buildDlcRandomOptions]) {
    const rng = new Rng(709), rand = () => rng.next();
    assert.equal(build([7, 7], rand).proofPolicy ?? 'legacy', 'legacy');
    const cycle = new RandomRuleCycle();
    const first = build([7, 7], rand, 'auto', false, cycle, 'v4');
    const families = [first.rules, ...first.retryFamilies!];
    assert.equal(first.proofPolicy, 'v4');
    assert.equal(first.maxMs, 25000);
    assert.ok(families.length >= 9);
    for (const rules of families) assert.equal(ruleConflict(rules), null);
    const draws = new Set([first.rules[0]]);
    for (let i = 1; i < families.length; i++) draws.add(build([7, 7], rand, 'auto', false, cycle, 'v4').rules[0]);
    assert.equal(draws.size, new Set(families.map(r => r[0])).size);
    const lanes = [0, 1, 2].map(i => coupledLane(first, i));
    assert.equal(new Set(lanes.map(l => l.rules[0])).size, 3);
    assert.ok(!lanes[2].rules.includes('areaNumber'));
    if (build === buildDlcRandomOptions) assert.equal(retryDlc(first, rand).proofPolicy, 'v4');
  }
});

test('v4 wide keeps all 18 DLC primaries and fixed dimensions', () => {
  const cycle = new RandomRuleCycle(), rng = new Rng(77), rand = () => rng.next();
  const seen = new Set(DLC_RULE_KINDS.map(() => buildDlcRandomOptions([1, 7], rand, 'auto', false, cycle, 'v4').rules.at(-1)));
  assert.equal(seen.size, 18);
  const fixed = buildTrueRandomOptions([6, 7], rand, '8', false, cycle, 'v4');
  assert.equal(fixed.width, 8);
  assert.equal(fixed.retryFamilies, undefined);
});

test('v4 only returns rateable, exact, independently replayable in-range results', () => {
  const opt = { width: 5, height: 5, rules: ['areaNumber' as const], seed: 456, proofPolicy: 'v4' as const };
  const r = generate({ ...opt, stars: [1, 7], attempts: 20 });
  assert.ok(r && !r.missed && r.analysis.rateable && r.analysis.status === 'solved');
  const exact = solve(r.puzzle, { limit: 2 });
  assert.ok(!exact.aborted && exact.solutions.length === 1 && sameLabels(r.solution, exact.solutions[0]));
  const replay = solveLogically(r.puzzle, { proofPolicy: 'v4' });
  assert.equal(replay.stars, r.analysis.stars);
  assert.ok(replay.labels && sameLabels(replay.labels, r.solution));
  assert.equal(generate({ ...opt, stars: [7, 7], maxMs: 0, requireLogical: false }), null);
});

test('v4 coupled search certifies a sparse hard board from an independent exact solve', () => {
  const options = buildTrueRandomOptions([5, 7], () => 0.96, 'auto', false, undefined, 'v4');
  const result = generate({ ...options, seed: 3150370, maxMs: 8000 });
  assert.ok(result && !result.missed);
  const { puzzle, solution, analysis } = result;
  const active = puzzle.width * puzzle.height - (puzzle.holes?.length ?? 0);
  const sizes = [...new Set(solution)].filter(i => i >= 0).map(i => solution.filter(x => x === i).length);
  assert.ok(sizes.length >= 4 && 20 * Math.max(...sizes) <= 9 * active);
  assert.ok(puzzle.clues.length * 2 <= active);
  assert.ok(analysis.rateable && analysis.status === 'solved' && analysis.stars >= 5);
  const exact = solve(puzzle, { limit: 2 });
  assert.ok(!exact.aborted && exact.solutions.length === 1 && sameLabels(exact.solutions[0], solution));
  const fresh = solveLogically(puzzle, { proofPolicy: 'v4', deadlineMs: Date.now() + 5000 });
  assert.equal(fresh.stars, analysis.stars);
  assert.ok(fresh.labels && sameLabels(fresh.labels, solution));
});

test('tower budget and number priority follow actual session winners', () => {
  const cycle = new RandomRuleCycle();
  for (let i = 0; i < 4; i++) {
    assert.ok(!cycle.limits(false).allowTower);
    cycle.recordWinner(false, ['areaNumber']);
  }
  assert.ok(cycle.limits(false).allowTower);
  assert.ok(cycle.limits(false).preferUnnumbered);
  const bag = cycle.queue(false, () => 0.41);
  assert.ok(!bag[0].includes('areaNumber'));
  assert.ok(bag.some(r => r.includes('areaNumber')));
  cycle.recordWinner(false, ['areaNumber','watchtower']);
  assert.ok(!cycle.limits(false).allowTower);
  assert.ok(!cycle.queue(false, () => 0.25).some(r => r.includes('watchtower')));
  assert.ok(!cycle.limits(true).preferUnnumbered);
  assert.ok(!new RandomRuleCycle().limits(false).preferUnnumbered);
});

test('DLC request reserves distinct primaries and keeps number-free variants in the rotation', () => {
  const rng = new Rng(712);
  for (let i = 0; i < 50; i++) {
    const o = buildDlcRandomOptions([7,7], () => rng.next(), 'auto', false, new RandomRuleCycle(), 'v4');
    const list = [o.rules, ...o.retryFamilies!];
    const first = list.filter((r,j) => list.findIndex(t => t[0] === r[0]) === j);
    assert.equal(first.length, 17);
    assert.equal(first.filter(r => !r.includes('areaNumber')).length, 8);
    const lanes = [0,1,2].map(j => coupledLane(o,j));
    assert.equal(new Set(lanes.map(l => l.rules[0])).size, 3);
    assert.ok(!lanes[2].rules.includes('areaNumber'));
    for (const r of list) assert.equal(ruleConflict(r),null);
  }
});

test('hard geometry separates island bounds from the two-largest limit', () => {
  const labels = (...sizes: number[]) => Int32Array.from(sizes.flatMap((n,i) => Array(n).fill(i)));
  assert.ok(balanced(labels(40,35,15,10),100));
  assert.ok(!balanced(labels(40,36,14,10),100));
  assert.ok(balanced(labels(65,15,15,5),100,true));
  assert.ok(!balanced(labels(66,15,14,5),100,true));
  assert.ok(!balanced(labels(60,20,17,3),100,true));
  assert.equal(coupledPartition(makeGrid(8,4),new Rng(1),7,true),null);
  const grid = makeGrid(6,6), rng = new Rng(371);
  const partition = coupledPartition(grid,rng,5,false)!;
  assert.ok(partition && balanced(partition,36));
  assert.equal(new Set(partition).size,5);
});

test('repeated translated glass patterns count toward the hard band', () => {
  const g = makeGrid(6,6), labels = Int32Array.from(g.active,(_,i) => Math.floor(i/6));
  const etched = dealGlass(g,labels,['meticulous','replicas','etchedPrecision'],new Rng(387),true);
  assert.ok(etched.length >= 8 && etched.length <= 18);
  for (let c=6;c<36;c++) assert.equal(etched.includes(c),etched.includes(c%6));
});

test('a primary marker must have its own witness after independent walls are restored', () => {
  const edge = {a:0,b:1}, solution = Int32Array.of(0,1);
  const p = {width:2,height:1,walls:[edge],clues:[{type:'gemini' as const,edge}]};
  assert.deepEqual(primaryWitness(p,solution,'gemini',[]),[0,0]);
  assert.equal(primaryWitness(p,solution,'gemini',[edge]),undefined);
});
