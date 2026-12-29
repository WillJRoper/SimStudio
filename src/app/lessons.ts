// Running a guided lesson: its panel and its progress.

import { tuned } from "../sim/physics";
import { SCENES } from "../sim/scenes";
import { LESSONS, reached, type Lesson } from "../lessons";
import { $ } from "../ui/dom";
import { menu } from "../ui/menu";
import { app } from "./state";
import { ask } from "./notices";
import { pickScene } from "./scenes";
import { closer, showPhysicsState } from "./panels";
import { applyPlayback } from "./playback";

// --- Lessons -----------------------------------------------------------------

let lesson: Lesson | null = null;
/** Steps of the lesson done so far. */
let lessonStep = 0;
/** What has been done on the canvas since the lesson began. */
export const acts = new Set<string>();
/** The lesson and step the panel was last drawn for. */
let lessonShown = "";

export function startLesson(chosen: Lesson | null) {
  lesson = chosen;
  lessonStep = 0;
  lessonShown = "";
  acts.clear();
  if (chosen) {
    app.playing = false;
    applyPlayback();
    pickScene(SCENES.findIndex((each) => each.name === chosen.scene));
    if (chosen.physics) {
      app.physics = tuned(app.physics, chosen.physics);
      app.sim?.setPhysics(app.physics);
      showPhysicsState();
    }
  }
  showLesson();
}

/** Bring the lesson panel up to date, moving on when the step in hand is done. */
export function showLesson() {
  const panel = $("lesson");
  panel.hidden = !lesson;
  if (!lesson || !app.sim) return;
  lessonStep = reached(lesson, { time: app.sim.time, physics: app.physics, history: app.moments.map((m) => ({ ...m.sums, time: m.time })), acts }, lessonStep);
  if (lessonShown === `${lesson.name} ${lessonStep}`) return;
  lessonShown = `${lesson.name} ${lessonStep}`;
  const finished = lessonStep === lesson.steps.length;
  panel.innerHTML = `<b></b><ol>${lesson.steps.map((_, i) => `<li class="${i < lessonStep ? "done" : i === lessonStep ? "now" : ""}"></li>`).join("")}</ol><p></p><button class="text-button">leave lesson</button>`;
  panel.querySelector("b")!.textContent = lesson.name;
  panel.querySelectorAll("li").forEach((item, i) => (item.textContent = `${i < lessonStep ? "[x]" : "[ ]"} ${i === lessonStep ? lesson!.steps[i].say : `step ${i + 1}`}`));
  panel.querySelector("p")!.textContent = finished ? "Done. The canvas is yours: change anything and see what happens." : "";
  panel.querySelector("button")!.onclick = () => startLesson(null);
  panel.prepend(closer(() => startLesson(null)));
}

// ponytail: lessons are held back from the deployed site until they have had more thought; the menu stays in development.
if (import.meta.env.DEV) menu($("lessons"), () => LESSONS.map((each) => ({ label: each.name, checked: each === lesson, run: () => startLesson(each) })));
else $("lessons").onclick = () => void ask("Lessons are coming soon.\n\nGuided walks through spiral arms, star formation and black holes are on their way.", "close", "");
