/**
 * The readouts panel: what the simulation is doing, as plain numbers at a glance and as a few plots.
 */

import { PHASE, pull, rates, type Held, type Sums } from "../readouts";
import type { Kind } from "../units";

/** Boxes along each side of the phase diagram. */
const BINS = 48;
/** Width of every plot, in CSS pixels. */
const W = 300;

/** What the panel is drawn from. */
export interface Shown {
  /** Totals at each moment kept, oldest first. */
  history: (Sums & { time: number })[];
  /** The latest spread of gas over density and temperature, `BINS` boxes each way. */
  spread: Float32Array;
  /** The highest temperature of the gas. */
  hottest: number;
  /** The highest density of the gas. */
  densest: number;
  /** What lies under the cursor or in the selection, if either is there. */
  spot: { name: string; held: Held; selected: boolean } | null;
  /** Gravity's strength, 0 when it is off. */
  gravity: number;
  /** The density above which stars form, when they do. */
  dense: number | null;
  /** The temperature, per unit of density, below which gas there is cold enough to form them. */
  coldPer: number;
  /** Writes a solver value of a kind as text with its unit. */
  tell: (kind: Kind, value: number) => string;
}

/**
 * Make an element with a class and some text.
 *
 * @param tag The kind of element.
 * @param className Its class.
 * @param text Its text.
 *
 * @returns The element.
 */
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text = "") => {
  const made = document.createElement(tag);
  made.className = className;
  made.textContent = text;
  return made;
};

/**
 * A small trend line of a series, as wide as it is given.
 *
 * @param values The series, oldest first.
 *
 * @returns The line as SVG markup, or "" with fewer than two values.
 */
function spark(values: number[]): string {
  // Scale to the largest value (never quite zero, so we don't divide by it)
  const top = Math.max(...values, 1e-30);

  // Nothing to draw without at least two values
  if (values.length < 2) return "";

  // Spread the points evenly across and scale them up the box
  const points = values.map((value, i) => `${((i / (values.length - 1)) * 60).toFixed(1)},${(15 - (value / top) * 13).toFixed(1)}`);
  return `<svg viewBox="0 0 60 16" class="spark" aria-hidden="true"><polyline points="${points.join(" ")}"/></svg>`;
}

/**
 * A plot canvas, sharp on dense screens, under a heading and a line saying how to read it.
 *
 * @param parent The element to put the plot in.
 * @param title The heading.
 * @param reading The line saying how to read it.
 * @param height The plot's height in CSS pixels.
 *
 * @returns The plot's wrapper, its drawing context, its reading line and its height.
 */
function plot(parent: HTMLElement, title: string, reading: string, height: number) {
  const wrap = el("div", "plot");
  const note = el("p", "plot-reading", reading);
  const canvas = document.createElement("canvas");

  // Give the canvas the screen's own pixels (up to two each way) and draw in CSS pixels
  const dpr = Math.min(devicePixelRatio, 2);
  [canvas.width, canvas.height] = [W * dpr, height * dpr];
  canvas.style.aspectRatio = `${W} / ${height}`;
  const ctx = canvas.getContext("2d")!;
  ctx.scale(dpr, dpr);

  // Heading, canvas, then the reading
  wrap.append(el("div", "plot-title", title), canvas, note);
  parent.append(wrap);
  return { wrap, ctx, note, height };
}

/**
 * Build the readouts panel inside `panel`.
 *
 * @param panel The element to build the panel in.
 *
 * @returns A function that redraws it from what it is given.
 */
