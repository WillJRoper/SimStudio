import "@fontsource-variable/jetbrains-mono";
import "./style.css";

import icons from "../design/icons.json";
import logoSvg from "../design/logo.svg?raw";
import { cssGradient, MAP_NAMES, type MapName } from "./colourmaps";
import { initGpu } from "./gpu";
import { FieldRenderer } from "./render";
import { fit, pan, screenToWorld, zoomAt, type View } from "./view";

const GRID = 512;

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

/** Read a saved preference; storage can be unavailable in private modes. */
function saved(key: string): string | null {
  try {
    return localStorage.getItem(`simstudio.${key}`);
  } catch {
    return null;
  }
}

function save(key: string, value: string) {
  try {
    localStorage.setItem(`simstudio.${key}`, value);
  } catch {
    // Nothing to do: the preference just will not persist.
  }
}

// --- Theme -----------------------------------------------------------------

type Theme = "dark" | "light";
let theme = (saved("theme") ?? (matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark")) as Theme;

function applyTheme() {
  document.documentElement.dataset.theme = theme;
  $("theme").textContent = `theme:${theme}`;
}

$("theme").onclick = () => {
  theme = theme === "dark" ? "light" : "dark";
  save("theme", theme);
  applyTheme();
};
applyTheme();

// --- Logo ------------------------------------------------------------------

// The file carries fixed colours so it works on its own; here it follows the theme.
$("logo").innerHTML = logoSvg
  .replace(/<rect[^>]*\/>/, "")
  .replace(' color="#F6F0E4"', "")
  .replaceAll("#131C22", "var(--panel)");

// --- Tools -----------------------------------------------------------------

// ponytail: tools can be selected but do nothing until the painting stage.
let activeTool = 1;
const toolGrid = $("tool-grid");

icons.forEach((icon, i) => {
  const button = document.createElement("button");
  button.className = "tool";
  button.setAttribute("role", "radio");
  button.title = `${icon.name}: ${icon.does}`;
  button.setAttribute("aria-label", button.title);
  button.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${icon.path}"/></svg>`;
  button.onclick = () => {
    activeTool = i;
    showActiveTool();
  };
  toolGrid.append(button);
});

function showActiveTool() {
  [...toolGrid.children].forEach((b, i) => b.setAttribute("aria-checked", String(i === activeTool)));
}
showActiveTool();

// --- Colour map and colourbar ----------------------------------------------

let mapName = (MAP_NAMES.includes(saved("map") as MapName) ? saved("map") : "plasma") as MapName;
let showColourbar = saved("colourbar") !== "off";
let renderer: FieldRenderer | undefined;

const SUPERSCRIPT: Record<string, string> = {
  "-": "⁻", "0": "⁰", "1": "¹", "2": "²", "3": "³", "4": "⁴", "5": "⁵", "6": "⁶", "7": "⁷", "8": "⁸", "9": "⁹",
};
const powerOfTen = (k: number) => "10" + [...String(k)].map((c) => SUPERSCRIPT[c]).join("");

function applyColourMap() {
  renderer?.setColourMap(mapName);
  $("map").textContent = `map:${mapName}`;
  $("colourbar-bar").style.background = cssGradient(mapName);
}

function applyColourbar() {
  $("colourbar").hidden = !showColourbar;
  $("toggle-colourbar").textContent = `${showColourbar ? "[x]" : "[ ]"} colourbar`;
}

$("map").onclick = () => {
  mapName = MAP_NAMES[(MAP_NAMES.indexOf(mapName) + 1) % MAP_NAMES.length];
  save("map", mapName);
  applyColourMap();
};

$("toggle-colourbar").onclick = () => {
  showColourbar = !showColourbar;
  save("colourbar", showColourbar ? "on" : "off");
  applyColourbar();
};

applyColourMap();
applyColourbar();

// --- Test field ------------------------------------------------------------

/**
 * A made-up density field so the viewer has something to show.
 *
 * ponytail: stands in for the gas solver's output; delete when stage 2 lands.
 */
function testField(n: number): Float32Array<ArrayBuffer> {
  const blob = (x: number, y: number, cx: number, cy: number, a: number, b: number, tilt: number, peak: number) => {
    const c = Math.cos(tilt);
    const s = Math.sin(tilt);
    const u = ((x - cx) * c + (y - cy) * s) / a;
    const v = (-(x - cx) * s + (y - cy) * c) / b;
    return peak * Math.exp(-0.5 * (u * u + v * v));
  };
  // Cheap repeatable noise so the field looks like data rather than a drawing.
  const noise = (i: number, j: number) => {
    const h = Math.sin(i * 12.9898 + j * 78.233) * 43758.5453;
    return h - Math.floor(h);
  };
  const out = new Float32Array(n * n);
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const x = (i + 0.5) / n;
      const y = (j + 0.5) / n;
      const rho =
        0.15 +
        blob(x, y, 0.36, 0.42, 0.16, 0.05, -0.4, 900) +
        blob(x, y, 0.36, 0.42, 0.26, 0.11, -0.4, 12) +
        blob(x, y, 0.7, 0.62, 0.09, 0.035, 0.5, 300) +
        blob(x, y, 0.7, 0.62, 0.16, 0.08, 0.5, 6) +
        blob(x, y, 0.53, 0.52, 0.2, 0.02, 0.55, 3);
      out[j * n + i] = rho * (0.75 + 0.5 * noise(i, j));
    }
  }
  return out;
}

