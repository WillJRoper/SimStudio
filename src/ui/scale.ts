/**
 * The scale panel: what the box stands for, from a list or typed in.
 */

import { AU, SCALES, type Scale } from "../units";

/** The units a box width can be typed in, smallest first, each with its size in parsecs. */
const WIDTHS: [string, number][] = [["AU", AU], ["pc", 1], ["kpc", 1e3], ["Mpc", 1e6]];

/**
 * A value as it can be typed back: six figures, in powers of ten once very large or small.
 *
 * @param value The value to write.
 *
 * @returns The value as text.
 */
const exact = (value: number) => {
  const round = Number(value.toPrecision(6));
  return round >= 1e6 || round < 1e-3 ? round.toExponential().replace("e+", "e") : String(round);
};
/**
 * Whether two numbers agree to a part in a million.
 *
 * @param a The number in question.
 * @param b The number to hold it against.
 *
 * @returns True when they are as good as the same.
 */
const same = (a: number, b: number) => Math.abs(a - b) <= 1e-6 * Math.abs(b);

/**
 * Build the scale panel inside `panel`.
 *
 * @param panel The element to build the panel in.
 * @param state Gives the scale in use, whether the scene fixes it, and lines of facts to show under
 *   it.
 * @param set Called with a new scale.
 *
 * @returns A function that brings the panel up to date.
 */
export function scalePanel(panel: HTMLElement, state: () => { scale: Scale; locked: boolean; facts: string[] }, set: (scale: Scale) => void): () => void {
  // A line saying what the panel is for, then a button for each scale on the list
  const about = document.createElement("p");
  const list = document.createElement("div");
  list.className = "scale-list";
  const buttons = SCALES.map((each) => {
    const button = document.createElement("button");
    button.className = "text-button";
    button.textContent = each.name;
    button.onclick = () => set(each);
    list.append(button);
    return button;
  });

  /**
   * Make a labelled row with a box to type a number in.
   *
   * @param label What the row is for.
   *
   * @returns The row and its input.
   */
  const row = (label: string) => {
    const made = document.createElement("label");
    made.className = "scale-row";
    made.append(label);
    const input = document.createElement("input");

    // Plain text, so powers of ten such as 1e6 can be typed in any browser.
    input.type = "text";
    input.inputMode = "decimal";
    input.className = "number";
    made.append(input);
    return [made, input] as const;
  };

  // The box width, with a choice of unit
  const [widthRow, width] = row("box width");
  const unit = document.createElement("select");
  unit.setAttribute("aria-label", "Unit of the box width");
  for (const [name] of WIDTHS) unit.add(new Option(name));
  widthRow.append(unit);

  // And the mass, always in solar masses
  const [massRow, mass] = row("one unit of mass");
  massRow.append("M☉");
  mass.title = "Solar masses to one unit of mass in the solver. Painted masses scale with it.";

  /** Take what has been typed as a scale of the user's own. */
  const custom = () => {
    // Work out the width in parsecs and the mass
    const [w, m] = [Number(width.value) * WIDTHS[unit.selectedIndex][1], Number(mass.value)];

    // Do both make sense? If not, put back what was there
    if (w > 0 && m > 0) set({ name: "custom", width: w, mass: m });
    else show();
  };
  width.onchange = unit.onchange = mass.onchange = custom;

  // Under it all, the facts about the scale
  const facts = document.createElement("p");
  facts.className = "scale-facts";
  panel.append(about, list, widthRow, massRow, facts);

  /** Bring the panel up to date with the scale in use. */
  const show = () => {
    const { scale, locked, facts: lines } = state();
    about.textContent = locked
      ? "This scene comes with its scale. Start a new canvas (file > new) to choose your own."
      : "What the box stands for. Gravity and gas flow look the same at every size, so this changes how lengths, masses and times read, not what happens.";

    // Mark the scale in use on the list (nothing can be picked while the scene fixes it)
    buttons.forEach((button, i) => {
      button.setAttribute("aria-pressed", String(SCALES[i].name === scale.name));
      button.disabled = locked;
    });

    // Does the scale have real units?
    const real = scale.width > 0;

    // The largest unit the width comes to at least one of.
    const fit = WIDTHS.reduce((best, [, size], i) => (scale.width >= size ? i : best), 0);

    // What was typed stays as typed while it still says the scale in use: rewriting it would round
    // it, or change its unit.
    if (!real || !same(Number(width.value) * WIDTHS[unit.selectedIndex][1], scale.width)) {
      width.value = real ? exact(scale.width / WIDTHS[fit][1]) : "";
      if (real) unit.selectedIndex = fit;
    }
    if (!real || !same(Number(mass.value), scale.mass)) mass.value = real ? exact(scale.mass) : "";

    // Nothing can be typed while the scene fixes the scale
    width.disabled = unit.disabled = mass.disabled = locked;
    facts.textContent = lines.join("\n");
  };
  return show;
}