export function readoutsPanel(panel: HTMLElement): (shown: Shown) => void {
  // Which tab is showing, and the last thing we were asked to draw
  let tab: "glance" | "plots" = "glance";
  let latest: Shown | null = null;

  // The two tabs and their pages. Pressing a tab redraws with what we last had
  const tabs = el("div", "switches");
  const pages = { glance: el("div", "glance"), plots: el("div", "plots") };
  const buttons = (["glance", "plots"] as const).map((name) => {
    const button = el("button", "text-button", name === "glance" ? "at a glance" : "plots");
    button.onclick = () => {
      tab = name;
      if (latest) draw(latest);
    };
    tabs.append(button);
    return [name, button] as const;
  });
  panel.append(tabs, pages.glance, pages.plots);

  // The three plots (their readings are written when they're drawn)
  const stars = plot(pages.plots, "stars forming", "", 90);
  const holes = plot(pages.plots, "black holes feeding", "", 90);
  const diagram = plot(pages.plots, "the state of the gas", "", 190);

  /**
   * One of the page's colours, as the panel sees it.
   *
   * @param name The name of the CSS variable.
   *
   * @returns The colour.
   */
  const colour = (name: string) => getComputedStyle(panel).getPropertyValue(name);

  /**
   * Write small text on a plot.
   *
   * @param ctx The plot's drawing context.
   * @param text What to write.
   * @param x Where across, in CSS pixels.
   * @param y Where down, in CSS pixels.
   * @param align Which end of the text sits at `x`.
   * @param name The CSS variable of the colour to write in.
   */
  const write = (ctx: CanvasRenderingContext2D, text: string, x: number, y: number, align: CanvasTextAlign = "left", name = "--mute") => {
    ctx.font = `10px ${getComputedStyle(panel).fontFamily}`;
    ctx.textAlign = align;
    ctx.fillStyle = colour(name);
    ctx.fillText(text, x, y);
  };

  /**
   * A rate against time, filled under the line, with its peak and its span of time marked.
   *
   * @param plot The plot to draw on.
   * @param series [time, rate] pairs, oldest first.
   * @param line The CSS variable of the line's colour.
   * @param shown What the panel is drawn from.
   * @param what What is happening at this rate, for the reading.
   */
  const history = (
    { ctx, height, note }: ReturnType<typeof plot>,
    series: [number, number][],
    line: string,
    shown: Shown,
    what: string,
  ) => {
    const { tell } = shown;
    ctx.clearRect(0, 0, W, height);
    const [left, base] = [4, height - 14];

    // Find the peak rate and the span of time, to scale the axes
    const top = Math.max(...series.map(([, rate]) => rate), 1e-30);
    const [t0, t1] = [shown.history[0]?.time ?? 0, series.at(-1)?.[0] ?? 0];

    /**
     * Where a time falls across the plot.
     *
     * @param time The time.
     *
     * @returns The x in CSS pixels.
     */
    const x = (time: number) => left + (t1 > t0 ? (time - t0) / (t1 - t0) : 1) * (W - 2 * left);

    /**
     * Where a rate falls up the plot.
     *
     * @param rate The rate.
     *
     * @returns The y in CSS pixels.
     */
    const y = (rate: number) => base - (rate / top) * (base - 14);

    // Fill under the curve, faintly
    ctx.beginPath();
    ctx.moveTo(x(t0), base);
    for (const [time, rate] of series) ctx.lineTo(x(time), y(rate));
    ctx.lineTo(x(t1), base);
    ctx.globalAlpha = 0.25;
    ctx.fillStyle = colour(line);
    ctx.fill();
    ctx.globalAlpha = 1;

    // Then the line itself on top
    ctx.beginPath();
    series.forEach(([time, rate], i) => ctx[i ? "lineTo" : "moveTo"](x(time), y(rate)));
    ctx.strokeStyle = colour(line);
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // The axis along the bottom
    ctx.fillStyle = colour("--line");
    ctx.fillRect(left, base, W - 2 * left, 1);

    // Mark the peak (if there is one) and the times at either end
    const any = series.some(([, rate]) => rate > 0);
    if (any) write(ctx, `peak ${tell("rate", top)}`, left, 10);
    write(ctx, tell("time", t0), left, height - 3);
    write(ctx, `time → ${tell("time", t1)}`, W - left, height - 3, "right");

    // And say how to read it
    const now = series.at(-1)?.[1] ?? 0;
    note.textContent = !any ? `No ${what} yet. Press play and watch this fill.` : `Now: ${tell("rate", now)}. Higher means faster ${what}.`;
  };

  /**
   * The phase diagram: how the gas is spread over density and temperature.
   *
   * @param plot The plot to draw on.
   * @param shown What the panel is drawn from.
   */
  const phase = ({ ctx, height }: ReturnType<typeof plot>, shown: Shown) => {
    const { tell, spread } = shown;
    const [left, base] = [4, height - 14];

    // The size of the plot inside its margins
    const [w, h] = [W - 2 * left, base - 2];
    ctx.clearRect(0, 0, W, height);

    // Draw each box that holds any gas, stronger the more it holds
    // (on a log scale over four decades, and never too faint to see)
    const most = Math.max(...spread);
    ctx.fillStyle = colour("--mint");
    const [bw, bh] = [w / BINS, h / BINS];
    for (let j = 0; j < BINS; j++) {
      for (let i = 0; i < BINS; i++) {
        const share = spread[j * BINS + i] / most;
        if (!(share > 0)) continue;
        ctx.globalAlpha = Math.max(0.1, 1 + Math.log10(share) / 4);
        ctx.fillRect(left + i * bw, base - (j + 1) * bh, bw + 0.5, bh + 0.5);
      }
    }
    ctx.globalAlpha = 1;

    /**
     * How far along an axis a value falls.
     *
     * @param value The density or temperature.
     * @param range The [lowest, highest] exponents the axis spans.
     *
     * @returns The share of the way along, 0 to 1 within the axis.
     */
    const along = (value: number, [low, high]: readonly [number, number]) => (Math.log10(value) - low) / (high - low);

    // Whether the star-forming wedge made it onto the plot
    let wedge = false;
    // Where stars form: denser than the threshold, and colder than gas of that density can be and
    // still hold itself up.
    // The colder limit rises in step with density, so it is a slope here.
    if (shown.dense && shown.coldPer > 0) {
      /**
       * Where a density falls across the diagram.
       *
       * @param density The density.
       *
       * @returns The x in CSS pixels.
       */
      const x = (density: number) => left + along(density, PHASE.density) * w;

      /**
       * Where a temperature falls up the diagram.
       *
       * @param temperature The temperature.
       *
       * @returns The y in CSS pixels.
       */
      const y = (temperature: number) => base - along(temperature, PHASE.temperature) * h;

      // The densest the diagram goes
      const far = 10 ** PHASE.density[1];

      // Keep the wedge inside the plot
      ctx.save();
      ctx.beginPath();
      ctx.rect(left, 2, w, h);
      ctx.clip();

      // Trace it: up from the threshold density to the cold limit, along the slope, and back down
      ctx.beginPath();
      ctx.moveTo(x(shown.dense), base + 1);
      ctx.lineTo(x(shown.dense), y(shown.coldPer * shown.dense));
      ctx.lineTo(x(far), y(shown.coldPer * far));
      ctx.lineTo(x(far), base + 1);

      // Fill it faintly and outline it in gold
      ctx.globalAlpha = 0.18;
      ctx.fillStyle = colour("--gold");
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.strokeStyle = colour("--gold");
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.restore();

      // Named just over its upper edge, clear of the corner's own words, and only if any of it is
      // on the plot.
      wedge = shown.dense < far;
      if (wedge) write(ctx, "stars can form", W - left - 3, Math.max(26, Math.min(base - 20, y(shown.coldPer * far) - 6)), "right", "--gold");
    }

    // The four corners, in words.
    write(ctx, "hot, thin", left + 3, 12);
    write(ctx, "hot, dense", W - left - 3, 12, "right");
    write(ctx, "cold, thin", left + 3, base - 5);
    write(ctx, "cold, dense", W - left - 3, base - 5, "right");

    // The axis along the bottom
    ctx.fillStyle = colour("--line");
    ctx.fillRect(left, base, w, 1);

    /**
     * The two ends of an axis, as text with units.
     *
     * @param kind The kind of quantity along the axis.
     * @param range The [lowest, highest] exponents the axis spans.
     *
     * @returns The lowest and the highest values, written out.
     */
    const ends = (kind: Kind, [low, high]: readonly [number, number]) => [tell(kind, 10 ** low), tell(kind, 10 ** high)];

    // Label the density axis, and say the rest in the reading
    const [thin, thick] = ends("density", PHASE.density);
    write(ctx, thin, left, height - 3);
    write(ctx, `density → ${thick}`, W - left, height - 3, "right");
    const [cold, hot] = ends("temperature", PHASE.temperature);
    diagram.note.textContent = `Each speck is gas at that density and temperature; stronger colour means more of it. Temperature runs up the side, from ${cold} to ${hot}. Gas moves down as it cools and right as it is squeezed.${wedge ? " Stars form only in the gold wedge: gas that is dense, and cold for its density, where it is also flowing together." : ""}`;
  };

  /**
   * The numbers at a glance: the whole box, and what is under the cursor or selected.
   *
   * @param shown What the panel is drawn from.
   */
  const glance = (shown: Shown) => {
    const { history: past, tell, spot } = shown;

    // Nothing to do if no moments have been kept
    const last = past.at(-1);
    if (!last) return;

    /**
     * A trend line of one total over the kept moments.
     *
     * @param get Reads the total from a moment's sums.
     *
     * @returns The line as SVG markup.
     */
    const trend = (get: (s: Sums) => number) => spark(past.map(get));

    /**
     * How fast a total is growing now.
     *
     * @param get Reads the total from a moment's sums.
     *
     * @returns The latest rate (0 with too little history).
     */
    const rate = (get: (s: Sums) => number) => rates(past, (i) => get(past[i])).at(-1)?.[1] ?? 0;

    /**
     * One line of the glance: a name, its value, and anything extra.
     *
     * @param name What the number is.
     * @param value The number, as text.
     * @param extra Markup to add after it.
     *
     * @returns The line as markup.
     */
    const row = (name: string, value: string, extra = "") => `<div class="fact"><span>${name}</span><b>${value}</b>${extra}</div>`;

    /**
     * A headed group of lines.
     *
     * @param title The heading.
     * @param rows The lines, as markup.
     *
     * @returns The group as markup.
     */
    const part = (title: string, rows: string[]) => `<div class="facts"><div class="plot-title">${title}</div>${rows.join("")}</div>`;

    // Of the gas there has been, the share now in stars it made. Painted stars were never gas.
    const once = last.gas + last.formed;

    // The whole box: gas always, and the rest only if there is any
    const whole = [row("gas", tell("mass", last.gas), trend((s) => s.gas))];
    if (last.stars > 0) {
      whole.push(row("stars", tell("mass", last.stars), trend((s) => s.stars)));
      if (last.formed > 0) whole.push(row("gas turned to stars", `${((100 * last.formed) / once).toFixed(last.formed / once < 0.1 ? 1 : 0)}%`));
      whole.push(row("stars forming at", tell("rate", rate((s) => s.stars))));
    }
    if (last.dark > 0) whole.push(row("dark matter", tell("mass", last.dark)));
    if (last.holes > 0) {
      whole.push(row("black holes", tell("mass", last.holes), trend((s) => s.holes)));
      whole.push(row("black holes feeding at", tell("rate", rate((s) => s.holes))));
    }
    whole.push(row("hottest gas", tell("temperature", shown.hottest)), row("densest gas", tell("density", shown.densest)));

    // Under the cursor or in the selection. With neither, say how to get one
    let here = `<p class="plot-reading">Move over the canvas to read what is there, or select a region with the lasso or box.</p>`;
    if (spot) {
      const { held } = spot;

      // A selection reads in masses, a spot under the cursor in densities
      // (black holes are always masses)
      const rows = [];
      if (spot.selected) rows.push(row("size", `${tell("length", Math.sqrt(held.area))} across`));
      rows.push(row("gas", spot.selected ? tell("mass", held.gas) : tell("density", held.gas / held.area)));
      if (held.gas > 0) rows.push(row("gas temperature", tell("temperature", held.temperature)), row("gas speed", tell("speed", held.speed)));
      for (const [name, key] of [["stars", "stars"], ["dark matter", "dark"], ["black holes", "holes"]] as const) {
        if (held[key] > 0) rows.push(row(name, spot.selected || key === "holes" ? tell("mass", held[key]) : tell("density", held[key] / held.area)));
      }
      here = rows.join("");

      // Is this a selection, with gravity on? Then say who's winning
      if (spot.selected && shown.gravity > 0) {
        const winning = pull(held, shown.gravity);
        here += `<p class="plot-reading">${
          winning > 1.5
            ? "Gravity is winning here: left alone, this falls in on itself."
            : winning < 0.67
              ? "Heat and motion are winning here: left alone, this spreads out."
              : "Gravity and heat and motion are about level here."
        }</p>`;
      }
    }

    // Done! Write both parts onto the page
    pages.glance.innerHTML = part("in the whole box", whole) + part(spot ? spot.name : "under the cursor", [here]);
  };

  /**
   * Redraw the panel.
   *
   * @param shown What the panel is drawn from.
   */
  const draw = (shown: Shown) => {
    // Remember this for when a tab is pressed, and show the right page
    latest = shown;
    for (const [name, button] of buttons) button.setAttribute("aria-pressed", String(name === tab));
    pages.glance.hidden = tab !== "glance";
    pages.plots.hidden = tab !== "plots";

    // At a glance? Then that's all there is to draw
    if (tab === "glance") return glance(shown);

    // Ok, the plots. Stars forming always, black holes only once there has been one
    const past = shown.history;
    history(stars, rates(past, (i) => past[i].stars), "--gold", shown, "star formation");
    holes.wrap.hidden = !past.some((s) => s.holes > 0);
    if (!holes.wrap.hidden) history(holes, rates(past, (i) => past[i].holes), "--coral", shown, "feeding");
    phase(diagram, shown);
  };
  return draw;
}

export { BINS };
