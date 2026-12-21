# SimStudio

Paint for astrophysical simulations, in the browser. Needs WebGPU (current Chrome, Edge or Safari).

```bash
npm install
npm run dev      # local server
npm test         # unit tests
npm run build    # type check and static build into dist/
```

Look and feel: `DESIGN.md`. Logo and icon drawings: `design/`.

The solvers need a real GPU, so their checks (shock tube against the exact solution, mass conservation, gravitational potential of a density wave, energy of collapsing stars) run in the browser: open the app with `?check` on the address.

## Controls

| Action | Input |
|---|---|
| Zoom | scroll wheel, trackpad pinch, two-finger pinch |
| Pan | space + drag, middle-button drag, two-finger drag |
| Run | `play`, `step` (a short burst) and speed buttons, bottom left |
| Paint | drag on the canvas with the main button or one finger; `blank canvas` is the scene to start from |
| Tool, material, options | tool column: tool grid, then swatches (gas, stars, dark matter), then the tool's settings |
| Scene | `scene:` button, top right |
| What is shown | `view:` steps through presets; `[ ] layers` opens the panel to pick, per component (gas, dark matter, stars), the property, colour map, scale and range |

## Tools

| Tool | Does |
|---|---|
| spray | builds up gas, or scatters particles, under the brush |
| pencil | draws a thin line of gas, or places single particles |
| bucket | fills the region of similar gas density around the click |
| eraser | thins the gas and removes particles under the brush |
| eyedropper | takes the gas density and temperature under the click as the paint |
| stamp | drops a gas cloud, star cluster, disc galaxy or dark halo; drag to size it |

The other tools in the grid are not built yet.
