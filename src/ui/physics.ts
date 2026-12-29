/**
 * The physics panel: a list of the processes, each with an on/off switch, opening to its
 * description and sliders.
 */

import type { Physics, Process as Name, Tuning } from "../sim/physics";
import { logSlider, type Shown } from "./slider";
import type { Kind } from "../units";

/** Where a setting lives: its process, then its name there. */
type Place = { [P in Name]: [P, keyof Physics[P] & string] }[Name];

/** One slider of a process: what it is called, where its ends are and which setting it moves. */
interface Slider {
  /** The slider's name. */
  label: string;
  /** The ends of the slider, as shown. */
  min: number;
  /** The top end of the slider, as shown. */
  max: number;
  /** The setting it moves. */
  at: Place;
  /** The kind of quantity shown, when it has real units. */
  kind?: Kind;
  /** How far a typed value may go, if not a hundredfold past the ends. */
  hard?: readonly [number, number];
  /** Set for an energy per unit mass, shown as the speed it would give: v = sqrt(2 E). */
  asSpeed?: boolean;
  /** What the label says after the name when there are no real units to show. */
  bare?: string;
}

/** One process on the panel: its name, what it does, its switches and its sliders. */
interface Process {
  /** What the process is called. */
  name: string;
  /** What it does, in a few sentences. */
  about: string;
  /** Its one switch; a process without one is on when any of its `parts` is. */
  at?: Place;
  /** Rows of lesser switches, each a name and its [label, setting] pairs. */
  parts?: { name: string; switches: [string, Place][] }[];
  /** Its sliders, in the order shown. */
  sliders: Slider[];
  /** Why it would be doing nothing as things stand, or "". */
  idle?: (now: Physics) => string;
}

/** What an idle process says when all it lacks is gas motion. */
const STILL = "Doing nothing: it needs gas motion, which is off.";

