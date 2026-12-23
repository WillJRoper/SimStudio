// The rewind tape's memory: moments of the simulation, thinned with age.

import type { Edges } from "./edges";
import type { Sums } from "./readouts";

/** The simulation at one time. `edit` marks a moment kept because an edit came next. */
export interface Moment {
  /** What the edges of the box did then. */
  edges: Edges;
  time: number;
  state: Float32Array<ArrayBuffer>;
  particles: Float32Array<ArrayBuffer>;
  edit: boolean;
  /** Totals at this moment, for the readouts. */
  sums: Sums;
}

/**
 * Which moment to drop when the tape is full: the one whose loss leaves the
 * smallest gap for its age, so old history thins and recent history stays
 * fine. The first and last are always kept, and so are moments before an
 * edit while anything else can go, so undo outlives a long run.
 */
export function spare(times: number[], now: number, kept: boolean[] = []): number {
  // Moments marked `kept` go only when there is nothing else to drop.
  if (kept.length && times.slice(1, -1).every((_, i) => kept[i + 1])) kept = [];
  let best = 1;
  let least = Infinity;
  for (let i = 1; i < times.length - 1; i++) {
    if (kept[i]) continue;
    const cost = (times[i + 1] - times[i - 1]) / (now - times[i] + 1e-9);
    if (cost < least) [best, least] = [i, cost];
  }
  return best;
}
