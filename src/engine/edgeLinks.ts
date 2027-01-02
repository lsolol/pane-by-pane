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

  record(e: number, value: number, s: Pick<State, 'edge'>, v4 = false): void {
    const key = e * 2 + value - 1;
    this.snapshots.set(key, v4 ? s.edge.slice() : s.edge);
    for (let i = 0; i < s.edge.length; i++) {
      if (!s.edge[i] || this.base.edge[i] || i === e) continue;
      const mark = i * 2 + s.edge[i] - 1;
      this.rows[key].add(mark);
      this.rows[mark ^ 1].add(key ^ 1);
    }
  }

  // Freeze each pass so an implication derived on this pass cannot be
  // used as a free premise later in the same pass. BFS prefixes are
  // replayed in increasing distance, stopping at the first useful depth.
  private refineFull(engine: Engine, end: number): Deduction[] {
    const base = this.base;
    const found: Deduction[] = [];
    // A consequence obtained on pass p is usable by the opposite side
    // on the same pass, but enters the graph only on p+1.
    const proofs = new Map<number, Map<number, { depth: number; paths: number[][] }>>();
    let hasMinFloor = false;
    for (let pass = 1; pass <= 5; pass++) {
      const updates = new Map<number, Uint8Array>();
      for (const [key, old] of this.snapshots) {
        const parent = new Map([[key, -1]]);
        let layer = [key];
        const trail = (m: number) => {
          const path = [];
          for (; m >= 0; m = parent.get(m)!) path.push(m);
          return path.reverse();
        };
        const pivot = key >> 1;
        const s = base.clone();
        for (let i = 0; i < old.length; i++) if (old[i]) s.setEdge(i, old[i] as 1 | 2);
        const links: number[][] = [];
        for (let depth = 2; layer.length; depth++) {
          if (Date.now() >= end) return [];
          if (hasMinFloor && depth > 2) break;
          const next: number[] = [];
          let conflict = false;
          for (const from of layer) for (const m of this.rows[from]) {
            if (parent.has(m)) continue;
            parent.set(m, from);
            next.push(m);
            if (old[m >> 1] !== (m & 1 ? WALL : JOIN)) links.push(trail(m));
            if (!s.setEdge(m >> 1, m & 1 ? WALL : JOIN)) conflict = true;
          }
          layer = next;
          if (!conflict && !links.length) continue;
          const evidence = { pivot, links: links.slice(), technique: 'edge-links', tier: 6, linkDepth: depth, linkPasses: pass };
          if (conflict || !propagate(engine, s, { explicitSmall: false, deadlineMs: end })) {
            if (Date.now() >= end) return [];
            found.push({ ...evidence, edge: pivot, value: key & 1 ? JOIN : WALL });
            if (pass === 1 && depth <= 2) hasMinFloor = true;
            break;
          }
          if (Date.now() >= end) return [];
          const other = updates.get(key ^ 1) ?? this.snapshots.get(key ^ 1)!;
          const byTarget = proofs.get(key) ?? new Map<number, { depth: number; paths: number[][] }>();
          proofs.set(key, byTarget);
          for (let i = 0; i < s.edge.length; i++) {
            if (base.edge[i] || !s.edge[i]) continue;
            if (!old[i] && !byTarget.has(i)) byTarget.set(i, { depth, paths: evidence.links });
            if (!other || s.edge[i] !== other[i]) continue;
            const first = byTarget.get(i), second = proofs.get(key ^ 1)?.get(i);
            if (!first && !second) continue;
            const linkDepth = Math.max(first?.depth ?? 1, second?.depth ?? 1);
            found.push({ ...evidence, edge: i, value: s.edge[i] as 1 | 2,
              linkDepth,
              links: [...(first?.paths ?? []), ...(second?.paths ?? [])] });
            if (pass === 1 && linkDepth <= 2) hasMinFloor = true;
          }
          updates.set(key, s.edge.slice());
          if (!next.length) break;
        }
      }
      if (!updates.size || found.length) break;
      for (const [key, edge] of updates) this.record(key >> 1, 1 + (key & 1), { edge }, true);
    }
    return found;
  }

  refine(engine: Engine, deadline?: number, v4 = false): Deduction[] {
    if (v4) return this.refineFull(engine, deadline ?? Infinity);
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
