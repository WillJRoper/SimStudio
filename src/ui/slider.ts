// Sliders shared by the tool options and the physics panel.

/** A number as the sliders show it: two figures, or a whole number from ten up. */
export const short = (value: number) => (value < 10 ? String(Number(value.toPrecision(2))) : String(Math.round(value)));

/** A labelled slider on a log scale between its ends: its row, and a function that brings it up to date. */
export function logSlider(label: string, min: number, max: number, get: () => number, set: (value: number) => void) {
  const row = document.createElement("div");
  row.className = "option";
  const head = document.createElement("label");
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
  typed.type = "number";
  typed.min = String(min);
  typed.max = String(max);
  typed.step = "any";
  typed.onchange = () => {
    const value = Number(typed.value);
    if (value > 0) set(Math.min(max, Math.max(min, value)));
    show();
  };
  head.append(label, typed);
  // The range is drawn as a row of blocks; the real control lies unseen over it.
  const meter = document.createElement("div");
  meter.className = "meter";
  meter.append(input);
  row.append(head, meter);
  const show = () => {
    if (document.activeElement !== typed) typed.value = short(get());
    input.value = String(Math.log(get() / min) / span);
    meter.style.setProperty("--fill", `${100 * Number(input.value)}%`);
  };
  return { row, show };
}
