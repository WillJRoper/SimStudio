// The layers panel: one row per component, built once and kept in step with the layers.

import { MAP_NAMES, type MapName } from "../colourmaps";
import { glyph } from "./glyphs";
import type { Shown } from "./slider";
import { COMPONENTS, PROPERTIES, type Component, type Layers } from "../layers";

/**
 * Build the panel inside `panel`. `resetRange` puts a layer's range back to
 * its default and `changed` is called after every edit. Returns a function
 * that brings the rows up to date with `layers`.
 */
export function layersPanel(panel: HTMLElement, layers: Layers, resetRange: (component: Component) => void, changed: () => void, unit: (component: Component) => Shown): () => void {
  const rows: (() => void)[] = [];
  for (const title of ["layer", "shows", "colour map", "scale", "from", "to", ""]) {
    const head = document.createElement("span");
    head.className = "head";
    head.textContent = title;
    panel.append(head);
  }
  const select = (options: readonly string[], label: string) => {
    const el = document.createElement("select");
    el.setAttribute("aria-label", label);
    for (const option of options) el.add(new Option(option));
    return el;
  };
  for (const component of COMPONENTS) {
    const layer = layers[component];
    const visible = document.createElement("button");
    visible.className = "text-button layer-name";
    visible.title = `Show or hide ${component}`;
    visible.onclick = () => {
      layer.visible = !layer.visible;
      changed();
    };
    const property = select(PROPERTIES[component], `${component}: property shown`);
    property.onchange = () => {
      layer.property = property.value;
      resetRange(component);
      changed();
    };
    const map = select(MAP_NAMES, `${component}: colour map`);
    map.onchange = () => {
      layer.map = map.value as MapName;
      changed();
    };
    const scale = document.createElement("button");
    scale.className = "text-button";
    scale.title = "Switch between a logarithmic and a linear scale";
    scale.onclick = () => {
      // A logarithmic scale cannot start at or below zero.
      layer.log = !layer.log;
      if (layer.log && layer.range[1] <= 0) resetRange(component);
      else if (layer.log && layer.range[0] <= 0) layer.range[0] = layer.range[1] / 1000;
      changed();
    };
    const bounds = [0, 1].map((side) => {
      const input = document.createElement("input");
      // Plain text, so powers of ten such as 1e6 can be typed in any browser.
      input.type = "text";
      input.inputMode = "decimal";
      input.className = "number";
      input.setAttribute("aria-label", `${component}: ${side ? "top" : "bottom"} of range`);
      input.onchange = () => {
        const value = Number(input.value) / unit(component).per;
        // Nothing typed, or the same as the other end, is no range at all: the old value stays.
        const sound = input.value.trim() !== "" && Number.isFinite(value) && value !== layer.range[1 - side];
        if (sound && (!layer.log || value > 0)) layer.range[side] = value;
        changed();
      };
      return input;
    });
    const reset = document.createElement("button");
    reset.className = "text-button";
    reset.textContent = "reset";
    reset.title = "Put the range back to the scene's default";
    reset.onclick = () => {
      resetRange(component);
      changed();
    };
    const cells = [visible, property, map, scale, ...bounds, reset];
    panel.append(...cells);
    rows.push(() => {
      visible.innerHTML = `${glyph(component)} ${component}`;
      visible.setAttribute("aria-pressed", String(layer.visible));
      property.value = layer.property;
      map.value = layer.map;
      scale.textContent = layer.log ? "log" : "linear";
      const { label, per } = unit(component);
      bounds.forEach((input, side) => {
        input.value = String(Number((layer.range[side] * per).toPrecision(4)));
        input.title = `${side ? "Top" : "Bottom"} of the range${label ? `, in ${label}` : ""}`;
      });
      cells.slice(1).forEach((cell) => cell.classList.toggle("off", !layer.visible));
    });
  }
  return () => rows.forEach((row) => row());
}
