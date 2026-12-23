// Sliders shared by the tool options and the physics panel.

import { compact } from "../units";

/** A unit to show a setting in: its label, and how many of it make one of what the setting is kept in. */
export interface Shown {
  label: string;
  per: number;
}

/** Told when a typed value is past what a slider allows and has been brought back. */
let held: (text: string) => void = () => {};
export const sliderHeld = (tell: (text: string) => void) => void (held = tell);

/**
 * A labelled slider on a log scale between its ends: its row, and a function
 * that brings it up to date. The number beside it can be typed over, and a
 * typed value may go past the slider's ends as far as `hard` allows (a
 * hundredfold either way unless given). `unit` says what to show the value in.
 */
export function logSlider(
  label: string,
  min: number,
  max: number,
  get: () => number,
  set: (value: number) => void,
  { hard = [min / 100, max * 100], unit }: { hard?: readonly [number, number]; unit?: () => Shown } = {},
) {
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
    const value = Number(typed.value) / (unit?.().per ?? 1);
    if (value > 0) {
      const kept = Math.min(hard[1], Math.max(hard[0], value));
      set(kept);
      const shown = unit?.() ?? { label: "", per: 1 };
      // The unit keeps to its number: a bare multiple is written before it.
      const limit = shown.label === "×" ? `×${compact(kept * shown.per)}` : `${compact(kept * shown.per)}\u00a0${shown.label}`.trim();
      if (kept !== value) held(`${label} can go no ${value > kept ? "higher" : "lower"} than ${limit}`);
    } else held(`${label} needs a number above zero`);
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
  const show = () => {
    const shown = unit?.() ?? { label: "", per: 1 };
    name.textContent = label;
    suffix.textContent = shown.label;
    if (document.activeElement !== typed) typed.value = compact(get() * shown.per);
    // As wide as what it holds, so the unit sits against it.
    typed.style.width = `calc(${Math.max(2, typed.value.length)}ch + 6px)`;
    const along = Math.min(1, Math.max(0, Math.log(get() / min) / span));
    input.value = String(along);
    meter.style.setProperty("--fill", `${100 * along}%`);
    // Past the slider's ends, the meter says so.
    meter.classList.toggle("past", get() < min * 0.999 || get() > max * 1.001);
  };
  return { row, show };
}
