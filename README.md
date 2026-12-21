# SimStudio

Paint for astrophysical simulations, in the browser. Needs WebGPU (current Chrome, Edge or Safari).

```bash
npm install
npm run dev      # local server
npm test         # unit tests
npm run build    # type check and static build into dist/
```

Look and feel: `DESIGN.md`. Logo and icon drawings: `design/`.

The solvers need a real GPU, so their checks (shock tube against the exact solution, mass conservation with and without star formation, gravitational potential of a density wave, energy of collapsing stars) run in the browser: open the app with `?check` on the address.

## Controls

| Action | Input |
|---|---|
| Zoom | scroll wheel, trackpad pinch, two-finger pinch |
| Pan | space + drag, middle-button drag, two-finger drag |
| Keys | space plays or pauses, `.` steps, `p` `s` `b` `e` `i` `t` pick pencil, spray, bucket, eraser, eyedropper, stamp |
| Run | `play`, `step` (a short burst) and speed buttons, bottom left. The status bar shows the time and the solver's time step: fast or hot gas shrinks the step and the clock slows |
| Paint | drag on the canvas with the main button or one finger; `blank canvas` is the scene to start from |
| Tool, material, options | tool column: tool grid, then swatches (gas, stars, dark matter, black hole), then the tool's settings |
| Physics | `[ ] physics` opens the panel: switch each process and set its strength |
| Scene | `scene:` button, top right; `new` clears everything to a blank canvas |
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

With the black hole swatch, a click places one black hole of the chosen mass. The other tools in the grid are not built yet.

## Physics

`[ ] physics` opens a panel with one tab per process; a dot marks those switched on. Each has a switch and sliders, and a value can be typed in place of dragging. Each scene starts with gravity as the scene sets it and the rest off; `stellar nursery` starts with cooling, star formation and feedback on.

| Tab | Does |
|---|---|
| gravity | self-gravity of gas and particles together; `strength` is the gravitational constant |
| fluid | gas motion; off, the gas stays as it is and only its pull is felt. `stiffness` is the adiabatic index |
| cooling | gas radiates heat, faster where dense, down to the `coldest` temperature |
| stars | gas `above density` that is flowing together turns into stars of `star mass`, a `share` each free-fall time, or into sinks that go on swallowing gas. Needs gravity |
| black holes | sinks and painted black holes swallow gas within `reach`, faster the heavier they are and the colder the gas; `appetite` scales the rate |
| feedback | new stars, and black holes as they feed, give energy per unit mass back to the gas as heat or as an outward kick, over the time `given out over` |
