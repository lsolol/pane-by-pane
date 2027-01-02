import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createEngine, initialState, propagate, verify, directRound, type Engine } from '../src/engine/engine.ts';
import { solveLogically } from '../src/engine/logical.ts';
import { candidateSupport } from '../src/engine/outlineSupport.ts';
import { agreement, pivotOrder, scanCaps, scoreV4 } from '../src/engine/v4.ts';
import { JOIN, WALL, type State } from '../src/engine/state.ts';
import { V4_INNER_CLASS, SKILL_WEIGHT } from '../src/engine/skillWeights.ts';
import { SubmatchRule } from '../src/engine/rules/dlc.ts';
import { nestedCases } from '../src/engine/nestedCases.ts';
import type { Puzzle } from '../src/engine/types.ts';

const counts = { masks: 0, boards: 0, partitions: 0, partial: 0, larger: 0, marks: 0,
  stuck: 0, refutations: [0,0,0], agreements: 0, broken: 0, unsound: 0, mismatches: 0, reversed: 0 };
const policy = { proofPolicy: 'v4' } as const;
const fixed = (width: number, height: number, k: number, holes: number[] = []): Puzzle =>
  ({ width, height, holes, clues: [{ type: 'range', min: k, max: k }] });

// Enumerate subgraphs, canonicalize each connected partition to its full
// set of internal edges and check the puzzle predicates without propagation.
function completions(engine: Engine, known?: State) {
  const g = engine.grid, free = Array.from(g.edgeA.keys()).filter(e => !known?.edge[e]);
  assert.ok(free.length <= 12);
  const seen = new Set<number>(), answers: number[] = [];
  const labels = new Int32Array(g.cells);
  for (let mask = 0; mask < 1 << free.length; mask++) {
    for (let i = 0; i < labels.length; i++) labels[i] = g.active[i] ? i : -1;
    let k = 0;
    for (let e = 0; e < g.edges; e++) {
      if (known?.edge[e] ? known.edge[e] !== JOIN : !(mask & (1 << k++))) continue;
      const x = labels[g.edgeA[e]], y = labels[g.edgeB[e]];
      for (let i = 0; i < labels.length; i++) if (labels[i] === y) labels[i] = x;
    }
    let bits = 0, valid = true;
    for (let e = 0; e < g.edges; e++) if (labels[g.edgeA[e]] === labels[g.edgeB[e]]) {
      bits |= 1 << e;
      if (known?.edge[e] === WALL) valid = false;
    }
    if (valid && !seen.has(bits) && verify(engine, labels)) answers.push(bits);
    seen.add(bits);
  }
  counts.partitions += answers.length;
  return answers;
}

function check(engine: Engine, partial = false) {
  const solutions = completions(engine);
  const result = solveLogically(engine, policy);
  counts.boards++;
  if (solutions.length) assert.ok(!result.broken);
  if (result.solved) assert.equal(solutions.length, 1);
  for (const d of result.proof!) for (const bits of solutions)
    assert.equal(d.value, bits & (1 << d.edge) ? JOIN : WALL);
  const s = initialState(engine, { propagate: false });
  if (!s) { assert.equal(solutions.length, 0); return; }
  function visit(state: State, matches: number[], start: number) {
    const r = candidateSupport(engine, state);
    counts.partial++;
    if (matches.length) assert.ok(!r.contradiction);
    for (const d of r.marks) {
      counts.marks++;
      for (const bits of matches) assert.equal(d.value, bits & (1 << d.edge) ? JOIN : WALL);
    }
    if (!partial) return;
    for (let e = start; e < state.edge.length; e++) if (!state.edge[e]) for (const v of [JOIN, WALL] as const) {
      const subset = matches.filter(b => !!(b & (1 << e)) === (v === JOIN));
      if (!subset.length) continue;
      const child = state.clone();
      assert.ok(child.setEdge(e, v));
      visit(child, subset, e + 1);
    }
  }
  visit(s, solutions, 0);
}

