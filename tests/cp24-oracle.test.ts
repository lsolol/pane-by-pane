import test from 'node:test';
import assert from 'node:assert/strict';
import { createEngine, initialState } from '../src/engine/engine.ts';
import { State, JOIN, WALL } from '../src/engine/state.ts';
import { solve, submatchWitnesses } from '../src/engine/solver.ts';
import { MeticulousRule, SectionedRule } from '../src/engine/rules/dlc.ts';
import { WatchtowerRule } from '../src/engine/rules/topo.ts';
import { RoseRule } from '../src/engine/rules/rose.ts';
import type { Deduction } from '../src/engine/rules/rule.ts';
import type { Puzzle, Side } from '../src/engine/types.ts';

// Independent D4 canonicalization by swapping and reflecting axes.
function shape(xs: number[], w: number, glass: number[] = []) {
  const keys: string[] = [];
  for (const swap of [false, true]) for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
    const points = xs.map(c => {
      const x = c % w, y = Math.floor(c / w);
      return [sx * (swap ? y : x), sy * (swap ? x : y), Number(glass.includes(c))];
    });
    const l = Math.min(...points.map(p => p[0])), t = Math.min(...points.map(p => p[1]));
    keys.push(points.map(([x,y,m]) => [x-l,y-t,m].join(',')).sort().join('|'));
  }
  return keys.sort()[0];
}

function key(labels: ArrayLike<number>) {
  const ids = new Map<number, number>();
  return Array.from(labels, x => {
    if (x < 0) return -1;
    if (!ids.has(x)) ids.set(x, ids.size);
    return ids.get(x);
  }).join(',');
}

// Never consult engine geometry, rule checks, or solver labels to construct
// the answer set. Restricted growth visits each unlabeled partition once.
function oracle(p: Puzzle) {
  const w = p.width, n = w * p.height, et = p.etched ?? [];
  const cells = Array.from({length:n}, (_,i) => i).filter(i => !p.holes?.includes(i));
  const x = (c: number) => c % w, y = (c: number) => Math.floor(c / w);
  const adj = (a: number,b: number) => Math.abs(x(a)-x(b)) + Math.abs(y(a)-y(b)) === 1 ||
    p.cornerBridges?.some(e => (e.a === a && e.b === b) || (e.a === b && e.b === a));
  const touches = (c: number, side: Side) => !cells.some(d =>
    x(d) === x(c) + Number(side === 'right') - Number(side === 'left') &&
    y(d) === y(c) + Number(side === 'down') - Number(side === 'up'));
  function parts(region: number[], material: boolean) {
    const unseen = new Set(region), groups: number[][] = [];
    for (const a of unseen) {
      const q = [a];
      unseen.delete(a);
      for (const b of q) for (const c of unseen)
        if (adj(b,c) && (!material || et.includes(b) === et.includes(c))) {
          unseen.delete(c);
          q.push(c);
        }
      groups.push(q);
    }
    return groups;
  }
  const answers: number[][] = [], labels = Array<number>(n).fill(-1);
  function grow(i: number, groups: number[][]) {
    if (i < cells.length) {
      const c = cells[i], m = groups.length;
      for (let j = 0; j <= m; j++) {
        if (j === m) groups.push([]);
        labels[c] = j;
        groups[j].push(c);
        grow(i+1, groups);
        groups[j].pop();
        if (j === m) groups.pop();
      }
      return;
    }
    if (p.walls?.some(({a,b}) => labels[a] === labels[b]) ||
        p.cornerBridges?.some(({a,b}) => labels[a] !== labels[b])) return;
    for (const r of groups) {
      if (parts(r,false).length !== 1) return;
      for (const c of p.clues) {
        if (c.type === 'sectioned' && parts(r,true).length !== c.count) return;
        if (c.type === 'submatch' && new Set(parts(r,true).map(s => shape(s,w))).size !== 1) return;
        if (c.type === 'rose') for (let j = 0; j < c.symbolCount; j++)
          if (c.symbols.filter(s => s.symbol === j && r.includes(s.cell)).length !== 1) return;
        if ((c.type === 'anchor' || c.type === 'balloon') && r.includes(c.cell) &&
            r.some(a => touches(a,c.side)) !== (c.type === 'anchor')) return;
        if (c.type === 'compass' && r.includes(c.cell)) {
          const values = [c.up,c.down,c.left,c.right];
          const counts = [r.filter(a=>y(a)<y(c.cell)), r.filter(a=>y(a)>y(c.cell)),
            r.filter(a=>x(a)<x(c.cell)), r.filter(a=>x(a)>x(c.cell))];
          if (values.some((v,j) => v >= 0 && v !== counts[j].length)) return;
        }
      }
    }
    answers.push(labels.slice());
  }
  grow(0, []);
  return answers;
}

