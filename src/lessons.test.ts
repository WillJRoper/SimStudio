import { expect, test } from "vitest";
import { LESSONS, reached } from "./lessons";
import { SCENES } from "./sim/scenes";
import { PLAIN, tuned } from "./sim/physics";

test("every lesson starts from a scene that exists", () => {
  for (const lesson of LESSONS) expect(SCENES.some((scene) => scene.name === lesson.scene)).toBe(true);
});

test("steps are reached in order and stay reached", () => {
  const stars = LESSONS.find((lesson) => lesson.name === "make stars")!;
  const now = { time: 0, physics: tuned(PLAIN, { cooling: { on: true } }), history: [], acts: new Set<string>() };
  // Cooling is on, but the first step is not done, so nothing counts yet.
  expect(reached(stars, now)).toBe(0);
  expect(reached(stars, { ...now, time: 0.1 })).toBe(2);
  expect(reached(stars, now, 2)).toBe(2);
});
