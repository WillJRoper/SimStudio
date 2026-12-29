/**
 * The rewind tape's memory: moments of the simulation, thinned with age.
 */

import type { Edges } from "./edges";
import type { Sums } from "./readouts";

/** The simulation at one time. `edit` marks a moment kept because an edit came next. */
export interface Moment {
  /** What the edges of the box did then. */
  edges: Edges;
  /** The simulation's clock at this moment. */
  time: number;
  /** The gas state, four numbers a cell. */
  state: Float32Array<ArrayBuffer>;
  /** The particles, eight numbers each. */
  particles: Float32Array<ArrayBuffer>;
  /** Whether this moment is kept because an edit came next. */
  edit: boolean;
  /** Totals at this moment, for the readouts. */
  sums: Sums;
}

/**
 * Which moment to drop when the tape is full.
 *
 * It is the one whose loss leaves the smallest gap for its age, so old history
 * thins and recent history stays fine. The first and last are always kept, and
 * so are moments before an edit while anything else can go, so undo outlives a
 * long run.
 *
 * @param times The time of each moment on the tape, oldest first.
 * @param now The time the simulation has reached.
 * @param kept Which moments to hold on to while anything else can go.
 *
 * @returns The index of the moment to drop.
 */
export function spare(times: number[], now: number, kept: boolean[] = []): number {
  // Moments marked `kept` go only when there is nothing else to drop.
  if (kept.length && times.slice(1, -1).every((_, i) => kept[i + 1])) kept = [];

  // Look for the cheapest moment to lose (never the first or the last)
  let best = 1;
  let least = Infinity;
  for (let i = 1; i < times.length - 1; i++) {
    // Are we holding on to this one?
    if (kept[i]) continue;

    // The cost is the gap its loss would leave, over how long ago it was
    const cost = (times[i + 1] - times[i - 1]) / (now - times[i] + 1e-9);
    if (cost < least) [best, least] = [i, cost];
  }
  return best;
}