test('connected partitions, every nonempty mask through 3×3, sizes 1–5 and compatible partial assignments', () => {
  for (let w = 1; w <= 3; w++) for (let h = 1; h <= 3; h++) {
    for (let mask = 0; mask < (1 << (w*h)) - 1; mask++) {
      counts.masks++;
      const holes = Array.from({ length: w*h }, (_, i) => i).filter(i => mask & (1 << i));
      for (let k = 1; k <= 5; k++) check(createEngine(fixed(w,h,k,holes)), true);
    }
    const n = w*h;
    if (n < 2) continue;
    for (const p of [
      { clues: [{ type: 'areaNumber', cell: 0, value: 2 }, { type: 'areaNumber', cell: n-1, value: 2 }] },
      { clues: [{ type: 'areaNumber', cell: 0, value: 1 }, { type: 'areaNumber', cell: n-1, value: 2 }] },
      { clues: [{ type: 'nonBoxy' }] },
      { clues: [{ type: 'balance', cell: 0, lean: 'equal' }], etched: [0] },
      { clues: [{ type: 'replicas', cell: 0, symbol: 0 }, { type: 'replicas', cell: n-1, symbol: 0 }] },
      { clues: [], walls: [{ a: 0, b: 1 }] },
    ] as Puzzle[]) check(createEngine({ ...p, width: w, height: h }));
  }
});

let seed = 107;
function random(n: number) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return Math.floor(seed / 4294967296 * n);
}

test('bounded 4×4 and 5×4 oracle with exhaustive free edges', () => {
  for (const width of [4,5]) for (let i = 0; i < 100; i++) {
    const p: Puzzle = { width, height: 4, clues: [{ type: 'range', max: 2 + random(5) }] };
    const g = createEngine(p).grid;
    const free = new Set<number>();
    while (free.size < 9) free.add(random(g.edges));
    p.walls = Array.from(g.edgeA.keys()).filter(e => !free.has(e)).map(e => ({ a: g.edgeA[e], b: g.edgeB[e] }));
    const engine = createEngine(p), s = initialState(engine, { propagate: false })!;
    const solutions = completions(engine, s);
    const r = candidateSupport(engine, s), a = solveLogically(engine, policy);
    assert.ok(solutions.length && !r.contradiction && !a.broken);
    for (const d of [...r.marks, ...a.proof!]) for (const b of solutions)
      assert.equal(d.value, b & (1 << d.edge) ? JOIN : WALL);
    counts.larger++;
  }
});

// Literal reference: start from root for every (edge, polarity, cap).
// No early rank exit, outcome cache, stamps or production intersection.
function literal(engine: Engine, root: State, order: number[]) {
  let minimum = Infinity, agreement = Infinity;
  for (const e of order) {
    const settled = [new Map<number, number>(), new Map<number, number>()];
    const dead = [Infinity, Infinity];
    for (const v of [JOIN,WALL] as const) for (const cap of [0,1,2] as const) {
      const s = root.clone();
      let ok = s.setEdge(e,v);
      for (const c of [0,1,2] as const) if (ok && c <= cap)
        ok = propagate(engine,s,{ maxClass: c, explicitSmall: false }) && (!s.isComplete() || verify(engine,s.labels()));
      if (!ok) { dead[v-1] = cap; break; }
      for (const i of order) if (i !== e && s.edge[i]) {
        const key = 2*i + s.edge[i];
        if (!settled[v-1].has(key)) settled[v-1].set(key,cap);
      }
    }
    minimum = Math.min(minimum, ...dead);
    for (const [key,a] of settled[0]) {
      const b = settled[1].get(key);
      if (b !== undefined) agreement = Math.min(agreement, 10 + 3*Math.min(a,b) + Math.max(a,b));
    }
  }
  return Math.min(minimum, agreement);
}

