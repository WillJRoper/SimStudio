/**
 * The layers panel: a card per layer, the top card drawn on top, with a button to add another.
 */

import { cssGradient, MAP_NAMES, type MapName } from "../colourmaps";
import type { Shown } from "./slider";
import { blankLayer, BLEND_SAYS, BLENDS, BRIGHTNESS_BAR, COMPONENTS, MOST_LAYERS, PROPERTIES, type Blend, type Component, type Layer, type Layers } from "../layers";

/** What the panel can ask the rest of the page to do. */
interface Does {
  /** Put a layer's range back to the scene's default for what it shows. */
  resetRange(layer: Layer): void;
  /** Fit a layer's range to what is in the box now. */
  fit(layer: Layer): Promise<void>;
  /** Called after every edit. */
  changed(): void;
  /** The unit a layer's range reads in. */
  unit(layer: Layer): Shown;
  /** Told why something typed was not taken. */
  refused(why: string): void;
  /** Called when the list has just been filled to the most it can hold. */
  full(): void;
  /** Put every layer back as the scene started it. */
  restore(): void;
}

/** Pixels of drag along a colour bar that move a logarithmic end tenfold. */
const DECADE = 120;

/**
 * A number in three figures, for a range end.
 *
 * @param value The number to write.
 *
 * @returns The number as text.
 */
const tidy = (value: number) => String(Number(value.toPrecision(3))).replace("e+", "e");

/**
 * Build the layers panel inside `panel`.
 *
 * @param panel The element to build the panel in.
 * @param layers The layers, bottom first (edited in place).
 * @param does What the panel can ask the rest of the page to do.
 * @param foot An element kept at the end of the panel.
 *
 * @returns A function that brings the cards up to date with `layers`.
 */
