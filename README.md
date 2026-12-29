# SimStudio

Paint for astrophysical simulations, in the browser. Needs WebGPU (current Chrome, Edge or Safari).

```bash
npm install
npm run dev      # local server
npm test         # unit tests
npm run build    # type check and static build into dist/
```

## Early testing

SimStudio runs at <https://willjroper.github.io/SimStudio/> and is in early testing. Expect rough edges:

- It needs WebGPU: a current Chrome, Edge or Safari. Firefox may say it is not supported.
- Guided lessons are not in yet; the `lessons` button says so.
- If the graphics device is lost (a laptop waking from sleep, say) the app asks for a reload, and unsaved work goes with it. `file` → `save` often.

Found a problem, or something confusing or slow? `help` → `report a problem` opens a GitHub issue with the questions worth answering: what happened, the scene, the browser and the device.

Licensed under the GPL, version 3 (`LICENSE`).

Look and feel: `DESIGN.md`. Logo and icon drawings: `design/`.

The solvers need a real GPU, so their checks (shock tube against the exact solution, mass conservation with and without star formation, gravitational potential of a density wave, energy of collapsing stars) run in the browser: open the app with `?check` on the address.

## Controls

| Action | Input |
|---|---|
| Zoom | scroll wheel, trackpad pinch, two-finger pinch |
| Pan | space + drag, middle-button drag, two-finger drag |
| Rewind | the strip beside `undo` is a tape: a mark for each moment kept while playing, sparser the older it is, taller before an edit. Click a mark to go back there. `undo` (ctrl or cmd + z) returns to before the last edit; `redo` (with shift) brings it back |
| Keys | space plays or pauses, `.` steps, escape drops the selection. Tools: `p` pencil, `s` spray, `b` bucket, `e` eraser, `i` eyedropper, `t` stamp, `l` lasso, `x` box select, `m` move, `v` velocity, `r` spin, `h` temperature, `w` stir, `k` explode |
| Run | `play`, `step` (a short burst) and speed (×0.25 to ×4) buttons, bottom left. When a heavy scene cannot step as fast as the speed asks, the button shows the speed reached. The status bar shows the time and the solver's time step: fast or hot gas shrinks the step and the clock slows |
| Paint | drag on the canvas with the main button or one finger; `blank canvas` is the scene to start from |
| Tool, material, options | tool column: material list (gas, stars, dark matter, black hole), then the tool grid, then the chosen tool's hint and settings |
| Typed values | The number beside any slider can be typed over, and may go past the slider's ends |
| Physics | `physics` opens the panel: switch each process and set its strength |
| Scene | `scene:` menu in the top bar |
| Scale | `scale` says what the box stands for: a planetary system, a star-forming cloud, a galaxy, a galaxy cluster, or a typed width and mass. Lengths, masses, times and temperatures then read in real units; the solver is unchanged. Built-in scenes come with their own scale; a blank canvas takes yours |
| Edges | `edges` sets the boundary condition of each edge of the box on its own: `wrap` (what leaves comes back at the edge across the box, which wraps with it), `open` (things leave for good), `wall` (things bounce back) or `wind` (gas blows in, at a speed, density and temperature you set). Changing them keeps what is in the box. Gravity treats the box as one of an endless grid of copies only when it wraps both ways |
| Scenes | `scene` lists ready-made starts. Two are early experiments redone with the bodies they had, each drawn large enough to see: `galaxy flyby` is Holmberg's 1941 table of 74 light bulbs (37 a galaxy, one disc turning with the pass and one against), `galaxy flyby, many stars` is a closer pass with 8,000 stars a galaxy, both discs turning with it, and `ringed galaxy` is P. O. Lindblad's 1960 run on the BESK computer (116 stars in three rings, which wind into arms) |
| File | `file` menu: `new` (blank canvas), `open…` and `save` (a `.simstudio` file holding everything), `save picture` (PNG, with the colourbars if they are on), `record video`, `copy link` (the scene, physics settings and scale, not the paint) |
| What is shown | `layers` opens a list of layers, the top one drawn on top. Each shows one property of gas, dark matter or stars (stars can show `age`, counted from when they formed; painted stars count from the start) and has an on/off switch, an opacity, and arrows to move it up or down. Its colour bar is the control for colour and range: click it to pick a colour map, drag either end sideways to move that end of the range, or type the ends; `auto` fits the range to what is in the box. `+ add layer` adds another (six at most), beside a lone gas layer it goes underneath and that layer turns to brightness, so the pair reads as colour from one property and brightness from the other. Each layer has a `blend`: `over` (covers, as far as its opacity), `add` (colours sum like light), `multiply` (darkens like ink) or `brightness` (sets how bright the layers beneath are, with no colour of its own). `reset layers` puts them all back to the defaults. The colourbars along the bottom of the canvas open the panel when clicked, and the panel has the switch that hides them. The theme is under `help` |
| Readouts | `readouts` has two tabs. `at a glance`: masses, the share of gas turned to stars, rates, and what is under the cursor or in the selection (with whether gravity is winning there). `plots`: star formation and black hole feeding over time, and gas temperature against density. All read from the tape, so they lag a little while playing |
| Clock | The status line shows the time `t`, the solver's time step `Δt`, and `wall`: the real time the computer spends on each step while playing |
| Notices | Things the simulation does that are worth knowing flash in the top right of the canvas: the time step falling to a crawl, the first star forming, black holes merging, no room for more particles or layers, a typed value held at its limit. Warnings (time step, no room) are red and marked WARNING!. Click one to put it away. `notices` in the top bar lists them all, newest first, and counts those not yet read. Every panel has a `×` in its corner that closes it |
| Help | Rest the mouse on any control for a tooltip. A tour of the page runs on the first visit; `help` brings it back. `help` also lists the keys |

