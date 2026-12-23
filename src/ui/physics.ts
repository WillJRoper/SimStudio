// The physics panel: a list of the processes, each with an on/off switch, opening to its description and sliders.

import type { Physics } from "../sim/gas";
import { logSlider, type Shown } from "./slider";
import type { Kind } from "../units";

type Strength = { [K in keyof Physics]: Physics[K] extends number ? K : never }[keyof Physics];
type Switch = { [K in keyof Physics]: Physics[K] extends boolean ? K : never }[keyof Physics];

interface Slider {
  label: string;
  /** The ends of the slider, as shown. */
  min: number;
  max: number;
  key: Strength;
  /** The kind of quantity shown, when it has real units. */
  kind?: Kind;
  /** How far a typed value may go, if not a hundredfold past the ends. */
  hard?: readonly [number, number];
  /** Set for an energy per unit mass, shown as the speed it would give: v = sqrt(2 E). */
  asSpeed?: boolean;
  /** What the label says after the name when there are no real units to show. */
  bare?: string;
}

interface Process {
  name: string;
  about: string;
  /** Its one switch; a process without one is on when any of its `parts` is. */
  key?: Switch;
  /** Rows of lesser switches, each a name and its [label, setting] pairs. */
  parts?: { name: string; switches: [string, Switch][] }[];
  sliders: Slider[];
  /** Why it would be doing nothing as things stand, or "". */
  idle?: (now: Physics) => string;
}

const STILL = "Doing nothing: it needs gas motion, which is off.";

const PROCESSES: Process[] = [
  {
    name: "gravity",
    about: "Everything pulls on everything else, gas, stars, dark matter and black holes alike.",
    key: "gravity",
    // Typed far beyond the slider, gravity outruns the time step and the gas stops conserving mass.
    sliders: [{ label: "strength", min: 0.1, max: 10, key: "strength", hard: [0.01, 100], bare: "× real" }],
  },
  {
    name: "gas motion",
    about: "Gas flows, pushes back when squeezed and makes shocks. Switched off, it stays put and only its pull is felt. Stiffer gas heats up more when squeezed: real gas is about 1.7.",
    key: "hydro",
    sliders: [{ label: "stiffness", min: 1.05, max: 2, key: "gamma", hard: [1.01, 3] }],
  },
  {
    name: "cooling",
    about: "Gas glows its heat away, fastest where it is dense, until it reaches the coldest temperature allowed. Cold gas cannot hold itself up, so it collapses.",
    key: "cooling",
    sliders: [
      { label: "rate", min: 0.1, max: 1000, key: "rate", bare: "×" },
      { label: "coldest", min: 0.001, max: 1, key: "floor", kind: "temperature" },
    ],
    idle: (now) => (!now.hydro ? STILL : ""),
  },
  {
    name: "star formation",
    about: "Gas that is dense, flowing together and too cold to hold itself up turns into stars, a share of it each time it could have fallen in on itself. Real clouds manage about 0.01. A smaller share only delays the stars: how much gas they use up in the end is for feedback to decide.",
    key: "forming",
    sliders: [
      { label: "above density", min: 0.1, max: 1000, key: "dense", kind: "density" },
      { label: "share per collapse", min: 0.01, max: 1, key: "efficiency", hard: [0.001, 1] },
      { label: "largest star", min: 1e-5, max: 1e-3, key: "starMass", kind: "mass", hard: [1e-6, 0.1] },
    ],
    idle: (now) => (!now.gravity ? "Doing nothing: it needs gravity, which is off." : !now.hydro ? STILL : ""),
  },
  {
    name: "black holes feeding",
    about: "Black holes swallow the gas within their reach, faster the heavier they are and the denser and colder the gas. Two that meet merge into one. Paint one with the black hole swatch.",
    key: "accretion",
    sliders: [
      { label: "appetite", min: 0.1, max: 10, key: "appetite", bare: "×" },
      { label: "reach", min: 1, max: 3, key: "reach", hard: [1, 3], bare: "cells" },
    ],
    idle: (now) => (!now.gravity ? "Doing nothing: it needs gravity, which is off." : !now.hydro ? STILL : ""),
  },
  {
    name: "feedback",
    about: "New stars, and black holes as they feed, give energy back to the gas around them: as heat, as a kick outwards, or half as each. Heat in dense gas glows away almost at once; a kick lasts, and enough of it blows a cloud apart. Strength is a speed: how fast the new stars, or the swallowed gas, would fly if all the energy went into moving them. A real supernova manages about 1000 km/s.",
    parts: [
      { name: "from stars", switches: [["heat", "starHeat"], ["kick", "starKick"]] },
      { name: "from black holes", switches: [["heat", "holeHeat"], ["kick", "holeKick"]] },
    ],
    sliders: [
      { label: "stars' strength", min: 0.5, max: 15, key: "energy", kind: "speed", asSpeed: true, hard: [0.05, 150] },
      { label: "black holes' strength", min: 0.5, max: 15, key: "sinkEnergy", kind: "speed", asSpeed: true, hard: [0.05, 150] },
      { label: "given out over", min: 0.005, max: 0.5, key: "burn", kind: "time" },
    ],
    idle: (now) => (!now.hydro ? STILL : !now.forming && !now.accretion ? "Doing nothing: no stars are forming and black holes are not feeding." : ""),
  },
];