/** The processes, in the order the panel lists them. */
const PROCESSES: Process[] = [
  {
    name: "gravity",
    about: "Everything pulls on everything else, gas, stars, dark matter and black holes alike.",
    at: ["gravity", "on"],
    // Typed far beyond the slider, gravity outruns the time step and the gas stops conserving mass.
    sliders: [{ label: "strength", min: 0.1, max: 10, at: ["gravity", "strength"], hard: [0.01, 100], bare: "× real" }],
  },
  {
    name: "gas motion",
    about: "Gas flows, pushes back when squeezed and makes shocks. Switched off, it stays put and only its pull is felt. Stiffer gas heats up more when squeezed: real gas is about 1.7.",
    at: ["gas", "on"],
    sliders: [{ label: "stiffness", min: 1.05, max: 2, at: ["gas", "gamma"], hard: [1.01, 3] }],
  },
  {
    name: "cooling",
    about: "Gas glows its heat away, fastest where it is dense, until it reaches the coldest temperature allowed. Cold gas cannot hold itself up, so it collapses.",
    at: ["cooling", "on"],
    sliders: [
      { label: "rate", min: 0.1, max: 1000, at: ["cooling", "rate"], bare: "×" },
      { label: "coldest", min: 0.001, max: 1, at: ["cooling", "floor"], kind: "temperature" },
    ],
    idle: (now) => (!now.gas.on ? STILL : ""),
  },
  {
    name: "star formation",
    about: "Gas that is dense, flowing together and too cold to hold itself up turns into stars, a share of it each time it could have fallen in on itself. Real clouds manage about 0.01. A smaller share only delays the stars: how much gas they use up in the end is for feedback to decide.",
    at: ["starFormation", "on"],
    sliders: [
      { label: "above density", min: 0.1, max: 1000, at: ["starFormation", "dense"], kind: "density" },
      { label: "share per collapse", min: 0.01, max: 1, at: ["starFormation", "efficiency"], hard: [0.001, 1] },
      { label: "largest star", min: 1e-5, max: 1e-3, at: ["starFormation", "starMass"], kind: "mass", hard: [1e-6, 0.1] },
    ],
    idle: (now) => (!now.gravity.on ? "Doing nothing: it needs gravity, which is off." : !now.gas.on ? STILL : ""),
  },
  {
    name: "black holes feeding",
    about: "Black holes swallow the gas within their reach, faster the heavier they are and the denser and colder the gas. Two that meet merge into one. Paint one with the black hole swatch.",
    at: ["blackHoles", "on"],
    sliders: [
      { label: "appetite", min: 0.1, max: 10, at: ["blackHoles", "appetite"], bare: "×" },
      { label: "reach", min: 1, max: 3, at: ["blackHoles", "reach"], hard: [1, 3], bare: "cells" },
    ],
    idle: (now) => (!now.gravity.on ? "Doing nothing: it needs gravity, which is off." : !now.gas.on ? STILL : ""),
  },
  {
    name: "feedback",
    about: "New stars, and black holes as they feed, give energy back to the gas around them: as heat, as a kick outwards, or half as each. Heat in dense gas glows away almost at once; a kick lasts, and enough of it blows a cloud apart. Strength is a speed: how fast the new stars, or the swallowed gas, would fly if all the energy went into moving them. A real supernova manages about 1000 km/s.",
    parts: [
      { name: "from stars", switches: [["heat", ["feedback", "starHeat"]], ["kick", ["feedback", "starKick"]]] },
      { name: "from black holes", switches: [["heat", ["feedback", "holeHeat"]], ["kick", ["feedback", "holeKick"]]] },
    ],
    sliders: [
      { label: "stars' strength", min: 0.5, max: 15, at: ["feedback", "starEnergy"], kind: "speed", asSpeed: true, hard: [0.05, 150] },
      { label: "black holes' strength", min: 0.5, max: 15, at: ["feedback", "holeEnergy"], kind: "speed", asSpeed: true, hard: [0.05, 150] },
      { label: "given out over", min: 0.005, max: 0.5, at: ["feedback", "burn"], kind: "time" },
    ],
    idle: (now) => (!now.gas.on ? STILL : !now.starFormation.on && !now.blackHoles.on ? "Doing nothing: no stars are forming and black holes are not feeding." : ""),
  },
];

/**
 * An on/off switch: a small button that says which it is.
 *
 * @param label What the switch is for, for assistive technology.
 * @param press What pressing it does.
 *
 * @returns The button, and a function that sets which way it reads.
 */
function onOff(label: string, press: () => void): { button: HTMLButtonElement; show: (on: boolean) => void } {
  // Make the button, and tell assistive technology it is a switch
  const button = document.createElement("button");
  button.className = "switch";
  button.setAttribute("role", "switch");
  button.setAttribute("aria-label", label);
  button.onclick = press;
  return {
    button,
    show: (on) => {
      button.textContent = on ? "on" : "off";
      button.setAttribute("aria-checked", String(on));
    },
  };
}

/**
 * Build the physics panel inside `panel`.
 *
 * @param panel The element to build the panel in.
 * @param get Gives the settings as they stand.
 * @param change Applies new settings.
 * @param unit Gives the unit to show a value of a kind in.
 *
 * @returns A function that brings the panel up to date with the settings.
 */
