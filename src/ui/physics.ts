// The physics panel: one tab per process, each with a switch and sliders.

import type { Physics } from "../sim/gas";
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

  type Switch = { [K in keyof Physics]: Physics[K] extends boolean ? K : never }[keyof Physics];

  // One tab per process: what it is, its switches in rows as [label, setting],
  // and its strengths as [label, lowest, highest, setting], then the kind of
  // quantity it is, if it has units, and how far a typed value may go if not a hundredfold.
  const TABS: { name: string; about: string; switches: [string, Switch][][]; sliders: [string, number, number, Strength, Kind?, (readonly [number, number])?][] }[] = [
    {
      name: "gravity",
      about: "Everything pulls on everything else, gas, stars, dark matter and black holes alike.",
      switches: [[["gravity", "gravity"]]],
      // Typed far beyond the slider, gravity outruns the time step and the gas stops conserving mass.
      sliders: [["strength", 0.1, 10, "strength", undefined, [0.01, 100]]],
    },
    {
      name: "fluid",
      about: "Gas flows, pushes back when squeezed and makes shocks. Switched off, it stays put and only its pull is felt. Stiffer gas heats up more when squeezed.",
      switches: [[["gas moves", "hydro"]]],
      sliders: [["stiffness", 1.05, 2, "gamma", undefined, [1.01, 3]]],
    },
    {
      name: "cooling",
      about: "Gas glows its heat away, fastest where it is dense, until it reaches the coldest temperature allowed. Cold gas cannot hold itself up, so it collapses.",
      switches: [[["cooling", "cooling"]]],
      sliders: [
        ["rate", 0.1, 1000, "rate"],
        ["coldest", 0.001, 1, "floor", "temperature"],
      ],
    },
    {
      name: "stars",
      about: "Dense gas that is flowing together turns into stars, a share of it each time it could have fallen in on itself. Needs gravity, and cooling to let the gas get dense.",
      switches: [[["forming stars", "forming"]]],
      sliders: [
        ["above density", 0.1, 1000, "dense", "density"],
        ["share", 0.01, 1, "efficiency", undefined, [0.001, 1]],
        ["star mass", 1e-5, 1e-3, "starMass", "mass", [1e-6, 0.1]],
      ],
    },
    {
      name: "black holes",
      about: "Black holes swallow the gas within their reach, faster the heavier they are and the colder the gas. Paint one with the black hole swatch. Needs gravity.",
      switches: [[["swallow gas", "accretion"]]],
      sliders: [
        ["appetite", 0.1, 10, "appetite"],
        ["reach in cells", 1, 3, "reach", undefined, [1, 3]],
      ],
    },
    {
      name: "feedback",
      about: "New stars, and black holes as they feed, give energy back to the gas around them. Each can give it as heat, as a kick outwards, or half as each. Enough of it blows a cloud apart.",
      switches: [
        [
          ["stars heat", "starHeat"],
          ["stars kick", "starKick"],
        ],
        [
          ["black holes heat", "holeHeat"],
          ["black holes kick", "holeKick"],
        ],
      ],
      sliders: [
        ["from stars", 0.1, 100, "energy"],
        ["from black holes", 0.1, 100, "sinkEnergy"],
        ["given out over", 0.005, 0.5, "burn", "time"],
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
    const rows = tab.switches.map((row) => {
      const line = document.createElement("div");
      line.className = "switches";
      line.append(
        ...row.map(([label, key]) => {
          const press = document.createElement("button");
          press.className = "text-button";
          press.textContent = label;
          press.dataset.key = key;
          press.onclick = () => change({ [key]: !get()[key] });
          return press;
        }),
      );
      return line;
    });
    const on = () => tab.switches.flat().some(([, key]) => get()[key]);
    const sliders = tab.sliders.map(([name, min, max, key, kind, hard]) =>
      logSlider(name, min, max, () => get()[key], (value) => change({ [key]: value }), { hard, unit: kind && (() => unit(kind, Math.sqrt(min * max))) }),
    );
    body.append(about, ...rows, ...sliders.map((slider) => slider.row));
    panel.append(body);

    shown.push(() => {
      pick.setAttribute("aria-selected", String(i === open));
      // A dot marks the processes that are switched on.
      pick.textContent = `${tab.name}${on() ? "•" : ""}`;
      body.hidden = i !== open;
      for (const press of body.querySelectorAll<HTMLButtonElement>(".switches button")) press.setAttribute("aria-pressed", String(get()[press.dataset.key as Switch]));
      for (const slider of sliders) {
        slider.row.classList.toggle("off", !on());
        slider.show();
      }
    });
  });

  return show;
}
