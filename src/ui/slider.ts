/**
 * Sliders shared by the tool options and the physics panel.
 */

import { compact } from "../units";

/**
 * A unit to show a setting in: its label, and how many of it make one of what the setting is kept
 * in.
 */
export interface Shown {
  /** The unit's label. */
  label: string;
  /** How many of the unit make one of what the setting is kept in. */
  per: number;
}

/** Told when a typed value is past what a slider allows and has been brought back. */
let held: (text: string) => void = () => {};
/**
 * Say who is to be told when a typed value has been brought back within what a slider allows.
 *
 * @param tell Called with a line saying what happened.
 */
export const sliderHeld = (tell: (text: string) => void) => void (held = tell);

/**
 * A labelled slider on a log scale between its ends.
 *
 * The number beside it can be typed over, and a typed value may go past the
 * slider's ends as far as `hard` allows (a hundredfold either way unless given).
 *
 * @param label The slider's name.
 * @param min The value at the bottom of the slider.
 * @param max The value at the top of the slider.
 * @param get Reads the value in use.
 * @param set Called with a new value.
 * @param options `hard` gives the least and most a typed value may be; `unit` says what to show the
 *   value in.
 *
 * @returns The slider's row, and a function that brings it up to date.
 */
export function logSlider(
  label: string,
  min: number,
  max: number,
  get: () => number,
  set: (value: number) => void,
  { hard = [min / 100, max * 100], unit }: { hard?: readonly [number, number]; unit?: () => Shown } = {},
) {
  // The row, the label that heads it, and the slider itself (which runs from 0 to 1)
  const row = document.createElement("div");
  row.className = "option";
  const head = document.createElement("label");
  const name = document.createElement("span");
  const input = document.createElement("input");
  input.type = "range";
  input.min = "0";
  input.max = "1";
  input.step = "0.005";
  input.setAttribute("aria-label", label);

  // The slider's position is how far up the range we are, in logs
  const span = Math.log(max / min);
  input.oninput = () => set(min * Math.exp(Number(input.value) * span));

  // The same value as a number, for typing an exact one.
  const typed = document.createElement("input");

  // Plain text, so powers of ten such as 1e6 can be typed in any browser.
  typed.type = "text";
  typed.inputMode = "decimal";
  typed.className = "number";
  typed.title = "Type a value: it can go past the ends of the slider";
  typed.onchange = () => {
    // Turn what was typed back into what the setting is kept in
    const value = Number(typed.value) / (unit?.().per ?? 1);

    // Is it a number above zero?
    if (value > 0) {
      // Hold it within the hard limits, and set that
      const kept = Math.min(hard[1], Math.max(hard[0], value));
      set(kept);
      const shown = unit?.() ?? { label: "", per: 1 };
      // The unit keeps to its number: a bare multiple is written before it.
      const limit = shown.label === "×" ? `×${compact(kept * shown.per)}` : `${compact(kept * shown.per)}\u00a0${shown.label}`.trim();

      // Did we have to bring it back? Then say so
      if (kept !== value) held(`${label} can go no ${value > kept ? "higher" : "lower"} than ${limit}`);
    } else held(`${label} needs a number above zero`);

    // Done! Let go of the box and show what we ended up with
    typed.blur();
    show();
  };

  // The unit follows the value, so the name keeps to one line.
  const value = document.createElement("span");
  value.className = "value";
  const suffix = document.createElement("span");
  suffix.className = "unit";
  value.append(typed, suffix);
  head.append(name, value);

  // The range is drawn as a row of blocks; the real control lies unseen over it.
  const meter = document.createElement("div");
  meter.className = "meter";
  meter.append(input);
  row.append(head, meter);

  /** Bring the slider up to date with the value in use. */
  const show = () => {
    const shown = unit?.() ?? { label: "", per: 1 };
    name.textContent = label;
    suffix.textContent = shown.label;

    // Leave the number alone while it's being typed in
    if (document.activeElement !== typed) typed.value = compact(get() * shown.per);

    // As wide as what it holds, so the unit sits against it.
    typed.style.width = `calc(${Math.max(2, typed.value.length)}ch + 6px)`;

    // How far along the slider are we? (held at the ends when the value is past them)
    const along = Math.min(1, Math.max(0, Math.log(get() / min) / span));
    input.value = String(along);
    meter.style.setProperty("--fill", `${100 * along}%`);

    // Past the slider's ends, the meter says so.
    meter.classList.toggle("past", get() < min * 0.999 || get() > max * 1.001);
  };
  return { row, show };
}
