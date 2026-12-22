// The scale panel: what the box stands for, from a list or typed in.

import { AU, compact, SCALES, type Scale } from "../units";

const WIDTHS: [string, number][] = [["AU", AU], ["pc", 1], ["kpc", 1e3], ["Mpc", 1e6]];

/**
 * Build the panel inside `panel`. `state` gives the scale in use, whether the
 * scene fixes it, and lines of facts to show under it; `set` is called with a
 * new scale. Returns a function that brings the panel up to date.
 */
export function scalePanel(panel: HTMLElement, state: () => { scale: Scale; locked: boolean; facts: string[] }, set: (scale: Scale) => void): () => void {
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

  const row = (label: string) => {
    const made = document.createElement("label");
    made.className = "scale-row";
    made.append(label);
    const input = document.createElement("input");
    input.type = "number";
    input.step = "any";
    input.min = "0";
    made.append(input);
    return [made, input] as const;
  };
  const [widthRow, width] = row("box width");
  const unit = document.createElement("select");
  unit.setAttribute("aria-label", "Unit of the box width");
  for (const [name] of WIDTHS) unit.add(new Option(name));
  widthRow.append(unit);
  const [massRow, mass] = row("one unit of mass");
  massRow.append("M☉");
  mass.title = "Solar masses to one unit of mass in the solver. Painted masses scale with it.";
  const custom = () => {
    const [w, m] = [Number(width.value) * WIDTHS[unit.selectedIndex][1], Number(mass.value)];
    if (w > 0 && m > 0) set({ name: "custom", width: w, mass: m });
    else show();
  };
  width.onchange = unit.onchange = mass.onchange = custom;

  const facts = document.createElement("p");
  facts.className = "scale-facts";
  panel.append(about, list, widthRow, massRow, facts);

  const show = () => {
    const { scale, locked, facts: lines } = state();
    about.textContent = locked
      ? "This scene comes with its scale. Start a new canvas (file > new) to choose your own."
      : "What the box stands for. Gravity and gas flow look the same at every size, so this changes how lengths, masses and times read, not what happens.";
    buttons.forEach((button, i) => {
      button.setAttribute("aria-pressed", String(SCALES[i].name === scale.name));
      button.disabled = locked;
    });
    const real = scale.width > 0;
    // The largest unit the width comes to at least one of.
    const fit = WIDTHS.reduce((best, [, size], i) => (scale.width >= size ? i : best), 0);
    if (document.activeElement !== width) width.value = real ? compact(scale.width / WIDTHS[fit][1]) : "";
    if (document.activeElement !== unit && real) unit.selectedIndex = fit;
    if (document.activeElement !== mass) mass.value = real ? compact(scale.mass) : "";
    width.disabled = unit.disabled = mass.disabled = locked;
    facts.textContent = lines.join("\n");
  };
  return show;
}