export function layersPanel(panel: HTMLElement, layers: Layers, does: Does, foot: HTMLElement): () => void {
  /** A number for each layer, to name its controls by. */
  const names = new WeakMap<Layer, number>();
  let named = 0;
  /** The layer whose tray of colour maps is open. */
  let choosing: Layer | null = null;
  /**
   * True while an end of a colour bar is being dragged: the cards stay as they are until it is let
   * go.
   */
  let dragging = false;

  /**
   * Make a button.
   *
   * @param text What the button shows, as markup.
   * @param title What it does, for its tooltip.
   * @param press What pressing it does.
   * @param className The button's class.
   *
   * @returns The button.
   */
  const button = (text: string, title: string, press: () => void, className = "text-button") => {
    const el = document.createElement("button");
    el.className = className;
    el.innerHTML = text;
    el.title = title;
    el.onclick = press;
    return el;
  };

  /**
   * Make a dropdown list.
   *
   * @param options The choices.
   * @param value The choice in use.
   * @param label What the list is for, for assistive technology.
   * @param pick Called with a new choice.
   *
   * @returns The list.
   */
  const select = (options: readonly string[], value: string, label: string, pick: (value: string) => void) => {
    const el = document.createElement("select");
    el.setAttribute("aria-label", label);
    for (const option of options) el.add(new Option(option));
    el.value = value;
    el.onchange = () => pick(el.value);
    return el;
  };

  /**
   * Build the card for one layer.
   *
   * @param layer The layer.
   * @param at Where the layer is in the list.
   *
   * @returns The card.
   */
  function card(layer: Layer, at: number): HTMLElement {
    const el = document.createElement("div");
    el.className = "layer";
    el.classList.toggle("off", !layer.visible);
    const name = `${layer.component} ${layer.property}`;

    // The switch that shows or hides the layer
    const shown = button(layer.visible ? "on" : "off", `Show or hide ${name}`, () => {
      layer.visible = !layer.visible;
      does.changed();
    }, "switch");
    shown.setAttribute("role", "switch");
    shown.setAttribute("aria-checked", String(layer.visible));
    shown.setAttribute("aria-label", `show ${name}`);

    // What the layer is of. Has the new component no such property? Then it shows density
    const component = select(COMPONENTS, layer.component, "what the layer is of", (value) => {
      layer.component = value as Component;
      if (!PROPERTIES[layer.component].includes(layer.property)) layer.property = "density";
      does.resetRange(layer);
      does.changed();
    });

    // Which property it shows (a new one needs a new range)
    const property = select(PROPERTIES[layer.component], layer.property, `${layer.component}: property shown`, (value) => {
      layer.property = value;
      does.resetRange(layer);
      does.changed();
    });

    /**
     * Make a handler that moves the layer through the drawing order.
     *
     * @param by How many places later in the list to put it.
     *
     * @returns The handler.
     */
    const shift = (by: number) => () => {
      layers.splice(at, 1);
      layers.splice(at + by, 0, layer);
      does.changed();
    };

    // The panel lists the top layer first, so up the panel is later in the drawing order.
    const up = button("↑", "Draw this layer over the one above", shift(1));
    up.disabled = at === layers.length - 1;
    const down = button("↓", "Draw this layer under the one below", shift(-1));
    down.disabled = at === 0;

    // And a button to take the layer away
    const remove = button("×", "Remove this layer", () => {
      layers.splice(at, 1);
      does.changed();
    });

    // Put the heading row together
    const head = document.createElement("div");
    head.className = "layer-head";
    remove.classList.add("layer-remove");
    head.append(shown, component, property, up, down, remove);

    // Its colour bar: click for the other colour maps, drag an end to stretch the range.
    const bar = document.createElement("button");
    bar.className = "layer-bar";
    bar.style.background = layer.blend === "brightness" ? BRIGHTNESS_BAR : cssGradient(layer.map);
    bar.title = "Click to choose a colour map. Drag the left or right end sideways to move that end of the range";
    bar.setAttribute("aria-label", `${name}: colour map, ${layer.map}`);
    bar.setAttribute("aria-expanded", String(choosing === layer));

    // The two ends of the range, in the unit the layer reads in
    const { label, per } = does.unit(layer);
    const ends = [0, 1].map((side) => {
      const input = document.createElement("input");
      // Plain text, so powers of ten such as 1e6 can be typed in any browser.
      input.type = "text";
      input.inputMode = "decimal";
      input.className = "number";
      input.value = tidy(layer.range[side] * per);
      input.title = `${side ? "Top" : "Bottom"} of the range${label ? `, in ${label}` : ""}`;
      input.setAttribute("aria-label", `${name}: ${side ? "top" : "bottom"} of range`);
      input.onchange = () => {
        // Turn what was typed back into solver units
        const value = Number(input.value) / per;

        // Nothing typed, or the same as the other end, is no range at all: the old value stays, and
        // says why.
        const other = layer.range[1 - side];
        if (input.value.trim() === "" || !Number.isFinite(value)) does.refused("a range end needs a number");
        else if (layer.log && value <= 0) does.refused("a log scale cannot start at or below zero: switch to linear first");
        else if (value === other) does.refused("the two ends of a range cannot be the same");
        // Typed past the other end, the two change places, so the range still runs low to high.
        else layer.range = [Math.min(value, other), Math.max(value, other)];
        does.changed();
      };
      return input;
    });

    // Dragging the bar: which end are we nearer? That's the one that moves
    bar.onpointerdown = (down) => {
      const side = down.offsetX < bar.clientWidth / 2 ? 0 : 1;
      const [from, span] = [layer.range[side], layer.range[1] - layer.range[0]];

      // Until the pointer has really moved, this might just be a click
      let moved = false;
      bar.setPointerCapture(down.pointerId);
      bar.onpointermove = (move) => {
        // Nothing to do if we've barely moved (it may yet be a click)
        const dx = move.clientX - down.clientX;
        if (!moved && Math.abs(dx) < 4) return;

        // Ok, it's a drag. A log end moves by decades, a linear one by its share of the bar
        moved = dragging = true;
        const value = layer.log ? from * 10 ** (dx / DECADE) : from + (span * dx) / bar.clientWidth;

        // The ends never cross.
        if (side ? value > layer.range[0] : value < layer.range[1]) layer.range[side] = value;
        ends[side].value = tidy(layer.range[side] * per);
      };
      bar.onpointerup = () => {
        // Let go. Was it only a click? Then it opens or shuts the tray of colour maps
        bar.onpointermove = bar.onpointerup = null;
        dragging = false;
        if (!moved) choosing = choosing === layer ? null : layer;
        does.changed();
      };
    };

    // The keyboard opens the tray too; a pointer press is handled above.
    bar.onkeydown = (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      choosing = choosing === layer ? null : layer;
      does.changed();
    };

    // The bar says which map it is, and that there are others.
    const pick = button(`${layer.map} ▾`, "Choose a colour map", () => {
      choosing = choosing === layer ? null : layer;
      does.changed();
    }, "text-button layer-map");
    pick.setAttribute("aria-expanded", String(choosing === layer));
    const strip = document.createElement("div");
    strip.className = "layer-strip";

    // A layer that only sets brightness has no colours to choose.
    pick.hidden = layer.blend === "brightness";
    strip.append(bar, pick);

    // The row under the bar: log or linear, fit the range, and put it back
    const scale = button(layer.log ? "log" : "linear", "Switch between a logarithmic and a linear scale", () => {
      // A logarithmic scale cannot start at or below zero.
      layer.log = !layer.log;
      if (layer.log && layer.range[1] <= 0) does.resetRange(layer);
      else if (layer.log && layer.range[0] <= 0) layer.range[0] = layer.range[1] / 1000;
      does.changed();
    }, "text-button layer-scale");
    const auto = button("auto", "Fit the range to what is in the box now", () => void does.fit(layer).then(does.changed));
    const reset = button("reset", "Put the range back to the scene's default", () => {
      does.resetRange(layer);
      does.changed();
    });

    // Lay out the range row: bottom end, the buttons, top end and the unit
    const unit = document.createElement("span");
    unit.className = "layer-unit";
    unit.textContent = label;
    const middle = document.createElement("span");
    middle.className = "layer-middle";
    middle.append(scale, auto, reset);
    const range = document.createElement("div");
    range.className = "layer-range";
    range.append(ends[0], middle, ends[1], unit);

    // The tray of colour maps, a swatch for each, open only while this layer is choosing
    const tray = document.createElement("div");
    tray.className = "layer-maps";
    tray.hidden = choosing !== layer;
    for (const map of MAP_NAMES) {
      const swatch = button("", map, () => {
        layer.map = map as MapName;
        choosing = null;
        does.changed();
      }, "map-swatch");
      const colours = document.createElement("i");
      colours.style.background = cssGradient(map);
      swatch.append(colours, map);
      swatch.setAttribute("aria-label", `colour map ${map}`);
      swatch.setAttribute("aria-pressed", String(map === layer.map));
      tray.append(swatch);
    }

    // The opacity slider
    const opacity = document.createElement("input");
    opacity.type = "range";
    opacity.min = "0";
    opacity.max = "1";
    opacity.step = "0.05";
    opacity.value = String(layer.opacity);
    opacity.setAttribute("aria-label", `${name}: opacity`);
    opacity.title = "How strongly this layer covers those under it";

    // The canvas follows the slider as it moves; the cards are redrawn when it is let go.
    const amount = document.createElement("span");

    /** Write the opacity as a percentage, and fill the slider's track to match. */
    const showOpacity = () => {
      amount.textContent = `${Math.round(100 * layer.opacity)}%`;
      opacity.style.setProperty("--fill", amount.textContent);
    };
    opacity.oninput = () => {
      layer.opacity = Number(opacity.value);
      showOpacity();
    };
    opacity.onchange = does.changed;
    showOpacity();
    const cover = document.createElement("label");
    cover.className = "layer-opacity";
    cover.append("opacity", opacity, amount);

    // How the layer combines with those beneath (a brightness layer has no maps, so its tray shuts)
    const blend = select(BLENDS, layer.blend, `${name}: how it combines with the layers beneath`, (value) => {
      layer.blend = value as Blend;
      if (value === "brightness") choosing = choosing === layer ? null : choosing;
      does.changed();
    });
    blend.title = BLEND_SAYS[layer.blend];
    const mix = document.createElement("label");
    mix.className = "layer-blend";
    const says = document.createElement("span");
    says.textContent = BLEND_SAYS[layer.blend];
    mix.append("blend", blend, says);

    // Done! Put the card together
    el.append(head, strip, tray, range, cover, mix);

    // Each control is named by its layer and its place in the card, to be found again after a
    // rebuild.
    if (!names.has(layer)) names.set(layer, ++named);
    el.querySelectorAll<HTMLElement>("button, select, input").forEach((control, i) => (control.dataset.key = `${names.get(layer)}:${i}`));
    return el;
  }

  // The button that adds a layer
  const add = button("+ add layer", "Add another layer: a second property of the gas, say, over the first", () => {
    // A property of the gas not yet shown, in a colour map not yet used, under the stars and dark
    // matter.
    // Beside a lone gas layer it goes beneath, and that layer turns to setting its brightness: the
    // pair
    // reads at once as colour from one property and brightness from the other. Otherwise it lies half
    // see-through over the gas already there.

    // Start from a blank gas layer and pick its property and map
    const fresh = blankLayer("gas");
    fresh.property = PROPERTIES.gas.find((each) => !layers.some((layer) => layer.component === "gas" && layer.property === each)) ?? "density";
    fresh.map = MAP_NAMES.find((each) => !layers.some((layer) => layer.map === each)) ?? fresh.map;

    // Is there a lone gas layer on show, laid plainly over?
    const gas = layers.filter((layer) => layer.component === "gas" && layer.visible);
    const lone = gas.length === 1 && gas[0].blend === "over" ? gas[0] : null;
    Object.assign(fresh, { visible: true, opacity: lone || !layers.some((layer) => layer.visible) ? 1 : 0.5 });
    does.resetRange(fresh);

    // Ok, where does it go? Beneath a lone gas layer, or else on top of the gas
    if (lone) {
      lone.blend = "brightness";
      lone.opacity = 1;
      layers.splice(layers.indexOf(lone), 0, fresh);
    } else layers.splice(layers.map((layer) => layer.component).lastIndexOf("gas") + 1, 0, fresh);
    does.changed();

    // Is the list full now?
    if (layers.length >= MOST_LAYERS) does.full();
  }, "text-button layer-add");

  // The foot of the panel: add, reset, and whatever was handed in
  const last = document.createElement("div");
  last.className = "layers-foot";
  const restore = button("reset layers", "Put the layers back to the defaults: one each for what is in the box, in the usual colours and ranges", () => {
    choosing = null;
    does.restore();
  });
  last.append(add, restore, foot);
  last.querySelectorAll<HTMLElement>("button").forEach((control, i) => (control.dataset.key = `foot:${i}`));

  return () => {
    // Nothing to do while a colour bar is being dragged
    if (dragging) return;

    // The cards are built afresh, so whatever had the keyboard is found again: the same control of
    // the same layer.
    const focused = panel.contains(document.activeElement) ? ((document.activeElement as HTMLElement).dataset.key ?? "") : null;
    add.disabled = layers.length >= MOST_LAYERS;

    // The cross in the corner is the page's, and stays.
    panel.replaceChildren(...panel.querySelectorAll(":scope > .panel-close"), ...layers.map(card).reverse(), last);

    // Nothing to do if the keyboard wasn't in the panel
    if (focused === null) return;

    /**
     * An element if it is on show.
     *
     * @param el The element, if there is one.
     *
     * @returns The element, or null when it is missing or hidden.
     */
    const shown = (el: HTMLElement | null) => (el && el.getClientRects().length ? el : null);

    // If that control has gone (its tray shut, its layer removed), the layer's map button or the
    // add button takes over.
    const again = shown(panel.querySelector<HTMLElement>(`[data-key="${focused}"]`)) ?? shown(panel.querySelector<HTMLElement>(`[data-key^="${focused.split(":")[0]}:"].layer-map`));
    (again ?? (add.disabled ? restore : add)).focus({ preventScroll: true });
  };
}