function compare(p: Puzzle) {
  const expected = oracle(p);
  const result = solve(p, { limit: 30000, nodeLimit: 2_000_000 });
  assert.equal(result.aborted, false);
  assert.deepEqual(result.solutions.map(key).sort(), expected.map(key).sort(), JSON.stringify(p));
  return expected;
}

function checkMarks(state: State, solutions: number[][], ok: boolean, out: Deduction[]) {
  const g = state.grid;
  const viable = solutions.filter(l => state.edge.every((v,e) => !v || (v === JOIN) === (l[g.edgeA[e]] === l[g.edgeB[e]])));
  if (!ok) assert.equal(viable.length, 0);
  for (const {edge:e,value:v} of out) for (const l of viable)
    assert.equal(l[g.edgeA[e]] === l[g.edgeB[e]], v === JOIN);
  return viable;
}

test('Sectioned partitions, merged islands, diagonal exits and partial-state merge exclusions', () => {
  let seed = 24317;
  const random = () => (seed = (Math.imul(seed,1664525)+1013904223) >>> 0);
  const fixtures: Puzzle[] = [];
  for (const count of [2,3]) {
    for (let mask = 1; mask < 16; mask++) fixtures.push({width:2,height:2,
      etched:[0,1,2,3].filter(c => mask & (1 << c)), clues:[{type:'sectioned',count}]});
    for (let i = 0; i < 12; i++) {
      const holes = [random()%9];
      const etched = Array.from({length:9},(_,c)=>c).filter(c=>!holes.includes(c) && random()%5 < 2);
      fixtures.push({width:3,height:3,holes,etched,clues:[{type:'sectioned',count}]});
    }
    fixtures.push({width:3,height:3,holes:[1,3],cornerBridges:[{a:0,b:4}],etched:[0,2,4,8],
      clues:[{type:'sectioned',count}]});
    fixtures.push({width:3,height:3,etched:[0,2,3,5,6,8],walls:[{a:0,b:3}],clues:[{type:'sectioned',count}]});
  }
  for (const p of fixtures) {
    const answers = compare(p), engine = createEngine(p), g = engine.grid;
    const rule = engine.rules.find((r): r is SectionedRule => r instanceof SectionedRule)!;
    const start = initialState(engine,{propagate:false});
    if (!start) { assert.equal(answers.length,0); continue; }
    for (let e = 0; e < g.edges; e++) for (const v of [WALL,JOIN] as const) {
      const state = start.clone();
      if (!state.setEdge(e,v)) continue;
      const out: Deduction[] = [];
      const viable = checkMarks(state,answers,rule.propagate(state,out),out);
      for (const a of state.comps.values()) for (const b of state.comps.values()) if (a.id < b.id &&
          rule.mergeConflict(state,a,b)) for (const l of viable) assert.notEqual(l[a.cells[0]],l[b.cells[0]]);
    }
  }
});

test('tight three-region contact trees leave two-region parallel contacts legal', () => {
  const p: Puzzle = {width:3,height:2,etched:[0,1,2],walls:[{a:0,b:1}],clues:[{type:'sectioned',count:2}]};
  const answers = compare(p);
  for (const n of [2,3]) assert.ok(answers.some(l => new Set(l).size === n));
  assert.ok(answers.some(l => key(l) === '0,1,1,0,1,1'));
  const partial = solve(p,{limit:2,nodeLimit:1});
  assert.equal(partial.solutions.length,1);
  assert.equal(partial.aborted,true);
  assert.equal(solve(p,{limit:2}).aborted,false);
  const stripes: Puzzle = {width:3,height:3,etched:[0,2,3,5,6,8],walls:[{a:0,b:3}],
    clues:[{type:'sectioned',count:3}]};
  assert.ok(compare(stripes).some(l => key(l) === '0,0,0,1,1,1,1,1,1'));
  const cycle: Puzzle = {width:3,height:3,etched:[0,2,4,6,8],walls:[{a:0,b:1},{a:3,b:6}],
    clues:[{type:'sectioned',count:3}]};
  compare(cycle);
});

