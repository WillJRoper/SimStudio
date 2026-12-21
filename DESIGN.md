# SimStudio design reference

Paint for astrophysical simulations, styled as a retro terminal. Mock-ups: https://claude.ai/artifact/L5nfVyDTaZXSeRRyA6MdGo

Last updated: 2026-12-21

## Rules

- Square corners, 1px borders, no shadows, no gradients or blur on the chrome.
- Lowercase labels. Prose (lessons, preset descriptions) keeps sentence case.
- Toggles are text checkboxes (`[x] colourbar`), choices are text radios (`(o) sinks ( ) convert gas`), buttons are bordered words (`play`, `step`).
- Only dots stay round: stars, brush sizes, palette wells.
- The chrome stays neutral so it never competes with the colour map. Colour is rationed as below.
- No emoji, no stock icon sets.

## Colour

| Token | Dark | Light | Use |
|---|---|---|---|
| ground | `#0A0F12` | `#E3DAC6` | page behind panels |
| panel | `#131C22` | `#F6F0E4` | bars, columns, dialogs |
| well | `#05080A` | `#FCF9F1` | inset areas, idle buttons |
| ink | `#F6F0E4` | `#1C2A33` | text, borders, icons |
| mute | `#A3AEB3` | `#55626B` | secondary text, tape ticks |
| coral | `#E06B4A` | same | active tool, primary button |
| mint | `#7FC7B6` | same | slider fill, `live`, done |
| gold | `#D6B33E` | same | small marks only: edit markers, lesson numbers |

Text on coral or mint is `#10181D`. Themes restyle the chrome only; the canvas keeps its own colour map.

## Type

JetBrains Mono for everything. Weights 400 and 700.

| Use | Size |
|---|---|
| wordmark | 22px bold |
| page heading | 32px bold |
| card title | 19 to 20px bold |
| interface text, buttons | 13px |
| readouts, small labels | 11 to 12px |

## Layout

| Part | Desktop | Tablet | Phone |
|---|---|---|---|
| top bar | 48px | 48px | 52px, links behind a menu button |
| tool column | 124px, two columns of 44px cells | 152px, 58px cells | one scrolling row of 48px cells under the canvas |
| playback bar | 40px, 26px buttons | 64px, 44px buttons | 64px, 44 to 48px buttons |
| readouts drawer | 248px, right side | same | not shown |

- Tool column, top to bottom: 14 tools, primary/secondary material pair with four swatches (gas, stars, dark matter, black hole), options for the active tool.
- Readouts drawer is hidden by default and holds three plots, each chosen by the user.
- Colourbar is an optional floating panel on the canvas: vertical bar, log ticks, units, map picker.
- Dialogs and menus sit over the canvas; modal ones dim it to 60% black.

## Canvas

Fields are drawn like a matplotlib image: values mapped through a named colour map, the map's lowest colour as background. Maps so far: plasma, viridis, coolwarm. Stars are white dots.

## Playback

- Controls: `play`, `step`, speed, elapsed time, rewind tape, `live`.
- No progress bar; the simulation has no end.
- The tape's right edge is now. Ticks bunch toward now and thin out going back.
- Gold dots on the tape mark edits. Jumping to one is undo.
- Painting while rewound discards everything after that moment.

## Icons

`design/icons.json` holds the 14 tool icons as single SVG paths.

- 24-unit grid, drawn with `fill="none" stroke="currentColor"`.
- Line 1.5 units, square caps, mitred joins.
- One path per icon. New icons follow the same grid and weight.

## Logo

`design/logo.svg`: a kidney palette inside a tilted orbit, with a brush painting a coral planet onto the ring.

- The ring passes behind the top of the palette and in front of its lower half.
- Line 0.8 units on a 24-unit grid. Ink for everything except the planet and bristles, which are coral.
- The palette is filled with the background colour to hide the ring behind it, so the fill must match whatever the logo sits on.
- No paint trail on the ring.
- Below about 40px the wells and thumb hole disappear. A simplified small mark does not exist yet.

## Names

Presets and lessons show a plain name with the real name beneath it: "Shear layer" over "Kelvin-Helmholtz instability".
