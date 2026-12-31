import { propagate, type Engine } from './engine.ts';
import type { Deduction } from './rules/rule.ts';
import type { State } from './state.ts';
import { JOIN, WALL } from './state.ts';

/**
 * Each row records necessary consequences of one mark, never another
 * hypothesis inside that mark. A ⇒ B also proves ¬B ⇒ ¬A. Compose those
 * links and revisit a row only when a new consequence reaches it.
 * Rows are local to one board position, so undo and other branches are safe.
 */
export class EdgeLinks {
  private rows: Set<number>[];
  private snapshots = new Map<number, Uint8Array>();
  constructor(privateBase: State) {
    this.base = privateBase;
    this.rows = Array.from({ length: privateBase.grid.edges * 2 }, () => new Set<number>());
  }
  private base: State;

  record(e: number, value: number, s: State): void {
    const key = e * 2 + value - 1;
    this.snapshots.set(key, s.edge);
    for (let i = 0; i < s.edge.length; i++) {
      if (!s.edge[i] || this.base.edge[i] || i === e) continue;
      const mark = i * 2 + s.edge[i] - 1;
      this.rows[key].add(mark);
      this.rows[mark ^ 1].add(key ^ 1);
    }
  }

  refine(engine: Engine, deadline?: number): Deduction[] {
    const forced = new Map<number, Deduction>();
    const seen = new Int32Array(this.rows.length);
    const queue: number[] = [];
    const parent = new Int32Array(this.rows.length);
    const path = (end: number) => {
      const chain: number[] = [];
      for (let n = end; n !== -1; n = parent[n]) chain.push(n);
      return chain.reverse();
    };
    let stamp = 0;
    for (let pass = 0; pass < 5; pass++) {
      let changed = false;
      for (const [key, old] of this.snapshots) {
        if (forced.size >= 12 || (deadline !== undefined && Date.now() >= deadline)) return [...forced.values()];
        const e = key >> 1;
        if (forced.has(e)) continue;
        stamp++;
        seen[key] = stamp;
        queue.length = 0;
        queue.push(key);
        parent[key] = -1;
        let links: number[][] | undefined;
        const failure: { rule?: string } = {};
        let extra = false,
          conflict = false;
        for (let j = 0; j < queue.length && !conflict; j++) {
          for (const mark of this.rows[queue[j]]) {
            if (seen[mark] === stamp) continue;
            parent[mark] = queue[j];
            if (seen[mark ^ 1] === stamp) {
              links = [path(mark), path(mark ^ 1)];
              conflict = true;
              break;
            }
            if (!old[mark >> 1]) extra = true;
            seen[mark] = stamp;
            queue.push(mark);
          }
        }
        if (!conflict && !extra) continue;
        const evidence = () => ({
          linkDepth: Math.max(0, ...(links ?? queue.filter(m => !old[m >> 1]).map(path)).map(chain => chain.length)),
          linkPasses: pass + 1,
        });
        if (!conflict) {
          const s = this.base.clone();
          for (const mark of queue)
            if (!s.setEdge(mark >> 1, mark & 1 ? WALL : JOIN)) {
              conflict = true;
              break;
            }
          if (!conflict && propagate(engine, s, { settledRef: { count: 0 }, failure })) {
            this.record(e, (key & 1) + 1, s);
            changed = true;
            const opposite = this.snapshots.get(key ^ 1);
            if (opposite) {
              const stats = evidence();
              for (let i = 0; i < s.edge.length; i++) {
                if (s.edge[i] && !this.base.edge[i] && s.edge[i] === opposite[i]) {
                  forced.set(i, { edge: i, value: s.edge[i] as 1 | 2, technique: 'edge-links', tier: 6, ...stats, pivot: e });
                }
              }
            }
            continue;
          }
        }
        const stats = evidence();
        if (!links) links = queue.filter(m => !old[m >> 1]).slice(0, 3).map(path);
        forced.set(e, { edge: e, value: key & 1 ? JOIN : WALL, technique: 'edge-links', tier: 6, ...stats, pivot: e, links, linkFailure: conflict && links.length === 2 && (links[0].at(-1)! ^ 1) === links[1].at(-1) ? undefined : failure.rule ?? "conflict-edge" });
      }
      if (!changed || forced.size) break;
    }
    return [...forced.values()];
  }
}
