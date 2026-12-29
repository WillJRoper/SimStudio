# Architecture

SimStudio is a static web page. TypeScript drives the page; the simulation runs on the GPU in WGSL compute shaders. There is no server and no framework.

## Layout

| Path | Holds |
|---|---|
| `src/main.ts` | Start-up, the frame loop, kiosk mode |
| `src/app/` | The parts of the page, one module each, sharing state through `app` |
| `src/sim/` | The solvers: gas, gravity and particles, physics settings, scenes, GPU checks |
| `src/shaders/` | WGSL: one file per GPU pass, plus `gas_common.wgsl` shared by all |
| `src/ui/` | Widgets and panels that know nothing of the simulation: they take getters and callbacks |
| `src/*.ts` | Pure logic with a test beside each: `edit`, `tools`, `units`, `view`, `edges`, `history`, `readouts`, `layers`, `file`, `lessons`, `colourmaps` |
| `src/render.ts`, `src/gpu.ts` | Drawing the layers, and setting up WebGPU |
| `design/`, `DESIGN.md` | Icons, logo, and the look and feel |

Imports point one way: `app/` uses `sim/`, `ui/` and the pure modules; none of those import `app/`. `sim/` never imports `ui/`.

## The page: `src/app/`

| Module | Owns |
|---|---|
| `state.ts` | `app`: everything more than one module reads or changes |
| `scenes.ts` | Loading a scene, shared links, the scale |
| `playback.ts` | Play, step, speed, the status line |
| `viewer.ts` | Zoom, pan, keys, pointer events |
| `tools.ts` | Tool grid, materials, tool options |
| `strokes.ts` | What each tool does over a press, drag and release |
| `rewind.ts` | The tape, undo and redo, readouts |
| `layers.ts` | Layers, ranges, colourbars |
| `panels.ts` | Opening panels; the physics, scale and edges panels |
| `file.ts` | Save, open, picture, video, link |
| `lessons.ts`, `help.ts`, `notices.ts` | Lessons, tour and theme, notices and dialogs |

State only one module needs stays in that module. Modules wire up their own controls as they load but do not call each other until `main.ts` has imported them all; `main.ts` makes the first calls.

## A frame

`main.ts` runs once per animation frame:

1. Lay down paint for a held stroke (`strokes.ts`).
2. Keep a moment on the tape if one is due (`rewind.ts`).
3. Take the steps owed: `GasSim.step(n)`. Steps per second are fixed, the time step is the solver's own, so the clock slows when the physics gets hard.
4. Draw the layers (`render.ts`) and refresh the status line.

`app.busy` is set while the simulation is being read back from the GPU; nothing steps or paints it meanwhile.

## A step

`GasSim.step` (`sim/gas.ts`) encodes these passes for each step:

1. `gas_speed.wgsl`, `gas_clock.wgsl`: fastest signal speed, then the time step.
2. `gas_step.wgsl`: gas update, then each process in turn (`fed`, `heated`, `cooled`, `formed`).
3. `particles.wgsl`: move particles, deposit their mass, hand feedback to the gas.
4. `gravity_source.wgsl`, `multigrid.wgsl`: solve for the new potential.

Gas state is one `rgba32float` texel per cell (density, x momentum, y momentum, energy). Particles are 8 floats each in one buffer.

## Adding a physics process

1. `src/sim/physics.ts`: add a group to `Physics` and `PLAIN`.
2. `src/shaders/gas_common.wgsl`: add its values to `Params` (use the spare slots, or raise `PARAMS_FLOATS` in `sim/gas.ts`).
3. `src/sim/gas.ts`: pack the values in `setPhysics`.
4. `src/shaders/gas_step.wgsl`: add a function taking and returning `Gas`, and call it from `main`.
5. `src/ui/physics.ts`: add an entry to `PROCESSES`.
6. `src/sim/check.ts`: add a check if it should conserve something.

Saved files and links pick up new settings without change; `sound` in `physics.ts` drops anything it does not know.

## Adding a scene, a tool, a lesson

- Scene: an entry in `SCENES` in `src/sim/scenes.ts`.
- Tool: an icon in `design/icons.json`, its key in `KEYS` and options in `SLIDERS` (`app/tools.ts`), its behaviour in `app/strokes.ts`. Pure parts go in `src/tools.ts` or `src/edit.ts` with a test.
- Lesson: an entry in `LESSONS` in `src/lessons.ts`. The lessons menu shows only under `npm run dev`.

## Checks

- `npm test`: unit tests of the pure modules.
- `?check` on the address: solver checks on the real GPU (`sim/check.ts`), printed on the page and to the console.
- `node scripts/phone.mjs`: phone and tablet layouts with touch, against the dev server.
- Under `npm run dev`, `window.simstudio.sums()` and `.where()` report what is on the canvas, for tests driven from the console.
