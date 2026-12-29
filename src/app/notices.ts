/**
 * Telling the visitor things: notices over the canvas, notes in the status bar, questions and
 * messages.
 */

import { $ } from "../ui/dom";
import { menu } from "../ui/menu";
import { sliderHeld } from "../ui/slider";
import { app } from "./state";

/** What each status readout last said. They are rewritten only when they change, so a tooltip resting on one is left alone. */
const said = new Map<string, string>();

/**
 * Write a status readout, if what it says has changed.
 *
 * @param id The id of the readout's element.
 * @param html What it should say, as HTML.
 */
export function say(id: string, html: string) {
  // Nothing to do if it says this already
  if (said.get(id) === html) return;
  said.set(id, html);
  $(id).innerHTML = html;
}

/** The timer that clears the note in the status bar. */
let noteTimer = 0;
/** Notices so far, newest first, each with the simulation time it came at. */
const noticeLog: { text: string; warning: boolean; time: string }[] = [];
/** How many notices have come since the list was last opened. */
let unread = 0;
/** Whether any of those was a warning. */
let unreadWarning = false;

/** Bring the notices button in step with how many are unread. */
function showNoticeCount() {
  $("notice-log").textContent = unread ? `notices (${unread})` : "notices";
  $("notice-log").classList.toggle("unread", unread > 0);
  $("notice-log").classList.toggle("warned", unreadWarning);
}

// The notices button opens the list of them, with a way to clear it
menu($("notice-log"), () =>
  noticeLog.length
    ? [
        ...noticeLog.map((each) => ({ label: `${each.warning ? "WARNING! " : ""}${each.text}\nat t = ${each.time}`, tone: each.warning ? "warning" : "", run: () => {} })),
        { label: "clear", rule: true, run: () => void (noticeLog.length = 0) },
      ]
    : [{ label: "nothing to report yet", run: () => {} }],
);

// Opening the list counts as having read it
const openNoticeLog = $("notice-log").onclick!;
$("notice-log").onclick = (e) => {
  unread = 0;
  unreadWarning = false;
  showNoticeCount();
  openNoticeLog.call($("notice-log"), e);
};

/** Notices on show, by what they are about, so one thing is said once. */
const noticed = new Map<string, HTMLElement>();

/**
 * Flash a notice in the corner of the canvas: something the simulation did that is worth knowing.
 *
 * What the visitor's own hand just did is told by `note`, down beside the controls.
 *
 * @param about What the notice is about; a new one replaces any on show about the same thing.
 * @param text What to say.
 * @param warning Whether to raise it as a warning.
 */
export function notice(about: string, text: string, warning = false) {
  // Are we saying something about this already? Take that one down.
  noticed.get(about)?.remove();

  // Make the notice
  const el = document.createElement("p");
  el.textContent = text;

  // Is it a warning? Then flag it as one.
  if (warning) {
    el.className = "warning";
    const flag = document.createElement("b");
    flag.textContent = "WARNING! ";
    el.prepend(flag);
  }

  // Kept for the notices menu, which counts those not yet looked at (we hold on to the last 30)
  noticeLog.unshift({ text, warning, time: app.units.tell("time", app.sim?.time ?? 0, 3) });
  noticeLog.length = Math.min(noticeLog.length, 30);
  unread = Math.min(unread + 1, noticeLog.length);
  unreadWarning ||= warning;
  showNoticeCount();

  // Pressing one puts it away
  el.onclick = () => el.remove();

  // Otherwise it goes when it has faded out
  el.onanimationend = (e) => {
    // The alarm's flashing ends long before the warning is done
    if (e.animationName !== "notice") return;
    el.remove();
    if (noticed.get(about) === el) noticed.delete(about);
  };

  // Ok, put it up
  noticed.set(about, el);
  $("notices").append(el);
}

// A typed value past what a slider allows is brought back, and we say so in a notice
sliderHeld((text) => notice("held", text));

/**
 * A passing remark in the status bar.
 *
 * It clears itself after four seconds.
 *
 * @param text What to say.
 */
export function note(text: string) {
  $("status-note").textContent = text;

  // Start the four seconds again
  clearTimeout(noteTimer);
  noteTimer = setTimeout(() => ($("status-note").textContent = ""), 4000);
}

/**
 * Put a yes-or-no question to the user in a dialog over the canvas.
 *
 * @param text The question.
 * @param yes What the button that agrees says.
 * @param no What the button that declines says; with nothing to say it is hidden.
 *
 * @returns A promise of the answer: true for yes, false for no or for a dialog closed any other way.
 */
export function ask(text: string, yes: string, no: string): Promise<boolean> {
  // Write the question and its answers into the dialog
  const dialog = $<HTMLDialogElement>("ask");
  $("ask-text").textContent = text;
  $("ask-yes").textContent = yes;
  $("ask-no").textContent = no;
  $("ask-no").hidden = !no;

  // The answer is no unless yes is pressed
  dialog.returnValue = "no";

  // Is an earlier question still open? Close it, then show this one.
  if (dialog.open) dialog.close();
  dialog.showModal();

  // The answer comes when the dialog closes
  return new Promise((resolve) => dialog.addEventListener("close", () => resolve(dialog.returnValue === "yes"), { once: true }));
}

// --- Start -----------------------------------------------------------------

/**
 * Show a message over the canvas, for things that stop the app (no WebGPU, a lost device).
 *
 * @param text What to say.
 */
export function message(text: string) {
  const box = $("message");
  box.hidden = false;
  box.textContent = text;
}