test('10,000 distinct direct-stuck states vs literal cap replay and reverse order', () => {
  const seen = new Set<string>();
  for (let attempt = 0; counts.stuck < 10000; attempt++) {
    assert.ok(attempt < 200000);
    const width = 3 + random(2), height = 3;
    const p: Puzzle = { width, height, clues: [{ type: 'range', min: 1 + random(2), max: 2 + random(4) }] };
    if (random(2)) p.clues.push({ type: 'areaNumber', cell: random(width*height), value: 2 + random(3) });
    switch (random(8)) {
      case 0: p.clues.push({type:'sizeSeparation'}); break;
      case 1: p.clues.push({type:'boxy'}); break;
      case 2: p.clues.push({type:'bricky'}); break;
      case 3: p.clues.push({type:'balance',cell:0,lean:'equal'}); p.etched = [0,2,4]; break;
      case 4: p.clues.push({type:'replicas',cell:0,symbol:0},{type:'replicas',cell:width*height-1,symbol:0}); break;
    }
    const e = createEngine(p), s = initialState(e, { propagate: false });
    if (!s) continue;
    let ok = true;
    for (let i = 0; i < s.edge.length && ok; i++) if (random(10) < 4)
      ok = s.setEdge(i, random(3) ? WALL : JOIN);
    if (!ok || !propagate(e,s,{ stepwise:true, maxClass:2 }) || s.isComplete()) continue;
    const support = candidateSupport(e,s);
    if (support.contradiction || support.marks.length) continue;
    const key = JSON.stringify(p) + s.edge.join('');
    if (seen.has(key)) continue;
    seen.add(key);
    const order = pivotOrder(e,s);
    const expected = literal(e,s,order);
    function optimized(edges: number[], cap?: number) {
      const r = scanCaps(e,s!,edges,Infinity,false,cap);
      if (r.failureCap !== undefined) return r.failureCap;
      const c = r.mark?.innerCog;
      return !c ? Infinity : r.mark?.technique === 'both-ways' ? 10 + 3*c.minClass! + c.innerClass! : c.innerClass;
    }
    const a = optimized(order), b = optimized([...order].reverse(), counts.stuck % 10 ? undefined : 0);
    assert.equal(a,expected,key);
    assert.equal(b,expected,key);
    if (a! <= 2) counts.refutations[a!]++;
    else if (a !== Infinity) counts.agreements++;
    counts.stuck++;
  }
  if (process.env.V4_ORACLE) writeFileSync(process.env.V4_ORACLE, JSON.stringify(counts,null,2));
});

test('complete domains distinguish equality, unsupported graphs, empty catalogs and work cutoffs', () => {
  const e = createEngine(fixed(2,1,2)), s = initialState(e,{propagate:false})!;
  const equal = candidateSupport(e,s);
  assert.equal(equal.contradiction,false);
  assert.equal(equal.marks[0].value, JOIN);
  for (const limits of [{maxOptions:0},{visitsPerBase:0},{visitsPerRoot:0},{pairCheckCap:0}]) {
    const a = candidateSupport(e,s,Infinity,limits);
    assert.ok(a.cutoff && !a.contradiction);
  }
  for (const grid of [{ ...e.grid, extraEdges: [[0,1] as const] }, { ...e.grid, cornerBridges: [{a:0,b:1}] }])
    assert.deepEqual(candidateSupport({ ...e, grid },s).marks,[]);
  const bad = createEngine(fixed(3,1,3,[2]));
  assert.ok(candidateSupport(bad,initialState(bad,{propagate:false})!).contradiction);
  const line = createEngine(fixed(4,1,2)), base = initialState(line,{propagate:false})!;
  const complete = candidateSupport(line,base);
  assert.ok(complete.blockers.length);
  const partial = candidateSupport(line,base,Infinity,{pairCheckCap:complete.checks-1});
  assert.ok(partial.cutoff && partial.blockers.length && partial.marks.length);
  for (const d of partial.marks) assert.equal(d.value,d.edge === 1 ? WALL : JOIN);
});

