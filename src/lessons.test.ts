/**
 * Tests of the guided lessons: that they can start, and that their steps count in order.
 */

import { expect, test } from "vitest";
import { LESSONS, reached } from "./lessons";
import { SCENES } from "./sim/scenes";
import { PLAIN, tuned } from "./sim/physics";

/** A lesson naming a scene that has been renamed or removed would open on nothing. */
test("every lesson starts from a scene that exists", () => {
  for (const lesson of LESSONS) expect(SCENES.some((scene) => scene.name === lesson.scene)).toBe(true);
});

/**
 * Steps must count strictly in order, and a step once done must stay done even when its condition
 * lapses.
 */
test("steps are reached in order and stay reached", () => {
  const stars = LESSONS.find((lesson) => lesson.name === "make stars")!;
  const now = { time: 0, physics: tuned(PLAIN, { cooling: { on: true } }), history: [], acts: new Set<string>() };

  // Cooling is on, but the first step is not done, so nothing counts yet.
  expect(reached(stars, now)).toBe(0);

  // Once time has passed, both the first and second steps count; and having got to two, we stay there
  expect(reached(stars, { ...now, time: 0.1 })).toBe(2);
  expect(reached(stars, now, 2)).toBe(2);
});
