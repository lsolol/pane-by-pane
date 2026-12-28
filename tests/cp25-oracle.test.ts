import test from 'node:test';
import { registerHooks } from 'node:module';
import assert from 'node:assert/strict';
import { createEngine, initialState, verify } from '../src/engine/engine.ts';
import { edgeBetween } from '../src/engine/grid.ts';
import { State, JOIN, WALL } from '../src/engine/state.ts';
import { solve } from '../src/engine/solver.ts';
import { dlcCover } from '../src/engine/dlcCover.ts';
import { sectionTrees } from '../src/engine/sectionTrees.ts';
import { replicaCaliperWitnesses } from '../src/engine/replicaCaliperWitnesses.ts';
import type { Puzzle, Side, Clue } from '../src/engine/types.ts';

// Independent D4 canonicalization by swapping and reflecting axes.
function shape(xs: number[], w: number, glass: number[] = [], translate = false) {
  const keys: string[] = [];
  for (const swap of [false, true]) for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
    const points = xs.map(c => {
      const x = c % w, y = Math.floor(c / w);
      return [sx * (swap ? y : x), sy * (swap ? x : y), Number(glass.includes(c))];
    });
    const l = Math.min(...points.map(p => p[0])), t = Math.min(...points.map(p => p[1]));
    if (translate && (swap || sx !== 1 || sy !== 1)) continue;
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
  const material = p.clues.some(c => c.type === 'meticulous') ? et : [];
  const symbols = new Set(p.clues.flatMap(c => c.type === 'rose' ? c.symbols.map(s => s.cell) :
    'cell' in c ? [c.cell] : []));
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
    const replicas = new Map<number,string>(), outlines = new Set<string>();
    for (const r of groups) {
      if (parts(r,false).length !== 1) return;
      for (const c of p.clues) {
        if (c.type === 'sectioned' && parts(r,true).length !== c.count) return;
        if (c.type === 'range' && (r.length < (c.min ?? 1) || r.length > (c.max ?? n))) return;
        if (c.type === 'solitude' && r.filter(i => symbols.has(i)).length !== 1) return;
        if (c.type === 'mismatch') {
          const id = shape(r,w,material);
          if (outlines.has(id)) return;
          outlines.add(id);
        }
        if (c.type === 'calipers' && r.includes(c.cell)) {
          const dx = Math.max(...r.map(x))-Math.min(...r.map(x));
          const dy = Math.max(...r.map(y))-Math.min(...r.map(y));
          if (c.aspect !== (dx === dy ? 'equal' : dx > dy ? 'wide' : 'tall')) return;
        }
        if (c.type === 'replicas' && r.includes(c.cell)) {
          const id = shape(r,w,material,true);
          for (const [symbol,other] of replicas) if ((symbol === c.symbol) !== (id === other)) return;
          replicas.set(c.symbol,id);
        }
        if (c.type === 'rose') for (let j = 0; j < c.symbolCount; j++)
          if (c.symbols.filter(s => s.symbol === j && r.includes(s.cell)).length !== 1) return;
        if ((c.type === 'anchor' || c.type === 'balloon') && r.includes(c.cell) &&
            r.some(a => touches(a,c.side)) !== (c.type === 'anchor')) return;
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


type Decision = [number,number,typeof JOIN | typeof WALL];
function partial(p: Puzzle, decisions: Decision[] = []) {
  const e = createEngine(p), state = new State(e.grid);
  for (const {a,b} of p.walls ?? []) assert.ok(state.setEdge(edgeBetween(e.grid,a,b),WALL));
  for (const [a,b,v] of decisions) assert.ok(state.setEdge(edgeBetween(e.grid,a,b),v));
  return {e,state};
}
function compatible(labels: number[], decisions: Decision[]) {
  return decisions.every(([a,b,v]) => (labels[a] === labels[b]) === (v === JOIN));
}
function solitude(width: number, height: number, size: number, marks: Clue[], holes?: number[]): Puzzle {
  return {width,height,holes,clues:[{type:'range',min:size},{type:'range',max:size},{type:'solitude'},...marks]};
}
function cover(p: Puzzle, decisions: Decision[] = []) {
  const {e,state} = partial(p,decisions);
  for (const c of p.clues) if (c.type === 'range') {
    for (const comp of state.comps.values()) state.narrow(comp,c.min ?? 1,c.max ?? e.grid.cells);
  }
  const answers = compare(p).filter(l => compatible(l,decisions)).map(key);
  for (const limit of [1,2,30000]) {
    const r = dlcCover(e,state,Infinity,limit,100000)!;
    assert.equal(r.aborted,false);
    assert.equal(r.solutions.length,Math.min(answers.length,limit));
    assert.equal(new Set(r.solutions.map(key)).size,r.solutions.length);
    for (const l of r.solutions) assert.ok(answers.includes(key(l)));
  }
  return answers;
}

test('complete Solitude catalog intersects ranges and respects JOIN, WALL and hole sides', () => {
  const p = solitude(2,2,2,[{type:'anchor',cell:0,side:'up'},{type:'balloon',cell:3,side:'left'}]);
  assert.ok(cover(p).length);
  cover(p,[[0,2,JOIN],[0,1,WALL]]);
  assert.deepEqual(cover(p,[[0,1,JOIN],[1,3,JOIN]]),[]);
  const rose: Clue = {type:'rose',symbolCount:1,symbols:[0,4,8].map(cell => ({cell,symbol:0}))};
  assert.ok(cover(solitude(3,3,3,[rose])).length > 1);
  assert.ok(cover(solitude(3,4,3,[{type:'anchor',cell:3,side:'right'},
    {type:'balloon',cell:2,side:'down'},{type:'anchor',cell:10,side:'up'}],[1,4,7])).length);
  assert.deepEqual(cover(solitude(3,4,3,[{type:'balloon',cell:3,side:'right'},
    {type:'anchor',cell:2,side:'right'},{type:'anchor',cell:10,side:'up'}],[1,4,7])),[]);
  const mixed = solitude(3,3,4,[{type:'mismatch'},{type:'calipers',cell:0,aspect:'wide'},
    {type:'calipers',cell:8,aspect:'wide'}],[3]);
  assert.ok(cover(mixed).length);
});

test('bit 31 and seventh mask word, partial catalogs remain incomplete', () => {
  const cells = [30,31,32,33,192,193,194,195];
  const holes = Array.from({length:200},(_,i) => i).filter(i => !cells.includes(i));
  const p = solitude(20,10,2,[30,32,192,194].map(cell => ({type:'anchor',cell,side:'up'})),holes);
  assert.equal(cover(p).length,1);
  const {e,state} = partial({width:20,height:1,etched:[0],clues:[
    {type:'sectioned',count:2},{type:'anchor',cell:0,side:'left'}]});
  const r = dlcCover(e,state,Infinity,2,100000)!;
  assert.equal(r.aborted,true);
  assert.equal(r.solutions.length,0);
});

function stripes(count: number, height = 3): Puzzle {
  return {width:3,height,etched:count === 2 ? [0,1,2] : [0,1,2,6,7,8],
    walls:[{a:0,b:1}],clues:[{type:'sectioned',count}]};
}
function trees(p: Puzzle, decisions: Decision[] = []) {
  const {e,state} = partial(p,decisions), g = e.grid;
  const contacts: number[] = [];
  for (let i = 0; i < g.edges; i++) if (state.edge[i] !== WALL &&
      p.etched!.includes(g.edgeA[i]) !== p.etched!.includes(g.edgeB[i])) {
    contacts.push(i);
    assert.ok(state.setEdge(i,JOIN));
  }
  const k = p.clues.find(c => c.type === 'sectioned')!.count;
  assert.equal(contacts.length,3*(k-1));
  const branch = {...e,rules:[...e.rules,{kind:'count',init:()=>true,propagate:()=>true,
    check: (_g: typeof g,_l: Int32Array,regions: number[][]) => regions.length === 3}]};
  return (limit = 10000, deadline = Infinity) => sectionTrees(branch,state,contacts,k,deadline,limit);
}
test('tight trees, zero-weight leaves, walls and parallel contacts preserve both region counts', () => {
  for (const p of [stripes(2,2),stripes(2),stripes(3)]) {
    const expected = compare(p);
    for (const count of [2,3]) assert.ok(expected.some(l => new Set(l).size === count));
    const route = trees(p)();
    assert.ok(route.labels && expected.map(key).includes(key(route.labels)));
    for (const prefer of [undefined,route.labels]) for (const limit of [1,2]) {
      const r = solve(p,{limit,prefer});
      assert.equal(r.aborted,false);
      assert.equal(new Set(r.solutions.map(key)).size,limit);
      for (const l of r.solutions) assert.ok(expected.map(key).includes(key(l)));
    }
  }
  const unique = stripes(2,2);
  unique.walls!.push({a:1,b:2});
  assert.equal(compare(unique).length,1);
  const seed = trees(unique)().labels!;
  for (const prefer of [undefined,seed]) {
    const r = solve(unique,{limit:2,prefer});
    assert.equal(r.solutions.length,1);
    assert.equal(r.aborted,false);
  }
  const p = stripes(2);
  const walls: Decision[] = [[6,7,WALL],[7,8,WALL]];
  const route = trees(p,walls)();
  assert.ok(route.labels && compatible([...route.labels],walls));
  // Two joined seed columns overspend a bin, while a two-region
  // partition can still use parallel contacts.
  const merge: Decision[] = [[1,2,JOIN]];
  assert.equal(trees(p,merge)().labels,undefined);
  assert.ok(oracle(p).some(l => compatible(l,merge) && new Set(l).size === 2));
  const impossible: Puzzle = {width:3,height:2,etched:[0,2],walls:[{a:2,b:5}],
    clues:[{type:'sectioned',count:2}]};
  assert.equal(trees(impossible)().labels,undefined);
  assert.equal(compare(impossible).length,1);
  impossible.walls!.push({a:4,b:5});
  assert.equal(trees(impossible)().labels,undefined);
  assert.equal(compare(impossible).length,0);
});

const rep = (cell: number,symbol = 0): Clue => ({type:'replicas',cell,symbol});
const cal = (cell: number,aspect: 'wide'|'tall'|'equal'): Clue => ({type:'calipers',cell,aspect});
function witness(p: Puzzle, decisions: Decision[], hit: boolean) {
  const expected = compare(p).filter(l => compatible(l,decisions));
  const {e,state} = partial(p,decisions);
  const old = state.edge.slice();
  const route = replicaCaliperWitnesses(e,state,Infinity,50000);
  assert.deepEqual(state.edge,old);
  assert.equal(!!route.labels,hit);
  if (route.labels) assert.ok(expected.map(key).includes(key(route.labels)));
  return expected;
}
test('material replicas allow shared marks, translated nonaligned marks and reject swapped glass', () => {
  const p: Puzzle = {width:3,height:2,etched:[0,3],clues:[{type:'meticulous'},rep(0),rep(1),rep(5),cal(2,'wide')]};
  const decisions: Decision[] = [[0,1,JOIN],[1,2,JOIN],[0,3,WALL],[3,4,JOIN],[4,5,JOIN]];
  assert.equal(witness(p,decisions,true).length,1);
  assert.equal(witness({...p,etched:[0,5]},decisions,false).length,0);
  assert.ok(witness({...p,walls:[{a:1,b:4}]},[],true).length);
});
test('horizontal sparse templates use symbol zero, reject wrapping and fall back on missed routes', () => {
  const p: Puzzle = {width:3,height:3,clues:[cal(0,'tall'),rep(2),rep(3),rep(5)]};
  assert.ok(witness(p,[[0,1,WALL],[2,5,JOIN]],true).length);
  assert.ok(witness({...p,clues:[cal(2,'tall'),rep(0),rep(3),rep(5)]},[],true).length);
  const miss: Puzzle = {...p,clues:[cal(4,'equal'),rep(0),rep(8)]};
  assert.ok(witness(miss,[],false).length);
  assert.ok(initialState(createEngine(miss))!.unknownCount >= 12);
});

test('parallel contacts form a cycle after same-material contraction', () => {
  const p: Puzzle = {width:2,height:5,etched:[0,2,4,5,8,9],walls:[{a:2,b:4},{a:3,b:5}],
    clues:[{type:'sectioned',count:3}]};
  const route = trees(p,[[0,2,JOIN],[1,3,JOIN]])();
  assert.ok(route.nodes > 0);
  assert.equal(route.labels,undefined);
  assert.deepEqual(compare(p),[]);
});

test('cutoffs across catalog, support, DFS, assignment and painting preserve the root', () => {
  const p = solitude(3,3,3,[0,4,8].map(cell => ({type:'anchor',cell,side:'left'})));
  const {e,state} = partial(p);
  for (const comp of state.comps.values()) state.narrow(comp,3,3);
  const answers = oracle(p).map(key).sort();
  const full = dlcCover(e,state,Infinity,30000,100000)!;
  assert.deepEqual(full.solutions.map(key).sort(),answers);
  for (let cap = 0; cap < full.nodes; cap++) {
    const r = dlcCover(e,state,Infinity,30000,cap)!;
    assert.equal(r.aborted,true);
    for (const l of r.solutions) assert.ok(answers.includes(key(l)));
  }
  assert.ok(dlcCover(e,state,0,2,1000)!.aborted);
  const large = partial({width:5,height:4,clues:[{type:'range',min:4,max:4}]});
  for (const c of large.state.comps.values()) large.state.narrow(c,4,4);
  const run = (budget: number) => dlcCover(large.e,large.state,Infinity,1,budget)!;
  const complete = run(100000);
  assert.ok(complete.nodes > 10 && complete.solutions.length === 1);
  for (let budget = 0; budget < complete.nodes; budget++) assert.ok(run(budget).aborted);
  const route = trees(stripes(2));
  const first = route();
  assert.ok(first.labels);
  for (let cap = 0; cap < first.nodes; cap++) assert.deepEqual(route(cap),{nodes:cap});
  assert.deepEqual(route(1000,0),{nodes:0});
  assert.deepEqual(route(),first);
  assert.deepEqual(compare(p).map(key).sort(),answers);
});

test('bounded replica generation, routing, packing, filler and search budgets', () => {
  for (const material of [false,true]) {
    const p: Puzzle = {width:4,height:4,clues:[cal(0,'tall'),rep(3),rep(4),rep(7)]};
    if (material) p.clues.push({type:'meticulous'});
    const {e,state} = partial(p), old = state.edge.slice();
    const run = (budget: number, end = Infinity) => replicaCaliperWitnesses(e,state,end,budget);
    const full = run(50000);
    assert.ok(full.labels && verify(e,full.labels));
    for (let cap = 0; cap < full.nodes; cap++) assert.deepEqual(run(cap),{nodes:cap});
    assert.deepEqual(run(50000,0),{nodes:0});
    assert.deepEqual(state.edge,old);
    assert.deepEqual(run(50000),full);
    for (const nodeLimit of [0,1,2]) {
      const r = solve(p,{nodeLimit,limit:2});
      assert.ok(r.nodes <= nodeLimit || r.aborted);
      assert.ok(r.aborted || r.solutions.length === 2);
    }
  }
});

test('a nearly exhausted witness budget leaves the frontier only one node', async () => {
  // Load a private solver instance with an expensive, unsuccessful witness.
  // Exercise the actual frontier without spending 49,999 nodes in the test.
  const hook = registerHooks({
    resolve(specifier,context,next) {
      if (specifier === './replicaCaliperWitnesses.ts' && context.parentURL?.endsWith('?budget')) {
        const source = 'export function replicaCaliperWitnesses(){return {nodes:49999}}';
        return {shortCircuit:true,url:'data:text/javascript,' + encodeURIComponent(source)};
      }
      return next(specifier,context);
    },
  });
  try {
    const url = new URL('../src/engine/solver.ts?budget',import.meta.url);
    const isolated: typeof import('../src/engine/solver.ts') = await import(url.href);
    const p: Puzzle = {width:3,height:3,clues:[{type:'meticulous'},rep(0),rep(8),cal(4,'equal')]};
    assert.equal(initialState(createEngine(p))!.unknownCount,12);
    const r = isolated.solve(p,{nodeLimit:50000,limit:30000});
    assert.equal(r.nodes,50000);
    assert.equal(r.aborted,true);
    const fallback = isolated.solve(p,{nodeLimit:200000,limit:30000});
    assert.equal(fallback.aborted,false);
    assert.deepEqual(fallback.solutions.map(key).sort(),oracle(p).map(key).sort());
    compare(p);
  } finally { hook.deregister(); }
});