test('all producers classified before rejection, explicit small overrides settled counter', () => {
  assert.deepEqual(Object.keys(V4_INNER_CLASS).sort(), Object.keys(SKILL_WEIGHT).sort());
  const e = createEngine({width:3,height:1,clues:[]}), s = initialState(e)!;
  let called = false;
  const rogue = { ...e, rules: [{ kind:'unknown', init:()=>true, check:()=>true,
    propagate:()=>{ called=true; return false; } }] };
  assert.throws(()=>directRound(rogue,s,[],false,undefined,1),/Unclassified/);
  assert.equal(called,false);
  const flags: (boolean|undefined)[] = [];
  const engine: Engine = { ...e, rules:[{kind:'core',init:()=>true,check:()=>true,
    propagate(_s,_ds,_f,small) { flags.push(small); return true; } }] };
  propagate(engine,s,{settledRef:{count:0}});
  propagate(engine,s,{settledRef:{count:0},explicitSmall:false,maxClass:0});
  assert.deepEqual(flags,[true,false]);
  engine.rules[0].propagate = (_s,ds) => { ds.push({edge:0,value:JOIN,tier:1,technique:'unmapped'}); return true; };
  assert.throws(()=>propagate(engine,s,{maxClass:0}),/Unclassified/);
});

test('per-target classes, agreement ties, both dead and late class-2 refutations', () => {
  const e = createEngine({width:5,height:1,clues:[]}), s = initialState(e)!;
  const sides = [JOIN,WALL].map(v => {
    const state = s.clone();
    state.setEdge(0,v as 1|2);
    state.setEdge(1,JOIN);
    state.setEdge(2,WALL);
    return { state, stamp:Uint8Array.of(0,0,2,255), next:3 };
  });
  assert.equal(scoreV4(agreement(s,0,sides[0],sides[1])!),4.65);
  const mock: Engine = { ...e, rules: [{kind:'core',init:()=>true,check:()=>true,
    propagate(t,ds) {
      if (t.edge[0] && !t.edge[1]) ds.push({edge:1,value:JOIN,tier:1,technique:'size-full'});
      if (t.proofCap === 2 && t.edge[0] && !t.edge[2])
        ds.push({edge:2,value:WALL,tier:3,technique:'area-budget'});
      return true;
    } }] };
  const order = pivotOrder(mock,s);
  assert.equal(literal(mock,s,order),10);
  for (const edges of [order,[...order].reverse()]) {
    const d = scanCaps(mock,s,edges).mark!;
    assert.equal(d.edge,1);
    assert.equal(scoreV4(d),4.65);
  }
  mock.rules[0].propagate = t => t.proofCap !== 2 || t.edge[0] !== JOIN;
  assert.equal(literal(mock,s,order),2);
  assert.equal(scanCaps(mock,s,order).mark?.innerCog?.innerClass,2);
  mock.rules[0].propagate = t => !t.edge[0];
  assert.equal(scanCaps(mock,s,order).broken,true);
});

test('nested refutations charge only the dead side, cutoffs remain live', () => {
  const engine = createEngine({width:5,height:1,clues:[]});
  const s = initialState(engine)!;
  const first = nestedCases(engine,s,Infinity,1,3,undefined,true);
  assert.deepEqual(first,[]);
  const mock: Engine = { ...engine, rules:[{kind:'core',init:()=>true,check:()=>true,
    propagate(t) { return t.edge.every(v => v !== JOIN); } }] };
  const ds = nestedCases(mock,s,Infinity,84,3,[],true);
  assert.equal(ds.length,1);
  assert.equal(ds[0].nestedDepth,1);
  mock.rules[0].propagate = t => t.unknownCount > 2 || !t.edge.includes(JOIN);
  const deeper = nestedCases(mock,s,Infinity,84,3,[],true);
  assert.equal(deeper.length,1);
  assert.equal(deeper[0].nestedDepth,2);
  assert.equal(scoreV4(deeper[0]),6.8);
});