## Lessons, kiosk, deploying

The `lessons` menu starts a guided lesson: a scene and a checklist that ticks itself off as each step is done. Lessons are data in `src/lessons.ts`. They show only under `npm run dev`; the built site says they are coming soon.

Add `?kiosk` to the address for a stand: the file menu is hidden, and after two idle minutes the app returns to a running scene and the tour.

`npm run build` writes a static site to `dist/` that runs from any folder of any static host. `.github/workflows/pages.yml` publishes it to GitHub Pages on each push to `main`, once Pages is set to deploy from Actions in the repository settings.

## Tools

| Tool | Does |
|---|---|
| spray | builds up gas, or scatters particles, under the brush |
| pencil | draws a line of gas or particles at the density set, as wide as `width` |
| bucket | fills the region of similar gas density around the click |
| eraser | clears the gas and removes particles under the brush; `removes` narrows it to one or the other |
| eyedropper | takes the gas density and temperature under the click as the paint |
| stamp | drops a gas cloud, star cluster, disc galaxy or dark halo; click to drop one, drag to throw it, `push` scaling the speed shown beside the arrow |
| options | stars and dark matter take a `particle mass`: lighter means more particles for the same density. Round gas brushes take an `edge`, soft (fading over the outer half) or hard |
| lasso, box select | select a region; a click lets it go, as does escape |
| move | carries the selection elsewhere, on top of what is there, leaving thin gas behind |
| velocity | sends the selection the way of the drag, faster the longer it is |
| spin | sets the selection turning; drag right for clockwise |
| temperature | brings the gas under the brush to the temperature set while held; the canvas shows gas temperature meanwhile |
| stir | sets the gas under the brush swirling while held |
| explode | a click heats the gas under the ring and drops a ball of very hot gas there, which blasts outwards; `power` sets its energy |

Move, velocity and spin act on a disc under the pointer when nothing is selected. The material list above the tools is greyed out for tools that do not paint with it. With the black hole material, a click places one black hole of the chosen mass.

## Physics

`physics` opens a list of the processes, each with an on/off switch. Clicking a name opens its sliders, and a value can be typed in place of dragging. A process that can do nothing as things stand (star formation without gravity, say) says so. Each scene starts with gravity as the scene sets it, black hole feeding on (it does nothing until a black hole is painted) and the rest off; `stellar nursery` and `collapsing cloud` start with cooling, star formation and feedback on, `galaxy merger` the same, and `feeding black hole` with cooling and black hole heat.

| Tab | Does |
|---|---|
| gravity | self-gravity of gas and particles together; `strength` is the gravitational constant |
| gas motion | gas motion; off, the gas stays as it is and only its pull is felt. `stiffness` is the adiabatic index |
| cooling | gas radiates heat, faster where dense, down to the `coldest` temperature |
| star formation | gas `above density` that is flowing together and too cold to hold itself up across four cells turns into stars no heavier than `largest star` or half the gas in their cell, a `share` each free-fall time. Needs gravity, and in practice cooling |
| black holes feeding | painted black holes swallow gas within `reach`, faster the heavier they are and the colder the gas; `appetite` scales the rate. Two black holes whose reaches touch merge into one, whether or not they are feeding |
| feedback | new stars, and black holes as they feed, give energy per unit mass back to the gas, set as the speed it would give that mass; each has a heat and a kick switch, and both on splits it. It comes out over the time `given out over` |
