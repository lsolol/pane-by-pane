import type { Puzzle } from '../engine/types.ts';
import { buildWalkthrough } from '../engine/walkthrough.ts';

// Kept separate from generation so closing the panel cancels only this solve.
self.onmessage = (event: MessageEvent<Puzzle>) => {
  const result = buildWalkthrough(event.data, { deadlineMs: Date.now() + 30_000 });
  self.postMessage(result);
};