test('unrateable deadlines, stalls, exhausted budget and inconsistent boards', () => {
  const p: Puzzle = {width:2,height:1,clues:[]};
  for (const [a,status] of [
    [solveLogically(p,{...policy,deadlineMs:0}),'timeout'],
    [solveLogically(p,{...policy,maxBifurcations:0}),'budget-exceeded'],
    [solveLogically(p,policy),'stall'],
    [solveLogically(fixed(2,1,3),policy),'broken'],
  ] as const) {
    assert.equal(a.status,status);
    assert.equal(a.stars,0);
    assert.equal(a.rateable,false);
  }
});

test('v4 case and table bands stay above the barrier and cap at the locked widths', () => {
  const score = (technique: string, n: number) => scoreV4({ technique, edge: 0, value: WALL, tier: 6, cases: n, tableMaxWidth: n });
  for (const k of ['junction-cases', 'region-cases', 'match-cases']) {
    const min = k === 'match-cases' ? 2 : 4;
    assert.equal(score(k, 1), min === 2 ? 5.20 : 5.15);
    assert.equal(score(k, min + 1), k === 'junction-cases' ? 5.20 : 5.25);
    assert.equal(score(k, 16), 5.45);
    assert.equal(score(k, 17), 5.60);
    assert.equal(score(k, 120), k === 'junction-cases' ? 6.15 : 6.25);
  }
  for (const k of ['strip-support', 'cover-table', 'owner-cases', 'boundary-table', 'compass-paths', 'rose-paths']) {
    assert.deepEqual([0, 24, 25, 63, 64].map(n => score(k, n)), [5.20, 5.45, 5.55, 6.10, k === 'strip-support' ? 6.10 : 6.60]);
    assert.equal(scoreV4({ technique: k, edge: 0, value: WALL, tier: 6, tableMaxWidth: 1,
      table: { start: 0, widths: [64, 4] } }), k === 'strip-support' ? 6.10 : 6.60);
  }
});

test('MET-034 reaches the post-barrier band', () => {
  const { levels } = JSON.parse(readFileSync(new URL('../dlc-puzzle-json/MET/MET-034.json', import.meta.url), 'utf8'));
  const a = solveLogically(levels[0].puzzle, policy);
  assert.equal(a.status, 'solved');
  assert.ok(a.stars >= 5);
});

test('Submatch scratch projection agrees with material section keys for all 3×3 masks', () => {
  const e = createEngine({ width: 3, height: 3, clues: [] }), s = initialState(e)!;
  const inside = new Int32Array(9), labels = new Int32Array(9);
  for (let mask = 0; mask < 512; mask++) {
    const rule = new SubmatchRule(Uint8Array.from(inside, (_, i) => (mask >> i) & 1));
    inside.fill(0);
    for (let stamp = 1; stamp < 512; stamp++) {
      const cells: number[] = [];
      for (let i = 0; i < 9; i++) if (stamp & (1 << i)) {
        cells.push(i);
        inside[i] = stamp;
      }
      assert.equal(rule.placementConflict(s, s.comp(cells[0]), cells, inside, stamp),
        !rule.check(e.grid, labels, [cells]));
    }
  }
});

import { CoreRule } from '../src/engine/rules/core.ts';
import { makeGrid } from '../src/engine/grid.ts';
import type { Deduction } from '../src/engine/rules/rule.ts';

test('diagonal first steps can satisfy two compass quotas simultaneously', () => {
  const grid = makeGrid(3, 3, [], [[0,4],[1,3]]);
  const e = createEngine({ width: 3, height: 3, clues: [
    {type:'areaNumber',cell:4,value:2}, {type:'areaNumber',cell:2,value:2},
    {type:'areaNumber',cell:3,value:3}, {type:'areaNumber',cell:8,value:2},
    {type:'compass',cell:0,up:0,down:1,left:0,right:1}, {type:'watchtower',x:0,y:1,count:2}
  ] }, grid);
  const labels = Int32Array.of(0,1,2,1,0,2,1,3,3);
  assert.ok(verify(e, labels));
  const s = initialState(e, { propagate:false })!;
  assert.ok(s);
  s.indexWalls();
  s.proofCap = 2;
  for (const method of ['budgetDelta','propagate'] as const) {
    const ds: Deduction[] = [];
    assert.ok(e.rules.find(r => r instanceof CoreRule)![method](s.clone(),ds));
    for (const d of ds) assert.equal(d.value, labels[grid.edgeA[d.edge]] === labels[grid.edgeB[d.edge]] ? JOIN : WALL);
  }
});