test('only isolated etched cells get sectioned owner marks, with Compass and holes', () => {
  const p: Puzzle = {width:3,height:2,etched:[0,2],clues:[{type:'sectioned',count:2},
    {type:'compass',cell:0,right:0,left:-1,up:-1,down:-1}]};
  for (const variant of [p,{...p,holes:[4]},{...p,etched:[0,1,2]}]) {
    const expected = compare(variant);
    const engine = createEngine(variant), rule = engine.rules.find(r=>r.kind==='sectioned')!;
    const state = initialState(engine,{propagate:false})!, out: Deduction[] = [];
    checkMarks(state,expected,rule.propagate(state,out),out);
    assert.equal(out.some(d => d.technique === 'sectioned'),variant.etched!.length === 2);
    assert.ok(out.every(d => d.technique !== 'owner-quota'));
  }
});


test('Rose certificates match full bridge DFS after cuts, merges, sibling clones and changed conflicts', () => {
  let certificates = 0;
  for (const k of [2,3]) for (const extra of [false,true]) {
    const clue = {type:'rose' as const, symbolCount:k,
      symbols:[0,8,1,7,2,6].slice(0,k*2).map((cell,i)=>({cell,symbol:i>>1}))};
    const puzzle: Puzzle = {width:3,height:3,clues:[clue],cornerBridges:extra?[{a:0,b:4}]:[]};
    const answers = compare(puzzle);
    const g = createEngine(puzzle).grid;
    const cached = new RoseRule(clue,g), full = new RoseRule(clue,g);
    Object.assign(full,{twoShortPaths:()=>false});
    const original = new State(g);
    for (const rule of [cached,full]) rule.init(original,[]);
    function check(state: State, restricted: boolean) {
      const a: Deduction[] = [], b: Deduction[] = [];
      const left = cached.propagate(state,a), right = full.propagate(state,b);
      assert.equal(left,right);
      assert.deepEqual(a,b);
      if (!restricted) checkMarks(state,answers,left,a);
    }
    for (const restricted of [false,true,false]) {
      const rules = restricted ? [{kind:'ban',init:()=>true,propagate:()=>true,check:()=>true,
        mergeConflict: (_: State, a: {cells:number[]}, b: {cells:number[]}) =>
          (a.cells.includes(0) && b.cells.includes(3)) || (b.cells.includes(0) && a.cells.includes(3))}] : [];
      cached.setConflictRules(rules);
      full.setConflictRules(rules);
      check(original,restricted);
      for (let i = 0; i < g.edges; i++) for (const v of [WALL,JOIN] as const) {
        const child = original.clone();
        if (!child.setEdge(i,v)) continue;
        check(child,restricted);
        for (let j = i+1; j < g.edges; j++) {
          const sibling = child.clone();
          if (sibling.setEdge(j,JOIN)) check(sibling,restricted);
        }
      }
    }
    certificates += (cached as unknown as {certificates:number[][][]}).certificates.filter(Boolean).length;
  }
  assert.ok(certificates > 0);
});

