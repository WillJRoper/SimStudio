// The readouts panel: plots of what the simulation has been doing, drawn from the tape's moments.

import { PHASE, type Sums } from "../readouts";
import type { Kind } from "../units";

const BINS = 48;
const [W, H] = [300, 96];

/** A canvas of the plots' size, sharp on dense screens, with a caption over it. */
function plot(panel: HTMLElement, caption: string, height = H): [CanvasRenderingContext2D, HTMLElement] {
  const key = document.createElement("div");
  key.className = "plot-key";
  key.textContent = caption;
  const canvas = document.createElement("canvas");
  const dpr = Math.min(devicePixelRatio, 2);
  [canvas.width, canvas.height] = [W * dpr, height * dpr];
  canvas.style.aspectRatio = `${W} / ${height}`;
  const ctx = canvas.getContext("2d")!;
  ctx.scale(dpr, dpr);
  panel.append(key, canvas);
  return [ctx, key];
}

/**
 * Build the panel inside `panel`. Returns a function that redraws it from the
 * history of totals, each with its time, and the latest spread of gas over
 * density and temperature (`BINS` boxes each way).
 */
export function readoutsPanel(panel: HTMLElement): (history: (Sums & { time: number })[], spread: Float32Array, tell: (kind: Kind, value: number) => string) => void {
  const [energy, energyKey] = plot(panel, "");
  const [mass, massKey] = plot(panel, "");
  const [diagram, diagramKey] = plot(panel, "", 150);

  const lines = (ctx: CanvasRenderingContext2D, key: HTMLElement, history: (Sums & { time: number })[], series: [string, string, (s: Sums) => number][], tell: (value: number) => string) => {
    const style = getComputedStyle(panel);
    ctx.clearRect(0, 0, W, H);
    const top = Math.max(1e-30, ...history.flatMap((s) => series.map(([, , get]) => get(s))));
    const [t0, t1] = [history[0]?.time ?? 0, history.at(-1)?.time ?? 0];
    ctx.lineWidth = 1.5;
    for (const [, colour, get] of series) {
      ctx.strokeStyle = style.getPropertyValue(colour);
      ctx.beginPath();
      history.forEach((s, i) => {
        const x = t1 > t0 ? ((s.time - t0) / (t1 - t0)) * W : W;
        ctx[i ? "lineTo" : "moveTo"](x, H - 2 - (get(s) / top) * (H - 6));
      });
      ctx.stroke();
    }
    const last = history.at(-1);
    key.innerHTML = series
      .map(([name, colour, get]) => `<span style="color:var(${colour})">■</span> ${name} ${last ? tell(get(last)) : ""}`)
      .join("  ");
  };

  return (history, spread, tell) => {
    const ends = (kind: Kind, [low, high]: readonly [number, number]) => `${tell(kind, 10 ** low)} to ${tell(kind, 10 ** high)}`;
    diagramKey.textContent = `gas: temperature ↑ (${ends("temperature", PHASE.temperature)}) against density → (${ends("density", PHASE.density)})`;
    lines(energy, energyKey, history, [
      ["motion", "--mint", (s) => s.motion],
      ["heat", "--coral", (s) => s.heat],
    ], (value) => tell("energy", value));
    lines(mass, massKey, history, [
      ["gas", "--mint", (s) => s.gas],
      ["stars", "--gold", (s) => s.stars],
      ["dark matter", "--mute", (s) => s.dark],
      ["black holes", "--coral", (s) => s.holes],
    ], (value) => tell("mass", value));

    // The phase diagram: brighter where more gas sits, on a log scale.
    const style = getComputedStyle(panel);
    diagram.fillStyle = style.getPropertyValue("--well");
    diagram.fillRect(0, 0, W, 150);
    const most = Math.max(...spread);
    diagram.fillStyle = style.getPropertyValue("--mint");
    const [bw, bh] = [W / BINS, 150 / BINS];
    for (let j = 0; j < BINS; j++) {
      for (let i = 0; i < BINS; i++) {
        const share = spread[j * BINS + i] / most;
        if (!(share > 0)) continue;
        diagram.globalAlpha = Math.max(0.08, 1 + Math.log10(share) / 4);
        diagram.fillRect(i * bw, 150 - (j + 1) * bh, bw + 0.5, bh + 0.5);
      }
    }
    diagram.globalAlpha = 1;
    // Faint lines at density 1 and temperature 1.
    diagram.fillStyle = style.getPropertyValue("--mute");
    const one = (range: readonly [number, number]) => -range[0] / (range[1] - range[0]);
    diagram.fillRect(one(PHASE.density) * W, 0, 0.5, 150);
    diagram.fillRect(0, 150 - one(PHASE.temperature) * 150, W, 0.5);
  };
}

export { BINS };