test('delta requires an explicit cap two and handles conflict stamp wrap on reused scratch', () => {
  const e = createEngine({width:3,height:3,clues:[
    {type:'areaNumber',cell:0,value:3},{type:'areaNumber',cell:8,value:6},
    {type:'watchtower',x:1,y:1,count:2},
  ]});
  const core = e.rules.find(r => r instanceof CoreRule)!;
  const s = initialState(e,{propagate:false})!;
  s.indexWalls();
  for (const cap of [undefined,0,1] as const) {
    const version = s.version, out: Deduction[] = [];
    s.proofCap = cap;
    assert.ok(core.budgetDelta(s,out));
    assert.equal(s.version,version);
    assert.deepEqual(out,[]);
  }
  const run = () => {
    const t = s.clone(), out: Deduction[] = [];
    t.proofCap = 2;
    assert.ok(core.budgetDelta(t,out));
    return out;
  };
  const expected = run();
  const scratch = core['scratchCache'].get(e.grid)!;
  scratch.cStamp = 0x3ffffffe;
  assert.deepEqual(run(),expected);
  assert.equal(scratch.cStamp,1);
  assert.deepEqual(run(),expected);
});

test('immediate trials skip owner closure and retain explicit failure producer', () => {
  const e = createEngine({width:2,height:1,clues:[]});
  const core = e.rules.find(r => r instanceof CoreRule)!;
  const original = core.propagate.bind(core);
  let trials = 0;
  core.propagate = (s,ds,failure) => {
    if (core.skipOwnerClosureOnce) {
      trials++;
      assert.equal(s.proofCap,2);
      if (s.edge[0] === JOIN) {
        failure!.technique = 'watchtower-owner';
        return false;
      }
    }
    return original(s,ds,failure);
  };
  const a = solveLogically(e,policy);
  assert.equal(trials,2);
  assert.equal(core.skipOwnerClosureOnce,false);
  assert.equal(a.proof![0].failureRule,'watchtower-owner');
});

test('both owner producers agree with every connected completion and compatible partial marking', () => {
  const fixtures: [string,Puzzle][] = [
    ['compass-complement', { width:2,height:3,clues:[
      {type:'areaNumber',cell:0,value:3},{type:'areaNumber',cell:1,value:1},{type:'areaNumber',cell:5,value:2},
      {type:'compass',cell:2,up:-1,down:1,left:0,right:-1},{type:'watchtower',x:1,y:2,count:2}
    ] }],
    ['watchtower-owner', { width:3,height:3,clues:[
      {type:'areaNumber',cell:6,value:3},{type:'areaNumber',cell:1,value:2},
      ...[2,5,7,8].map(cell => ({type:'areaNumber' as const,cell,value:1})),
      {type:'compass',cell:8,up:0,down:-1,left:0,right:-1},{type:'watchtower',x:1,y:2,count:3}
    ] }],
  ];
  for (const [technique,p] of fixtures) {
    const e = createEngine(p), answers = completions(e), root = initialState(e,{propagate:false})!;
    assert.ok(answers.length);
    const core = e.rules.find(r => r instanceof CoreRule)!;
    for (const method of ['budgetDelta','propagate'] as const) {
      let hits = 0;
      for (const bits of answers) for (let mask=0; mask<1<<e.grid.edges; mask++) {
        const s = root.clone();
        s.proofCap = 2;
        for (let i=0;i<s.edge.length;i++) if (mask & (1<<i)) assert.ok(s.setEdge(i,bits & (1<<i) ? JOIN : WALL));
        s.indexWalls();
        const ds: Deduction[] = [];
        assert.ok(core[method](s,ds));
        for (const d of ds) {
          if (d.technique === technique) hits++;
          assert.equal(d.value,bits & (1<<d.edge) ? JOIN : WALL);
        }
      }
      assert.ok(hits,method + ' ' + technique);
    }
  }
});