test('incident towers and material shape screening match independent full scans on mutable candidates', () => {
  for (const extra of [false,true]) for (const holes of [[],[2]]) {
    const p: Puzzle = {width:3,height:3,holes,cornerBridges:extra?[{a:0,b:4}]:[],clues:[]};
    const g = createEngine(p).grid;
    const towers = [1,2,4,5].map((c,i)=>({type:'watchtower' as const,x:c%3,y:1+Math.floor(c/3),count:[2,1,3,2][i]}));
    const watch = new WatchtowerRule(towers,g);
    const etched = [0,4,7];
    const meticulous = new MeticulousRule(Uint8Array.from(g.active,(_,i)=>Number(etched.includes(i))),[],{mismatch:true});
    const inside = new Int32Array(g.cells), cells: number[] = [];
    const state = new State(g);
    for (const c of [7,8]) for (const e of g.adjEdge[c]) {
      const d = g.edgeA[e] === c ? g.edgeB[e] : g.edgeA[e];
      assert.ok(state.setEdge(e,d === 7 || d === 8 ? JOIN : WALL));
    }
    for (let stamp = 1; stamp < 128; stamp++) {
      cells.length = 0;
      for (let c = 0; c < 7; c++) if (g.active[c] && (stamp & (1<<c))) { cells.push(c); inside[c] = stamp; }
      if (!cells.length) continue;
      const ref = towers.some(({x,y,count}) => {
        const a = y*3+x, quad = [a-4,a-3,a-1,a].filter(c=>!holes.includes(c));
        const hit = quad.filter(c=>cells.includes(c));
        return hit.length > 0 && ((count === 1 && hit.length < quad.length) ||
          quad.length-hit.length+1 < count || (!extra && count === 2 && quad.length === 4 &&
          hit.length === 2 && [2,4].includes(hit[1]-hit[0]) && hit[0]%3 !== hit[1]%3 &&
          Math.floor(hit[0]/3) !== Math.floor(hit[1]/3)));
      });
      const base = state.comp(cells[0]);
      assert.equal(watch.placementConflict(state,base,cells,inside,stamp),ref);
      const clash = [...state.comps.values()].some(c => c.id !== base.id && !cells.includes(c.cells[0]) &&
        c.cells.every(x=>g.adjEdge[x].every(e=>state.edge[e])) && shape(c.cells,3,etched) === shape(cells,3,etched));
      assert.equal(meticulous.placementConflict(state,base,cells,inside,stamp),clash);
    }
  }
});

test('bounded witness cutoffs are inconclusive, preserve root marks and never duplicate exact partitions', () => {
  const p: Puzzle = {width:3,height:3,etched:[0,2,4,6,8],walls:[{a:0,b:1}],
    clues:[{type:'submatch'},{type:'anchor',cell:3,side:'right'},{type:'balloon',cell:1,side:'down'}]};
  assert.ok(oracle(p).length > 1);
  for (const variant of [p,{...p,etched:[],cornerBridges:[{a:0,b:4}]}]) {
    const answers = compare(variant);
    const engine = createEngine(variant), root = initialState(engine)!;
    const before = root.edge.slice(), ids = root.compOf.slice();
    const seen = new Set<string>();
    const collect = (l: Int32Array) => {
      assert.ok(answers.some(a => key(a) === key(l)));
      root.edge.forEach((v,e) => {
        if (v) assert.equal(l[root.grid.edgeA[e]] === l[root.grid.edgeB[e]],v===JOIN);
      });
      seen.add(key(l));
      return false;
    };
    for (const cap of [0,variant.cornerBridges ? 1 : 16/256]) {
      const trial = submatchWitnesses(engine,root,Infinity,cap,collect);
      assert.equal(trial.aborted,true);
      assert.equal(trial.stage,cap?'rows':'tiles');
      assert.deepEqual(root.edge,before);
      assert.deepEqual(root.compOf,ids);
    }
    submatchWitnesses(engine,root,Infinity,1000,collect);
    assert.ok(seen.size);
    // The witness labels use anchor cell IDs. Exact DFS rediscovers
    // those same partitions with dense labels and must count each once.
    const exact = solve(engine,{limit:answers.length + 1});
    assert.equal(exact.aborted,false);
    assert.deepEqual(exact.solutions.map(key).sort(),answers.map(key).sort());
    assert.deepEqual(root.edge,before);
    for (const limit of [1,2]) {
      const result = solve(engine,{limit});
      assert.equal(result.aborted,false);
      assert.equal(new Set(result.solutions.map(key)).size,limit);
      assert.ok(result.solutions.every(l=>answers.some(a=>key(a)===key(l))));
    }
    assert.equal(solve(engine,{limit:2,nodeLimit:0}).aborted,true);
  }
});
