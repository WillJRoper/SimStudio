// Telling the visitor things: notices over the canvas, notes in the status bar, questions and messages.

import { $ } from "../ui/dom";
import { menu } from "../ui/menu";
import { sliderHeld } from "../ui/slider";
import { app } from "./state";

/** What each status readout last said. They are rewritten only when they change, so a tooltip resting on one is left alone. */
const said = new Map<string, string>();
export function say(id: string, html: string) {
  if (said.get(id) === html) return;
  said.set(id, html);
  $(id).innerHTML = html;
}

let noteTimer = 0;
/** A passing remark in the status bar. */
/** Notices so far, newest first, each with the simulation time it came at. */
const noticeLog: { text: string; warning: boolean; time: string }[] = [];
let unread = 0;
let unreadWarning = false;

function showNoticeCount() {
  $("notice-log").textContent = unread ? `notices (${unread})` : "notices";
  $("notice-log").classList.toggle("unread", unread > 0);
  $("notice-log").classList.toggle("warned", unreadWarning);
}
menu($("notice-log"), () =>
  noticeLog.length
    ? [
        ...noticeLog.map((each) => ({ label: `${each.warning ? "WARNING! " : ""}${each.text}\nat t = ${each.time}`, tone: each.warning ? "warning" : "", run: () => {} })),
        { label: "clear", rule: true, run: () => void (noticeLog.length = 0) },
      ]
    : [{ label: "nothing to report yet", run: () => {} }],
);
// Opening the list counts as having read it.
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
 * What the visitor's own hand just did is told by `note`, down beside the controls.
 */
export function notice(about: string, text: string, warning = false) {
  noticed.get(about)?.remove();
  const el = document.createElement("p");
  el.textContent = text;
  if (warning) {
    el.className = "warning";
    const flag = document.createElement("b");
    flag.textContent = "WARNING! ";
    el.prepend(flag);
  }
  // Kept for the notices menu, which counts those not yet looked at.
  noticeLog.unshift({ text, warning, time: app.units.tell("time", app.sim?.time ?? 0, 3) });
  noticeLog.length = Math.min(noticeLog.length, 30);
  unread = Math.min(unread + 1, noticeLog.length);
  unreadWarning ||= warning;
  showNoticeCount();
  // Pressing one puts it away.
  el.onclick = () => el.remove();
  el.onanimationend = (e) => {
    // The alarm's flashing ends long before the warning is done.
    if (e.animationName !== "notice") return;
    el.remove();
    if (noticed.get(about) === el) noticed.delete(about);
  };
  noticed.set(about, el);
  $("notices").append(el);
}

sliderHeld((text) => notice("held", text));

export function note(text: string) {
  $("status-note").textContent = text;
  clearTimeout(noteTimer);
  noteTimer = setTimeout(() => ($("status-note").textContent = ""), 4000);
}

/** Put a yes-or-no question to the user in a dialog over the canvas. */
export function ask(text: string, yes: string, no: string): Promise<boolean> {
  const dialog = $<HTMLDialogElement>("ask");
  $("ask-text").textContent = text;
  $("ask-yes").textContent = yes;
  $("ask-no").textContent = no;
  $("ask-no").hidden = !no;
  dialog.returnValue = "no";
  if (dialog.open) dialog.close();
  dialog.showModal();
  return new Promise((resolve) => dialog.addEventListener("close", () => resolve(dialog.returnValue === "yes"), { once: true }));
}

// --- Start -----------------------------------------------------------------

export function message(text: string) {
  const box = $("message");
  box.hidden = false;
  box.textContent = text;
}