// --- Viewer ----------------------------------------------------------------

const canvas = $<HTMLCanvasElement>("canvas");
let view: View = fit(canvas.clientWidth, canvas.clientHeight);
const fitScale = () => fit(canvas.clientWidth, canvas.clientHeight).scale;

let fitted = false;
function resize() {
  const dpr = devicePixelRatio;
  canvas.width = Math.max(1, Math.round(canvas.clientWidth * dpr));
  canvas.height = Math.max(1, Math.round(canvas.clientHeight * dpr));
  // The first size seen can predate the stylesheet, so fit again once laid out.
  if (!fitted && canvas.clientHeight > 150) {
    view = fit(canvas.clientWidth, canvas.clientHeight);
    fitted = true;
  }
}
new ResizeObserver(resize).observe(canvas);
resize();

// Pointer position relative to the canvas, in CSS pixels.
const local = (e: { clientX: number; clientY: number }): [number, number] => {
  const r = canvas.getBoundingClientRect();
  return [e.clientX - r.left, e.clientY - r.top];
};

// Wheel zooms about the cursor. Pinch on a trackpad arrives as ctrl + wheel with small deltas.
canvas.addEventListener(
  "wheel",
  (e) => {
    e.preventDefault();
    const [x, y] = local(e);
    const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015));
    view = zoomAt(view, x, y, canvas.clientWidth, canvas.clientHeight, factor);
  },
  { passive: false },
);

// Pan with space + drag, middle-button drag, or two fingers. Two fingers also pinch-zoom.
let spaceHeld = false;
addEventListener("keydown", (e) => {
  if (e.code === "Space" && !(e.target instanceof HTMLButtonElement)) {
    spaceHeld = true;
    canvas.classList.add("grab");
    e.preventDefault();
  }
});
addEventListener("keyup", (e) => {
  if (e.code === "Space") {
    spaceHeld = false;
    canvas.classList.remove("grab");
  }
});

const pointers = new Map<number, [number, number]>();
let dragging = false;

canvas.addEventListener("pointerdown", (e) => {
  canvas.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, local(e));
  dragging = e.pointerType === "touch" ? pointers.size === 2 : e.button === 1 || (e.button === 0 && spaceHeld);
});

canvas.addEventListener("pointermove", (e) => {
  const now = local(e);
  const [wx, wy] = screenToWorld(view, now[0], now[1], canvas.clientWidth, canvas.clientHeight);
  $("status-xy").textContent = `x ${wx.toFixed(3)}  y ${wy.toFixed(3)}`;

  const before = pointers.get(e.pointerId);
  if (!before) return;
  pointers.set(e.pointerId, now);
  if (!dragging) return;

  if (pointers.size === 2) {
    // The other finger has not moved in this event, so the pinch is about it.
    const other = [...pointers.entries()].find(([id]) => id !== e.pointerId)![1];
    const dist = (p: [number, number]) => Math.hypot(p[0] - other[0], p[1] - other[1]);
    view = pan(view, (now[0] - before[0]) / 2, (now[1] - before[1]) / 2);
    const mid: [number, number] = [(now[0] + other[0]) / 2, (now[1] + other[1]) / 2];
    if (dist(before) > 0) view = zoomAt(view, mid[0], mid[1], canvas.clientWidth, canvas.clientHeight, dist(now) / dist(before));
  } else {
    view = pan(view, now[0] - before[0], now[1] - before[1]);
  }
});

const release = (e: PointerEvent) => {
  pointers.delete(e.pointerId);
  if (pointers.size < 2) dragging = false;
};
canvas.addEventListener("pointerup", release);
canvas.addEventListener("pointercancel", release);

// --- Start -----------------------------------------------------------------

async function start() {
  let gpu;
  try {
    gpu = await initGpu(canvas);
  } catch (error) {
    const box = $("unsupported");
    box.hidden = false;
    box.textContent = `${(error as Error).message} SimStudio needs WebGPU: try a current version of Chrome, Edge or Safari.`;
    $("colourbar").hidden = true;
    return;
  }

  renderer = new FieldRenderer(gpu, GRID);
  renderer.setField(testField(GRID));
  applyColourMap();

  const [lo, hi] = renderer.range;
  const ticks = [];
  for (let k = hi; k >= lo; k--) ticks.push(`<span>– ${powerOfTen(k)}</span>`);
  $("colourbar-ticks").innerHTML = ticks.join("");
  $("status-grid").textContent = `${GRID} × ${GRID}`;

  let frames = 0;
  let since = performance.now();
  const frame = (now: number) => {
    renderer!.draw(view, canvas.width, canvas.height, canvas.width / canvas.clientWidth);
    $("status-zoom").textContent = `zoom ×${(fitScale() / view.scale).toFixed(1)}`;
    frames++;
    if (now - since >= 500) {
      $("status-fps").textContent = `${Math.round((frames * 1000) / (now - since))} fps`;
      frames = 0;
      since = now;
    }
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

start();
