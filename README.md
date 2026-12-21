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
| Run | `play`, `step` and speed buttons, bottom left |
| Scene | `scene:` button, top right |
| What is shown | `view:` steps through presets; `[ ] layers` opens the panel to pick, per component (gas, dark matter, stars), the property, colour map, scale and range |