test('Solitude counts a third DLC symbol before inferring two regions or planar no-cross', () => {
  const p: Puzzle = {width:3,height:3,clues:[{type:'solitude'},{type:'loopy'},
    {type:'areaNumber',cell:0,value:3},{type:'areaNumber',cell:1,value:3}]};
  for (const expected of [true,false]) {
    const engine = createEngine(p);
    assert.equal(engine.rules.some(r => r.kind === 'twoRegion'), expected);
    assert.equal(Reflect.get(engine.rules.find(r => r.kind === 'loopy')!, 'noCross'), expected);
    p.clues.push({type:'calipers',cell:8,aspect:'equal'});
  }
});

test('v4 prices whole strip profiles and multi-pass links independently', () => {
  const strip = (max: number, widths: number[] = []) => scoreV4({technique:'strip-support',tier:6,
    edge:0,value:WALL,tableMaxWidth:max,table:{start:0,widths}});
  assert.equal(strip(63),6.1);
  assert.equal(strip(64),6.1);
  assert.ok(strip(1499) < 6.35);
  assert.equal(strip(1500),6.6);
  assert.ok(strip(200,[199,...Array(99).fill(200)]) < 6.35);
  assert.equal(strip(200,[200]),6.6);
  assert.equal(scoreV4({technique:'edge-links',tier:6,edge:0,value:WALL,linkDepth:2,linkPasses:3}),6.55);
  for (const technique of ['compass-axis-balance','compass-solitude','material-budget','calipers-owner','calipers-span','mismatch-census']) {
    assert.equal(V4_INNER_CLASS[technique],2);
    const score = scoreV4({technique,tier:3,edge:0,value:JOIN});
    assert.ok(score >= 2.55 && score <= 3.35);
  }
});

test('pattern census and shared compass lines produce supported tier-three edges only at cap two', () => {
  const fixtures: [Puzzle, number[], string, string][] = [
    [{"width":3,"height":2,"clues":[{"type":"range","min":2,"max":2},{"type":"meticulous"},{"type":"mismatch"}],"etched":[1,4,5]},[0,1,1,0,2,2],"meticulous","mismatch-census"],
    [{"width":4,"height":4,"clues":[{"type":"solitude"},{"type":"compass","cell":7,"up":4,"down":5,"left":7,"right":0},{"type":"compass","cell":4,"up":0,"down":0,"left":0,"right":0},{"type":"compass","cell":8,"up":1,"down":1,"left":0,"right":2}]},[15,15,15,15,4,12,15,15,12,12,15,15,12,15,15,15],"core","compass-solitude"],
  ];
  for (const [p,labels,kind,technique] of fixtures) {
    const engine = createEngine(p), g = engine.grid;
    assert.ok(verify(engine,Int32Array.from(labels)));
    for (const cap of [undefined,0,1,2] as const) for (const skip of [true,false]) {
      const s = initialState(engine,{propagate:false})!, marks: Deduction[] = [];
      s.proofCap = cap;
      s.skipOwnerClosureOnce = skip;
      s.indexWalls();
      assert.ok(engine.rules.find(r => r.kind === kind)!.propagate(s,marks));
      assert.equal(marks.some(d => d.technique === technique),cap === 2 && !skip);
      for (const d of marks) {
        assert.equal(d.value,labels[g.edgeA[d.edge]] === labels[g.edgeB[d.edge]] ? JOIN : WALL);
        if (d.technique === technique) assert.equal(d.tier,3);
      }
    }
  }
});
