import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createEngine, type Step } from '../src/engine/engine.ts';
import { difficultyScore, solveLogically, starsFor } from '../src/engine/logical.ts';
import { buildDlcRandomOptions } from '../src/web/randomGenerator.ts';
import type { Puzzle } from '../src/engine/types.ts';

test('Lunar calibration uses the trace, never a requested rating or preset metadata', () => {
  const board: Puzzle = {width:6,height:6,etched:[0,1,3,4],clues:[{type:'balance',cell:4,lean:'equal'}]};
  const other = {...board, officialDifficulty:7, stars:[6,7], id:'Example'};
  const steps: Step[] = [{tier:1,edges:2,techniques:{'size-full':2}}];
  const score = (p: Puzzle) => difficultyScore({steps,maxTier:3,solved:true},createEngine(p));
  const initial=score(board);
  assert.equal(initial,score(other));
  for(let i=0;i<4;i++) steps.push({tier:5,edges:1,techniques:{bifurcation:1}});
  assert.ok(score(board)>initial);
});

test('A star cap cannot reject a solved DLC trace that is in range', () => {
  for (const board of [
    {width:4,height:2,etched:[0,1,2,3],clues:[{type:'sectioned',count:2},{type:'range',min:2,max:2}]},
    {width:6,height:1,etched:[0,2,4],clues:[{type:'etchedPrecision',count:1},
      ...[0,2,4].map(cell=>({type:'polyomino' as const,cell,shape:'0,0;1,0'}))]},
  ] satisfies Puzzle[]) {
    const full=solveLogically(board);
    assert.ok(full.solved);
    assert.equal(starsFor(full.difficulty),full.stars);
    const capped=solveLogically(board,{maxStars:full.stars});
    assert.ok(capped.solved);
    assert.equal(capped.stars,full.stars);
  }
});

test('Auto scales DLC boards by difficulty and respects explicit dimensions', () => {
  const size=(star:number) => buildDlcRandomOptions([star,star],()=>0.5,'auto').width;
  assert.ok(size(1)<size(4) && size(4)<size(7));
  for(const n of [4,8,12,16,20]){
    const options=buildDlcRandomOptions([7,7],()=>0.9,`${n}`);
    assert.deepEqual([options.width,options.height],[n,n]);
  }
});
