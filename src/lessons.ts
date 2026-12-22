// Guided lessons: a scene, and steps that each tell when they have been done.

import type { Sums } from "./readouts";
import type { Physics } from "./sim/gas";

/** What a step can look at to tell whether it is done. */
export interface Progress {
  time: number;
  physics: Physics;
  /** Totals at each moment the tape has kept, oldest first. */
  history: Sums[];
  /** What has been done on the canvas: tool names, and "black hole" once one is placed. */
  acts: Set<string>;
}

export interface Lesson {
  name: string;
  /** The scene it starts from, by name. */
  scene: string;
  steps: { say: string; done: (now: Progress) => boolean }[];
}

const last = (now: Progress) => now.history.at(-1);

export const LESSONS: Lesson[] = [
  {
    name: "spiral arms from a flyby",
    scene: "holmberg flyby",
    steps: [
      {
        say: "In 1941 Erik Holmberg modelled two galaxies with 74 light bulbs, using the light falling on each bulb to stand in for gravity. Here are his two discs of stars, set to pass each other. Press play.",
        done: (now) => now.time > 0.02,
      },
      {
        say: "Watch the pass. Each disc pulls the near side of the other harder than the far side, and that difference draws stars out into arms.",
        done: (now) => now.time > 1,
      },
      {
        say: "Click the left end of the tape to go back to the start. Then open physics > gravity, double the strength, and play again: a harder pull, a tighter pass.",
        done: (now) => now.physics.strength >= 2 && now.time > 0.3,
      },
    ],
  },
  {
    name: "make stars",
    scene: "collapsing cloud",
    steps: [
      {
        say: "This cloud of gas is falling in under its own gravity. Press play: as it is squeezed it heats up, and the heat holds it up.",
        done: (now) => now.time > 0.05,
      },
      { say: "Hot gas cannot make stars. Open physics > cooling and switch cooling on.", done: (now) => now.physics.cooling },
      {
        say: "Now let cold, dense gas turn into stars: physics > stars, and press the switch until it reads forming:stars.",
        done: (now) => now.physics.forming === "stars",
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
      { say: "Pick gas, take the spray, and hold it over the black hole for a few seconds to build a thick cloud around it.", done: (now) => now.acts.has("Spray") },
      {
        say: "Press play. Gas that falls inside the ring is swallowed and the hole grows: play until it has put on a twentieth of its mass.",
        done: (now) => {
          const masses = now.history.map((sums) => sums.holes).filter((mass) => mass > 0);
          return masses.length > 1 && masses.at(-1)! > 1.05 * Math.min(...masses);
        },
      },
    ],
  },
];

/** How many of a lesson's steps are done, counting from the first: a later step does not count until those before it are. */
export function reached(lesson: Lesson, now: Progress, already = 0): number {
  let step = already;
  while (step < lesson.steps.length && lesson.steps[step].done(now)) step++;
  return step;
}
