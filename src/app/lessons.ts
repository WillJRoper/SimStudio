/**
 * Running a guided lesson: its panel and its progress.
 *
 * A lesson is a scene plus a list of steps, each done when something has happened on the canvas.
 * Here we start and leave lessons, keep track of how far the visitor has got, and draw the panel
 * that says what to do next.
 */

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

/** The lesson being followed, or null when there is none. */
let lesson: Lesson | null = null;
/** Steps of the lesson done so far. */
let lessonStep = 0;
/** What has been done on the canvas since the lesson began. */
export const acts = new Set<string>();
/** The lesson and step the panel was last drawn for. */
let lessonShown = "";

/**
 * Start a lesson, or leave the one in hand.
 *
 * Starting one pauses, loads the lesson's scene and applies any physics settings it asks for.
 * Either way the progress so far is forgotten and the panel is redrawn.
 *
 * @param chosen The lesson to start, or null to leave the lesson.
 */
export function startLesson(chosen: Lesson | null) {
  // Start from scratch: no steps done, nothing drawn, nothing done on the canvas
  lesson = chosen;
  lessonStep = 0;
  lessonShown = "";
  acts.clear();

  // Do we have a lesson to set up?
  if (chosen) {
    // Pause, so nothing runs away before the first step has been read
    app.playing = false;
    applyPlayback();

    // Load the scene the lesson is set in
    pickScene(SCENES.findIndex((each) => each.name === chosen.scene));

    // Does the lesson want its own physics? Then lay it over the scene's.
    if (chosen.physics) {
      app.physics = tuned(app.physics, chosen.physics);
      app.sim?.setPhysics(app.physics);
      showPhysicsState();
    }
  }

  // Show the panel (or put it away if we just left)
  showLesson();
}

/**
 * Bring the lesson panel up to date, moving on when the step in hand is done.
 *
 * This is called often (every reading of the clock), so we only redraw when the step has changed.
 */
export function showLesson() {
  // The panel is only there while we have a lesson
  const panel = $("lesson");
  panel.hidden = !lesson;

  // Nothing to do if there is no lesson, or no simulation to judge it by
  if (!lesson || !app.sim) return;

  // How far have we got? Each step is judged on the clock, the physics, the tape and what has been
  // done.
  lessonStep = reached(lesson, { time: app.sim.time, physics: app.physics, history: app.moments.map((m) => ({ ...m.sums, time: m.time })), acts }, lessonStep);

  // Nothing to do if the panel already shows this lesson at this step
  if (lessonShown === `${lesson.name} ${lessonStep}`) return;
  lessonShown = `${lesson.name} ${lessonStep}`;

  // Build the panel: a title, an item per step, a closing remark and a way out
  const finished = lessonStep === lesson.steps.length;
  panel.innerHTML = `<b></b><ol>${lesson.steps.map((_, i) => `<li class="${i < lessonStep ? "done" : i === lessonStep ? "now" : ""}"></li>`).join("")}</ol><p></p><button class="text-button">leave lesson</button>`;
  panel.querySelector("b")!.textContent = lesson.name;

  // Only the step in hand is spelled out; the others are ticked off or still to come
  panel.querySelectorAll("li").forEach((item, i) => (item.textContent = `${i < lessonStep ? "[x]" : "[ ]"} ${i === lessonStep ? lesson!.steps[i].say : `step ${i + 1}`}`));
  panel.querySelector("p")!.textContent = finished ? "Done. The canvas is yours: change anything and see what happens." : "";

  // Leaving the lesson works from the button and from the panel's closer alike
  panel.querySelector("button")!.onclick = () => startLesson(null);
  panel.prepend(closer(() => startLesson(null)));
}

// NOTE: lessons are held back from the deployed site until they have had more thought; the menu
// stays in development.
if (import.meta.env.DEV) menu($("lessons"), () => LESSONS.map((each) => ({ label: each.name, checked: each === lesson, run: () => startLesson(each) })));
else $("lessons").onclick = () => void ask("Lessons are coming soon.\n\nGuided walks through spiral arms, star formation and black holes are on their way.", "close", "");
