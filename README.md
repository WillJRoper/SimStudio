# SimStudio

Paint for astrophysical simulations, in the browser: paint gas, stars, dark matter and black holes, press play, and gravity and gas dynamics take over. Runs at <https://willjroper.github.io/SimStudio/>. Needs WebGPU (current Chrome, Edge or Safari).

```bash
npm install
npm run dev      # local server
npm test         # unit tests
npm run build    # type check and static build into dist/
```

## Early testing

SimStudio is in early testing. Expect rough edges:

- It needs WebGPU: a current Chrome, Edge or Safari. Firefox may say it is not supported.
- Guided lessons are not in yet; the `lessons` button says so.
- If the graphics device is lost (a laptop waking from sleep, say) the app asks for a reload, and unsaved work goes with it. `file` → `save` often.

Found a problem, or something confusing or slow? `help` → `report a problem` opens a GitHub issue with the questions worth answering: what happened, the scene, the browser and the device.

## Documentation

| | |
|---|---|
| `docs/guide.md` | Controls, tools, physics settings, kiosk mode |
| `docs/methods.md` | What is solved and how, the solver checks, known limits |
| `docs/architecture.md` | How the code is laid out, and how to add a process, scene, tool or lesson |
| `DESIGN.md`, `design/` | Look and feel; logo and icon drawings |

## Deploying

`npm run build` writes a static site to `dist/` that runs from any folder of any static host. `.github/workflows/pages.yml` publishes it to GitHub Pages on each push to `main`.

The solver checks need a real GPU, so they run in the browser: open the page with `?check` on the address.

## Licence

GPL, version 3 (`LICENSE`).
