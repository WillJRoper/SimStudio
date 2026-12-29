/**
 * Tests of the physics settings: tuning them, finding what changed, and checking ones read in.
 */

import { expect, test } from "vitest";
import { changes, PLAIN, sound, tuned } from "./physics";

/** A tuning changes only what it names and leaves the settings it started from alone. */
test("a tuning changes only what it names", () => {
  const hot = tuned(PLAIN, { cooling: { on: true } }, { cooling: { rate: 50 }, gravity: { on: true } });
  expect(hot.cooling).toEqual({ on: true, rate: 50, floor: 0.01 });
  expect(hot.gravity.on).toBe(true);
  expect(hot.gas).toEqual(PLAIN.gas);
  expect(PLAIN.cooling.on).toBe(false);
});

/** What `changes` finds is exactly what `tuned` needs to get back. */
test("changes are what a tuning needs to get back", () => {
  const tuning = { starFormation: { on: true, efficiency: 0.03 }, feedback: { starKick: true } };
  expect(changes(PLAIN, tuned(PLAIN, tuning))).toEqual(tuning);
  expect(changes(PLAIN, PLAIN)).toEqual({});
});

/** Settings from outside lose anything unknown, of the wrong kind or out of range. */
test("settings from outside are checked", () => {
  expect(sound({ gas: { gamma: 99, bogus: 1 }, cooling: { on: "yes", rate: -1 }, nonsense: { on: true } })).toEqual({ gas: { gamma: 3 } });
  expect(sound(null)).toEqual({});
});

/** Flat settings from before the grouping, and the older feedback form, still read. */
test("flat settings from older files still read", () => {
  expect(sound({ gravity: true, strength: 2, hydro: false, forming: "stars", sinkEnergy: 0.3, feedback: "kick" })).toEqual({
    gravity: { on: true, strength: 2 },
    gas: { on: false },
    starFormation: { on: true },
    feedback: { holeEnergy: 0.3, starHeat: false, starKick: true, holeHeat: false, holeKick: true },
  });
});
