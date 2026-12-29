/**
 * Guided lessons: a scene, and steps that each tell when they have been done.
 */

import type { Sums } from "./readouts";
import type { Physics, Tuning } from "./sim/physics";

/** What a step can look at to tell whether it is done. */
export interface Progress {
  /** The time the simulation has reached. */
  time: number;
  /** The physics settings in use. */
  physics: Physics;
  /** Totals at each moment the tape has kept, oldest first. */
  history: (Sums & { time: number })[];
  /**
   * What has been done on the canvas: tool names, "black hole" once one is placed, and "gas
   * sprayed" after a long spray of gas.
   */
  acts: Set<string>;
}

/** A guided lesson: where it starts and the steps to take from there. */
export interface Lesson {
  /** What the lesson is called in the menu. */
  name: string;
  /** The scene it starts from, by name. */
  scene: string;
  /** Physics settings changed from the scene's own, when the lesson is to switch them on. */
  physics?: Tuning;
  /** The steps in order: what each one tells the learner, and how it knows it has been done. */
  steps: { say: string; done: (now: Progress) => boolean }[];
}

/**
 * The totals at the latest moment the tape has kept.
 *
 * @param now What there is to look at.
 *
 * @returns The latest totals, or undefined with an empty tape.
 */
const last = (now: Progress) => now.history.at(-1);

/** The lessons on offer, in menu order. */
export const LESSONS: Lesson[] = [
  {
    name: "spiral arms from a flyby",
    scene: "galaxy flyby",
    steps: [
      {
        say: "In 1941 Erik Holmberg modelled two galaxies with 74 light bulbs, using the light falling on each bulb to stand in for gravity. Here are his two discs of stars, set to pass each other. Press play.",
        done: (now) => now.time > 0.02,
      },
      {
        say: "Watch the pass. Each disc pulls the near side of the other harder than the far side. The left disc turns the way it passes and is drawn out into two arms; the right one turns against and keeps its shape.",
        done: (now) => now.time > 1,
      },
      {
        say: "Click the left end of the tape to go back to the start. Then open physics, click gravity, double its strength, and play again: a harder pull, a tighter pass.",
        // A slider set to read 2 may sit a hair under it.
        done: (now) => now.physics.gravity.strength >= 1.9 && now.time > 0.3,
      },
    ],
  },
  {
    name: "make stars",
    scene: "collapsing cloud",
    physics: { cooling: { on: false }, starFormation: { on: false }, feedback: { starHeat: false, starKick: false, holeHeat: false } },
    steps: [
      {
        say: "This cloud of gas is falling in under its own gravity. Press play: as it is squeezed it heats up, and the heat holds it up.",
        done: (now) => now.time > 0.05,
      },
      { say: "Hot gas cannot make stars. Open physics and switch cooling on.", done: (now) => now.physics.cooling.on },
      {
        say: "Now let cold, dense gas turn into stars: open physics and switch star formation on.",
        done: (now) => now.physics.starFormation.on,
      },
      {
        say: "Play until a tenth of the gas has become stars. The readouts panel shows the masses.",
        done: (now) => !!last(now) && last(now)!.stars > 0.1 * now.history[0].gas,
      },
    ],
  },
  {
    name: "feed a black hole",
    scene: "blank canvas",
    steps: [
      { say: "Pick black hole in the material list and click on the canvas to place one.", done: (now) => now.acts.has("black hole") },
      { say: "Pick gas, take the spray, and hold it over the black hole for a few seconds to build a thick cloud around it.", done: (now) => now.acts.has("gas sprayed") },
      {
        say: "Press play. Gas that falls inside the ring is swallowed and the hole grows: play until it has put on a twentieth of its mass.",
        done: (now) => {
          // Growth is counted from the most the holes weighed when the first was placed and the
          // clock next moved on:
          // putting down more of them is not feeding one.
          // Find the moments with a black hole in the box
          const held = now.history.filter((sums) => sums.holes > 0);

          // How much did the holes weigh before the clock moved on?
          const placed = Math.max(...held.filter((sums) => sums.time <= held[0].time).map((sums) => sums.holes));

          // Has time passed, and have the holes put on a twentieth since?
          return now.time > 0.01 && held.length > 1 && held.at(-1)!.holes > 1.05 * placed;
        },
      },
    ],
  },
];

/**
 * How many of a lesson's steps are done, counting from the first.
 *
 * A later step does not count until those before it are.
 *
 * @param lesson The lesson being followed.
 * @param now What there is to look at.
 * @param already How many steps were done last time; a step once done stays done.
 *
 * @returns How many steps are done now.
 */
export function reached(lesson: Lesson, now: Progress, already = 0): number {
  // Carry on from where we got to, until we meet a step that isn't done
  let step = already;
  while (step < lesson.steps.length && lesson.steps[step].done(now)) step++;
  return step;
}
