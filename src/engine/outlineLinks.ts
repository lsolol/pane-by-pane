import { outlineRows } from './dlcCover.ts';
import type { Engine } from './engine.ts';
import type { Deduction } from './rules/rule.ts';
import { JOIN, WALL, type State } from './state.ts';

// Each cell selects one outline. Remove an outline if it conflicts with
// every alternative for any cell. Repeat the same test under ONE assumed
// outline at a time. No recursive splitting or completed-cover search.
export function outlineLinks(engine: Engine, state: State, end: number): Deduction[] {
  const rows = outlineRows(engine, state, end);
  if (!rows?.length || rows.length > 3500 || Date.now() >= end) return [];
  const g = engine.grid, n = rows.length, words = Math.ceil(n / 32);
  const columns: number[][] = Array.from({ length: g.cells }, () => []);
  const masks = columns.map(() => new Uint32Array(words));
  const forbidden = new Uint32Array(n * words);
  const kinds = new Set(engine.puzzle.clues.map(c => c.type));
  const pairs = engine.puzzle.clues.filter(c => c.type === 'gemini' || c.type === 'delta');
  const separate = kinds.has('sizeSeparation'), mingle = kinds.has('mingle');
  const match = kinds.has('match'), mismatch = kinds.has('mismatch');
  for (let j = 0; j < n; j++) for (const c of rows[j].cells) {
    columns[c].push(j);
    masks[c][j >>> 5] |= 1 << (j & 31);
  }
  const cells = state.compIds.map(i => state.compById[i]!.cells[0])
    .sort((a,b) => columns[a].length - columns[b].length);
  if (!columns[cells[0]]?.length) return [];
  const symbols = kinds.has('replicas');
  for (let j = 0; j < n; j++) {
    if (!(j & 15) && Date.now() >= end) return [];
    const a = rows[j], offset = j * words;
    for (const c of a.cells) for (let w = 0; w < words; w++) forbidden[offset+w] |= masks[c][w];
    forbidden[offset+(j >>> 5)] &= ~(1 << (j & 31));
    if (separate || mingle) for (const c of a.cells) for (const b of g.adj[c]) {
      for (const k of columns[b]) if (j !== k &&
        ((separate && rows[k].cells.length === a.cells.length) || (mingle && rows[k].key === a.key))) {
        forbidden[offset+(k >>> 5)] |= 1 << (k & 31);
      }
    }
    for (const p of pairs) {
      const { a: x, b: y } = p.edge;
      const other = a.cells.includes(x) ? y : a.cells.includes(y) ? x : -1;
      if (other >= 0) for (const k of columns[other]) {
        if (j !== k && (p.type === 'gemini') !== (a.key === rows[k].key))
          forbidden[offset+(k >>> 5)] |= 1 << (k & 31);
      }
    }
    if (match || mismatch || (symbols && a.symbol !== undefined)) for (let k = 0; k < j; k++) {
      const b = rows[k];
      if ((match && a.key !== b.key) || (mismatch && a.key === b.key) ||
          (a.symbol !== undefined && b.symbol !== undefined && (a.symbol === b.symbol) !== (a.translation === b.translation))) {
        forbidden[offset+(k >>> 5)] |= 1 << (k & 31);
        forbidden[k*words+(j >>> 5)] |= 1 << (j & 31);
      }
    }
  }
  const dead = new Uint32Array(words), trial = new Uint32Array(words);
  const common = new Uint32Array(words);
  function reduce(blocked: Uint32Array): boolean {
    for (let pass = 0; pass < 12; pass++) {
      if (Date.now() >= end) return true; // unfinished alternatives survive
      let changed = false;
      for (const c of cells) {
        let any = false;
        for (const j of columns[c]) {
          if (blocked[j >>> 5] & (1 << (j & 31))) continue;
          const offset = j * words;
          if (!any) {
            for (let w = 0; w < words; w++) common[w] = forbidden[offset+w] & ~blocked[w];
            any = true;
          } else {
            let more = 0;
            for (let w = 0; w < words; w++) more |= common[w] &= forbidden[offset+w];
            if (!more) break;
          }
        }
        if (!any) return false;
        for (let w = 0; w < words; w++) if (common[w]) {
          blocked[w] |= common[w];
          changed = true;
        }
      }
      if (!changed) break;
    }
    return true;
  }
  if (!reduce(dead)) return [];
  const tested = new Uint8Array(n);
  for (const c of cells) {
    if (Date.now() >= end) break;
    for (const j of columns[c]) {
      if (tested[j] || (dead[j >>> 5] & (1 << (j & 31)))) continue;
      if (Date.now() >= end) break;
      tested[j] = 1;
      for (let w = 0; w < words; w++) trial[w] = dead[w] | forbidden[j*words+w];
      if (!reduce(trial)) {
        dead[j >>> 5] |= 1 << (j & 31);
        if (!reduce(dead)) return [];
      }
    }
  }
  const out: Deduction[] = [];
  for (let e = 0; e < g.edges; e++) {
    if (state.edge[e]) continue;
    const a = g.edgeA[e], b = g.edgeB[e];
    let hits = 0, count = 0;
    for (const j of columns[a]) if (!(dead[j >>> 5] & (1 << (j & 31)))) {
      count++;
      if (rows[j].cells.includes(b)) hits++;
    }
    if (!count) return [];
    // Every counted placement contains a. A wall requires zero containing b.
    if (!hits || hits === count) out.push({edge:e, value:hits ? JOIN : WALL,
      technique:'cover-table', tier:6, tableMaxWidth:columns[a].length, tableSurvivors:count});
  }
  return out;
}
