import { verify, type Engine } from './engine.ts';
import { connected, cutoff } from './sectionCover.ts';
import { buildEtchedMask, meticulousTranslationKey, regionAspect, translationKey } from './rules/dlc.ts';
import { WALL, type State } from './state.ts';
import type { CaliperAspect, Labels } from './types.ts';

interface Pack { key: string; rows: number[][] }

// Bounded template sizes, routes and singleton leftovers are heuristics.
// No conclusion about missing solutions leaves this function.
export function replicaCaliperWitnesses(engine: Engine, start: State, end: number, nodeLimit: number) {
  const result: { nodes: number; labels?: Labels } = { nodes: 0 };
  const g = engine.grid, p = engine.puzzle, n = g.cells, w = g.w;
  const types = new Set(p.clues.map(c => c.type)), material = types.has('meticulous');
  if (g.activeCount !== n || g.extraEdges?.length || !types.has('replicas') || !types.has('calipers') ||
      (material ? types.size !== 3 || n > 100 : types.size !== 2 || p.walls?.length)) return result;
  const now = Date.now(), deadline = now + Math.min(material ? 500 : 800, (end-now)/2);
  let visits = 0, packs = 0;
  function tick() {
    if ((visits++ & 63) === 0) {
      if (result.nodes >= nodeLimit || Date.now() >= deadline) throw cutoff;
      result.nodes++;
    }
    if (visits > 4_000_000 || packs >= 40_000) throw cutoff;
  }
  const idx = Array.from({length:n}, (_,i) => i);
  const adj = idx.map(i => Array.from(g.adj[i]).filter((_,j) => start.edge[g.adjEdge[i][j]] !== WALL));
  const walls = idx.map(i => Array.from(g.adj[i]).filter((_,j) => start.edge[g.adjEdge[i][j]] === WALL));
  const etched = buildEtchedMask(g,p.etched);
  const symbols = new Map<number, number[]>(), mark: (number | undefined)[] = [];
  const aspect: (CaliperAspect | undefined)[] = [];
  for (const c of p.clues) {
    if (c.type === 'replicas') {
      mark[c.cell] = c.symbol;
      const marks = symbols.get(c.symbol) ?? [];
      marks.push(c.cell);
      symbols.set(c.symbol, marks);
    } else if (c.type === 'calipers') aspect[c.cell] = c.aspect;
  }
  const calipers = idx.filter(i => aspect[i]);
  const x = (i: number) => i % w, y = (i: number) => Math.floor(i/w);
  function shiftCell(i: number, dx: number, dy: number) {
    const u = x(i)+dx, v = y(i)+dy;
    return u < 0 || v < 0 || u >= w || v >= g.h ? -1 : v*w+u;
  }
  function closed(row: number[]) {
    for (const i of row) {
      for (const j of walls[i]) if (row.includes(j)) return false;
      const comp = start.comp(i);
      if (comp.cells.length > 1 && comp.cells.some(j => !row.includes(j))) return false;
    }
    return true;
  }
  function key(row: number[]) {
    return material ? meticulousTranslationKey(w,row,etched) : translationKey(w,row);
  }
  function small(symbol: number, marks: number[]) {
    const seed = marks.reduce((a,b) => adj[b].length < adj[a].length ? b : a);
    const options: Pack[] = [];
    connected([seed],adj,new Uint8Array(n).fill(1), q => {
      tick();
      let required: CaliperAspect | undefined;
      for (const i of q) {
        if (mark[i] !== undefined && mark[i] !== symbol) return false;
        if (aspect[i] && (required ??= aspect[i]) !== aspect[i]) return false;
      }
      if (closed(q) && (!required || regionAspect(w,q) === required)) {
        const shape = key(q), actual = regionAspect(w,q);
        const rows = [q.slice()], used = new Set(q);
        function rec() {
          tick();
          const m = marks.find(i => !used.has(i));
          if (m === undefined) {
            options.push({key: shape, rows: rows.slice()});
            packs++;
            return;
          }
          outer: for (const u of q) {
            const row: number[] = [];
            for (const i of q) {
              const j = shiftCell(i,x(m)-x(u),y(m)-y(u));
              if (j < 0 || used.has(j) || (material && etched[i] !== etched[j]) ||
                  (mark[j] !== undefined && mark[j] !== symbol) || (aspect[j] && aspect[j] !== actual)) continue outer;
              row.push(j);
            }
            if (!closed(row)) continue;
            rows.push(row);
            for (const j of row) used.add(j);
            rec();
            rows.pop();
            for (const j of row) used.delete(j);
          }
        }
        rec();
      }
      return q.length < (material ? 9 : 5);
    });
    return options.sort((a,b) => a.rows[0].length - b.rows[0].length);
  }

  const fillers: number[][][] = idx.map(() => []);
  const labels = new Int32Array(n).fill(-1), keys = new Set<string>();
  let depth = 0;
  function free(row: number[]) { return row.every(i => labels[i] < 0); }
  function push(row: number[]) { for (const i of row) labels[i] = depth; depth++; }
  function pop(row: number[]) { for (const i of row) labels[i] = -1; depth--; }
  function fill() {
    connected(idx, adj, Uint8Array.from(idx,i => Number(mark[i] === undefined)), q => {
      tick();
      let required: CaliperAspect | undefined;
      for (const i of q) if (aspect[i] && (required ??= aspect[i]) !== aspect[i]) return false;
      if (required && regionAspect(w,q) === required && closed(q)) {
        const row = q.slice();
        for (const i of q) if (aspect[i]) fillers[i].push(row);
      }
      return q.length < (material ? 8 : 6);
    });
    for (const list of fillers) list.sort((a,b) => a.length-b.length);
    calipers.sort((a,b) => fillers[a].length - fillers[b].length);
  }
  let shiftEnd = Infinity;
  function search(groups: Pack[][], j = 0): boolean {
    tick();
    if (visits > shiftEnd) return false;
    if (j < groups.length) {
      for (const {key,rows} of groups[j]) {
        tick();
        if (visits > shiftEnd) return false;
        if (keys.has(key) || !rows.every(free)) continue;
        keys.add(key);
        rows.forEach(push);
        if (search(groups,j+1)) return true;
        rows.forEach(pop);
        keys.delete(key);
      }
      return false;
    }
    let best: number[][] | undefined;
    for (const i of calipers) if (labels[i] < 0) {
      const options = fillers[i].filter(free);
      if (!options.length && !material) {
        const legal = Uint8Array.from(idx,k => Number(labels[k] < 0 && (!aspect[k] || aspect[k] === aspect[i])));
        const stop = Math.min(shiftEnd, visits + 5000);
        connected([i],adj,legal,q => {
          tick();
          if (visits > stop || options.length >= 10) return false;
          if (regionAspect(w,q) === aspect[i] && closed(q)) { options.push(q.slice()); return false; }
          return q.length < 15;
        });
      }
      if (!options.length) return false;
      if (!best || options.length < best.length) best = options;
    }
    if (best) {
      for (const row of best) {
        push(row);
        if (search(groups,j)) return true;
        pop(row);
      }
      return false;
    }
    // Leave each unused JOIN component intact.
    const ids = new Map<number, number>();
    const candidate = labels.map((v,i) => {
      const id = v < 0 ? n + start.compOf[i] : v;
      if (!ids.has(id)) ids.set(id,ids.size);
      return ids.get(id)!;
    });
    if (!verify(engine,candidate)) return false;
    result.labels = candidate;
    return true;
  }

  // Try copies extending inward from opposite ends of a frame side.
  // Route each required terminal back to the template along a near-shortest path.
  function long(symbol: number, origin: number, far: number, dx: number, dy: number,
    required: CaliperAspect, base: number[]) {
    const options: Pack[] = [], seen = new Set<string>();
    const forward = (i: number) => shiftCell(i,dx,dy), back = (i: number) => shiftCell(i,-dx,-dy);
    const legal = (i: number) => i >= 0 && (mark[i] === undefined || mark[i] === symbol) &&
      (!aspect[i] || aspect[i] === required);
    const ok = idx.map(i => legal(i) && legal(back(i)));
    if (base.some(i => !ok[i])) return options;
    const q = [far], used = new Set(q);
    const blocked = (i: number) => used.has(forward(i)) || used.has(back(i));
    let terminalEnd = 0;
    function grow(terminals: number[]) {
      tick();
      if (visits > terminalEnd || options.length >= 3000) return;
      const goal = terminals.find(i => !used.has(i));
      if (goal === undefined) {
        if (regionAspect(w,q) !== required || !closed(q)) return;
        const copy = q.map(back);
        if (!copy.includes(origin) || !closed(copy)) return;
        const shape = key(q);
        if (!seen.has(shape)) {
          seen.add(shape);
          options.push({key: shape, rows: [q.slice(),copy]});
          packs++;
        }
        return;
      }
      if (blocked(goal)) return;
      const dist = new Int32Array(n).fill(n+1), queue = q.slice();
      for (const i of q) dist[i] = 0;
      for (const i of queue) for (const j of adj[i]) if (ok[j] && dist[j] > n && !blocked(j)) {
        dist[j] = dist[i]+1;
        queue.push(j);
      }
      function walk(i: number, left: number) {
        tick();
        if (visits > terminalEnd || options.length >= 3000 || dist[i] > left || used.has(i) || blocked(i)) return;
        used.add(i);
        q.push(i);
        if (dist[i] === 1) grow(terminals);
        else for (const j of adj[i]) {
          if (!adj[j].some(k => k !== i && used.has(k) && dist[k] > 0)) walk(j,left-1);
        }
        q.pop();
        used.delete(i);
      }
      walk(goal, Math.min(22-q.length,dist[goal]+6));
    }
    for (const i of [-1,...idx]) {
      if (i >= 0 && (aspect[i] !== required || !ok[i] || base.includes(i))) continue;
      terminalEnd = Math.min(shiftEnd, visits + 60_000);
      grow(i < 0 ? base : [...base,i]);
    }
    return options.sort((a,b) => a.rows[0].length-b.rows[0].length);
  }

  try {
    tick();
    const groups = new Map<number, Pack[]>();
    function others(skip?: number) {
      const lists: Pack[][] = [];
      for (const [symbol,marks] of symbols) if (symbol !== skip) {
        if (!groups.has(symbol)) groups.set(symbol,small(symbol,marks));
        lists.push(groups.get(symbol)!);
      }
      return lists;
    }
    const bySize = (a: Pack[], b: Pack[]) => a.length-b.length;
    if (material) {
      const lists = others();
      fill();
      search(lists.sort(bySize));
    } else {
      fill();
      for (const vertical of [true,false]) for (const reverse of [false,true]) {
        const length = vertical ? g.h : w;
        const sx = vertical ? 0 : reverse ? -1 : 1, sy = vertical ? reverse ? -1 : 1 : 0;
        const required = vertical ? 'wide' : 'tall';
        for (const origin of calipers) {
          if (aspect[origin] !== required || (vertical ? x(origin) !== 0 && x(origin) !== w-1 :
              y(origin) !== 0 && y(origin) !== g.h-1)) continue;
          const far = shiftCell(origin,sx*(length-1),sy*(length-1));
          const symbol = mark[far];
          if (far < 0 || symbol === undefined) continue;
          const lists = others(symbol);
          const shifts = Array.from({length:length-1},(_,i) => i+1)
            .sort((a,b) => Math.abs(2*a-length)-Math.abs(2*b-length));
          for (const step of shifts) {
            const dx = sx*step, dy = sy*step;
            shiftEnd = visits + 300_000;
            const marks = symbols.get(symbol)!;
            // Try both copies for marks in the overlapping strip.
            function split(j: number, base: number[]): boolean {
              tick();
              if (visits > shiftEnd) return false;
              if (j === marks.length) {
                const options = long(symbol!,origin,far,dx,dy,required,[...new Set(base)]);
                return !!options.length && search([...lists,options].sort(bySize));
              }
              const i = marks[j], image = shiftCell(i,dx,dy);
              return (shiftCell(i,-dx,-dy) >= 0 && split(j+1,[...base,i])) ||
                (image >= 0 && split(j+1,[...base,image]));
            }
            if (split(0,[far,shiftCell(origin,dx,dy)])) return result;
          }
        }
      }
    }
  } catch (err) {
    if (err !== cutoff) throw err;
  }
  return result;
}