/** An on/off switch: a small button that says which it is. */
function onOff(label: string, press: () => void): { button: HTMLButtonElement; show: (on: boolean) => void } {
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
 * Build the panel inside `panel`. `get` gives the settings as they stand and
 * `change` applies new ones. Returns a function that brings the panel up to
 * date with them.
 */
export function physicsPanel(panel: HTMLElement, get: () => Physics, change: (changed: Partial<Physics>) => void, unit: (kind: Kind, value: number) => Shown): () => void {
  let open = -1;
  const shown: (() => void)[] = [];
  const show = () => shown.forEach((each) => each());

  PROCESSES.forEach((process, i) => {
    const keys = process.key ? [process.key] : process.parts!.flatMap((part) => part.switches.map(([, key]) => key));
    const on = () => keys.some((key) => get()[key]);

    const row = document.createElement("div");
    row.className = "process";
    const head = document.createElement("div");
    head.className = "process-head";
    const name = document.createElement("button");
    name.className = "text-button process-name";
    name.onclick = () => {
      open = open === i ? -1 : i;
      show();
    };
    // A process with parts goes off all at once, and comes back on as heat from each.
    const main = onOff(process.name, () => change(process.key ? { [process.key]: !get()[process.key] } : Object.fromEntries(keys.map((key) => [key, !on() && key.endsWith("Heat")]))));
    head.append(name, main.button);

    const body = document.createElement("div");
    body.className = "process-body";
    const about = document.createElement("p");
    about.textContent = process.about;
    const idle = document.createElement("p");
    idle.className = "idle";
    const parts = (process.parts ?? []).map((part) => {
      const line = document.createElement("div");
      line.className = "part";
      const title = document.createElement("span");
      title.textContent = part.name;
      line.append(title);
      const switches = part.switches.map(([label, key]) => {
        const each = onOff(`${part.name}: ${label}`, () => change({ [key]: !get()[key] }));
        const wrap = document.createElement("label");
        wrap.append(label, each.button);
        line.append(wrap);
        return () => each.show(get()[key]);
      });
      body.append(line);
      return () => switches.forEach((each) => each());
    });
    const sliders = process.sliders.map((slider) => {
      const { key, asSpeed } = slider;
      return logSlider(
        slider.label,
        slider.min,
        slider.max,
        () => (asSpeed ? Math.sqrt(2 * get()[key]) : get()[key]),
        (value) => change({ [key]: asSpeed ? (value * value) / 2 : value }),
        {
          hard: slider.hard,
          unit: () => {
            const real = slider.kind ? unit(slider.kind, Math.sqrt(slider.min * slider.max)) : { label: "", per: 1 };
            return real.label ? real : { label: slider.bare ?? "", per: 1 };
          },
        },
      );
    });
    body.prepend(about, idle);
    body.append(...sliders.map((slider) => slider.row));
    row.append(head, body);
    panel.append(row);

    shown.push(() => {
      name.textContent = `${i === open ? "▾" : "▸"} ${process.name}`;
      name.setAttribute("aria-expanded", String(i === open));
      main.show(on());
      body.hidden = i !== open;
      idle.textContent = on() ? (process.idle?.(get()) ?? "") : "";
      // A process that is on but can do nothing shows it without being opened.
      main.button.classList.toggle("idle", !!idle.textContent);
      idle.hidden = !idle.textContent;
      parts.forEach((each) => each());
      for (const slider of sliders) {
        slider.row.classList.toggle("off", !on());
        slider.show();
      }
    });
  });

  return show;
}
