// The physics panel: one tab per process, each with a switch and sliders.

import type { Physics } from "../sim/gas";
import { keyed } from "./dom";
import { logSlider, type Shown } from "./slider";
import type { Kind } from "../units";

/**
 * Build the panel's tabs inside `panel`. `get` gives the settings as they
 * stand and `change` applies new ones. Returns a function that brings the
 * panel up to date with them.
 */
export function physicsPanel(panel: HTMLElement, get: () => Physics, change: (changed: Partial<Physics>) => void, unit: (kind: Kind, value: number) => Shown): () => void {
  let open = 0;
  const shown: (() => void)[] = [];
  const show = () => shown.forEach((each) => each());

  type Strength = { [K in keyof Physics]: Physics[K] extends number ? K : never }[keyof Physics];
  const next = <T>(all: readonly T[], now: T) => all[(all.indexOf(now) + 1) % all.length];

  // One tab per process: what it is, its switch if it has one, and its
  // strengths as [label, lowest, highest, setting], then the kind of quantity
  // it is, if it has units, and how far a typed value may go if not a hundredfold.
  const TABS: { name: string; about: string; label?: () => string; press?: () => Partial<Physics>; on: () => boolean; sliders: [string, number, number, Strength, Kind?, (readonly [number, number])?][] }[] = [
    {
      name: "gravity",
      about: "Everything pulls on everything else: gas, stars, dark matter and black holes.",
      label: () => "gravity",
      press: () => ({ gravity: !get().gravity }),
      on: () => get().gravity,
      // Typed far beyond the slider, gravity outruns the time step and the gas stops conserving mass.
      sliders: [["strength", 0.1, 10, "strength", undefined, [0.01, 100]]],
    },
    {
      name: "fluid",
      about: "Gas flows, pushes back when squeezed and makes shocks. Switched off, it stays put and only its pull is felt. Stiffer gas heats up more when squeezed.",
      label: () => "gas moves",
      press: () => ({ hydro: !get().hydro }),
      on: () => get().hydro,
      sliders: [["stiffness", 1.05, 2, "gamma", undefined, [1.01, 3]]],
    },
    {
      name: "cooling",
      about: "Gas glows its heat away, fastest where it is dense, until it reaches the coldest temperature allowed. Cold gas cannot hold itself up, so it collapses.",
      label: () => "cooling",
      press: () => ({ cooling: !get().cooling }),
      on: () => get().cooling,
      sliders: [
        ["rate", 0.1, 1000, "rate"],
        ["coldest", 0.001, 1, "floor", "temperature"],
      ],
    },
    {
      name: "stars",
      about: "Dense gas that is flowing together turns into stars, a share of it each time it could have fallen in on itself. Or it makes sinks: single objects that go on swallowing gas, as black holes do. Needs gravity.",
      label: () => keyed("forming", get().forming),
      press: () => ({ forming: next(["nothing", "stars", "sinks"] as const, get().forming) }),
      on: () => get().forming !== "nothing",
      sliders: [
        ["above density", 0.1, 1000, "dense", "density"],
        ["share", 0.01, 1, "efficiency", undefined, [0.001, 1]],
        ["star mass", 1e-5, 1e-3, "starMass", "mass", [1e-6, 0.1]],
      ],
    },
    {
      name: "black holes",
      about: "Black holes and sinks swallow the gas within their reach, faster the heavier they are and the colder the gas. Paint one with the black hole swatch.",
      label: () => "swallow gas",
      press: () => ({ accretion: !get().accretion }),
      on: () => get().accretion,
      sliders: [
        ["appetite", 0.1, 10, "appetite"],
        ["reach in cells", 1, 3, "reach", undefined, [1, 3]],
      ],
    },
    {
      name: "feedback",
      about: "New stars, and black holes as they feed, give energy back to the gas around them: as heat, or as a kick outwards. Enough of it blows a cloud apart.",
      label: () => keyed("feedback", get().feedback),
      press: () => ({ feedback: next(["off", "heat", "kick"] as const, get().feedback) }),
      on: () => get().feedback !== "off",
      sliders: [
        ["from stars", 0.1, 100, "energy"],
        ["from black holes", 0.1, 100, "sinkEnergy"],
        ["given out over", 0.005, 0.5, "burn"],
      ],
    },
  ];

    const tabs = document.createElement("div");
  tabs.className = "tabs";
  tabs.setAttribute("role", "tablist");
  panel.append(tabs);
  TABS.forEach((tab, i) => {
    const pick = document.createElement("button");
    pick.title = tab.about;
    pick.className = "text-button";
    pick.setAttribute("role", "tab");
    pick.textContent = tab.name;
    pick.onclick = () => {
      open = i;
      show();
    };
    tabs.append(pick);

    const body = document.createElement("div");
    body.className = "tab-body";
    const about = document.createElement("p");
    about.textContent = tab.about;
    const press = document.createElement("button");
    press.className = "text-button";
    press.onclick = () => change(tab.press!());
    const sliders = tab.sliders.map(([name, min, max, key, kind, hard]) =>
      logSlider(name, min, max, () => get()[key], (value) => change({ [key]: value }), { hard, unit: kind && (() => unit(kind, Math.sqrt(min * max))) }),
    );
    body.append(about, press, ...sliders.map((slider) => slider.row));
    panel.append(body);

    shown.push(() => {
      pick.setAttribute("aria-selected", String(i === open));
      // A dot marks the processes that are switched on.
      pick.textContent = `${tab.name}${tab.on() ? "•" : ""}`;
      body.hidden = i !== open;
      press.innerHTML = tab.label!();
      press.setAttribute("aria-pressed", String(tab.on()));
      for (const slider of sliders) {
        slider.row.classList.toggle("off", !tab.on());
        slider.show();
      }
    });
  });

  return show;
}