export function physicsPanel(panel: HTMLElement, get: () => Physics, change: (changed: Tuning) => void, unit: (kind: Kind, value: number) => Shown): () => void {
  // Which process is open (none to begin with)
  let open = -1;

  /**
   * Read the setting at a place, as it stands.
   *
   * @param at Where the setting lives.
   *
   * @returns Its value.
   */
  const read = (at: Place) => (get()[at[0]] as Record<string, number | boolean>)[at[1]];

  /**
   * The tuning that sets the setting at a place.
   *
   * @param at Where the setting lives.
   * @param value What to set it to.
   *
   * @returns The tuning.
   */
  const set = (at: Place, value: number | boolean): Tuning => ({ [at[0]]: { [at[1]]: value } });

  // Each process adds a function here that brings its own row up to date
  const shown: (() => void)[] = [];

  /** Bring every process's row up to date. */
  const show = () => shown.forEach((each) => each());

  PROCESSES.forEach((process, i) => {
    // Find the switches that turn this process on: its own, or those of all its parts
    const places = process.at ? [process.at] : process.parts!.flatMap((part) => part.switches.map(([, at]) => at));

    /** Whether the process is on: any of its switches is. */
    const on = () => places.some((at) => read(at));

    // The heading: the name, which opens and shuts the process, and its switch
    const row = document.createElement("div");
    row.className = "process";
    const head = document.createElement("div");
    head.className = "process-head";
    const name = document.createElement("button");
    name.className = "text-button process-name";
    name.onclick = () => {
      // Open this one, or shut it if it was open already
      open = open === i ? -1 : i;
      show();
    };

    // A process with parts goes off all at once, and comes back on as heat from each.
    const main = onOff(process.name, () => {
      const lit = on();
      const all: Record<string, Record<string, boolean>> = {};
      for (const at of places) (all[at[0]] ??= {})[at[1]] = process.at ? !lit : !lit && at[1].endsWith("Heat");
      change(all as Tuning);
    });
    head.append(name, main.button);

    // The body, shown while the process is open: what it does and why it may be idle
    const body = document.createElement("div");
    body.className = "process-body";
    const about = document.createElement("p");
    about.textContent = process.about;
    const idle = document.createElement("p");
    idle.className = "idle";

    // A line of lesser switches for each part, if it has any
    const parts = (process.parts ?? []).map((part) => {
      const line = document.createElement("div");
      line.className = "part";
      const title = document.createElement("span");
      title.textContent = part.name;
      line.append(title);
      const switches = part.switches.map(([label, at]) => {
        // Each switch flips its own setting
        const each = onOff(`${part.name}: ${label}`, () => change(set(at, !read(at))));
        const wrap = document.createElement("label");
        wrap.append(label, each.button);
        line.append(wrap);
        return () => each.show(!!read(at));
      });
      body.append(line);
      return () => switches.forEach((each) => each());
    });

    // Then the sliders
    const sliders = process.sliders.map((slider) => {
      const { at, asSpeed } = slider;

      /** The setting this slider moves, as it stands. */
      const value = () => read(at) as number;

      // A strength kept as an energy per unit mass is shown as the speed it would give, v = sqrt(2
      // E).
      // The unit is chosen for the middle of the slider, and falls back on the bare label with no
      // real units
      return logSlider(
        slider.label,
        slider.min,
        slider.max,
        () => (asSpeed ? Math.sqrt(2 * value()) : value()),
        (typed) => change(set(at, asSpeed ? (typed * typed) / 2 : typed)),
        {
          hard: slider.hard,
          unit: () => {
            const real = slider.kind ? unit(slider.kind, Math.sqrt(slider.min * slider.max)) : { label: "", per: 1 };
            return real.label ? real : { label: slider.bare ?? "", per: 1 };
          },
        },
      );
    });

    // Put the row together and onto the panel
    body.prepend(about, idle);
    body.append(...sliders.map((slider) => slider.row));
    row.append(head, body);
    panel.append(row);

    shown.push(() => {
      // Show whether we're open, and whether we're on
      name.textContent = `${i === open ? "▾" : "▸"} ${process.name}`;
      name.setAttribute("aria-expanded", String(i === open));
      main.show(on());
      body.hidden = i !== open;

      // Is the process on but with nothing to do? Then say why
      idle.textContent = on() ? (process.idle?.(get()) ?? "") : "";

      // A process that is on but can do nothing shows it without being opened.
      main.button.classList.toggle("idle", !!idle.textContent);
      idle.hidden = !idle.textContent;

      // Bring the lesser switches and the sliders up to date (sliders are greyed while the process
      // is off)
      parts.forEach((each) => each());
      for (const slider of sliders) {
        slider.row.classList.toggle("off", !on());
        slider.show();
      }
    });
  });

  return show;
}
