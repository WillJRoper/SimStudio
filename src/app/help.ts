/**
 * Help and looks: the theme, the logo, the tour of the page and the help menu.
 *
 * The theme is remembered between visits, the logo is recoloured to follow it, and the help menu
 * offers the tour, the list of keys and a way to report a problem.
 */

import logoSvg from "../../design/logo.svg?raw";
import { $, save, saved } from "../ui/dom";
import { tour, type Stop } from "../ui/guide";
import { menu } from "../ui/menu";
import { ask } from "./notices";

// --- Theme -----------------------------------------------------------------

/** The two looks the page comes in. */
type Theme = "dark" | "light";

/** The theme in use: the one saved from the last visit, else whichever the system prefers. */
let theme = (saved("theme") ?? (matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark")) as Theme;

/** Put the theme in hand on the page, where the style sheet picks it up. */
function applyTheme() {
  document.documentElement.dataset.theme = theme;
}

/** Swap between the dark and light themes, and remember the choice for next time. */
function toggleTheme() {
  // Flip it
  theme = theme === "dark" ? "light" : "dark";

  // Remember it and show it
  save("theme", theme);
  applyTheme();
}

// Dress the page as soon as we know the theme
applyTheme();

// --- Logo ------------------------------------------------------------------

// The file carries fixed colours so it works on its own; here it follows the theme.
// (we drop its backdrop and its ink colour, and point its panel colour at the theme's)
$("logo").innerHTML = logoSvg
  .replace(/<rect[^>]*\/>/, "")
  .replace(' color="#F6F0E4"', "")
  .replaceAll("#131C22", "var(--panel)");

/**
 * The tour of the page. On a narrow screen the top bar's buttons are folded into the menu button.
 */
export const TOUR: Stop[] = [
  { say: "SimStudio is paint for simulations of the cosmos. Paint gas, stars, dark matter and black holes, press play, and gravity and gas dynamics take over, worked out with the methods astrophysicists use." },
  { at: "#materials", say: "Start by picking what to paint with." },
  { at: "#tool-grid", say: "Then pick a tool. Rest the mouse on one to see what it does and the key that picks it." },
  { at: "#options", say: "The settings of the tool in hand show here: its size, how dense and how hot it paints." },
  { at: "#canvas", say: "Paint on the canvas. The wheel or a pinch zooms, and holding space while dragging moves around." },
  { at: "#play", say: "Press play and the physics takes over. When the clock slows, the computer is working harder: fast or hot gas needs smaller steps." },
  { at: "#tape", say: "The tape keeps moments as time runs. Click a mark to go back to it; undo steps back over your edits." },
  { at: "#scene, #menu", say: "scene has ready-made examples, from a shock tube to merging galaxies." },
  { at: "#toggle-physics, #menu", say: "physics lists the processes at work, each with an on/off switch: gravity, cooling, star formation, black holes and feedback. Click a name for its settings." },
  { at: "#toggle-scale, #menu", say: "scale says what the box stands for, from a planetary system to a cluster of galaxies, so sizes, masses and times read in real units." },
  { at: "#toggle-edges, #menu", say: "edges sets what each side of the box does: wrap round, let things out, bounce them back, or blow a wind in." },
  { at: "#toggle-layers, #menu", say: "layers chooses what is drawn and in which colours. readouts has the numbers, and plots of star formation, black hole feeding and the state of the gas." },
  { at: "#notice-log, #menu", say: "notices keeps the warnings and remarks that flash over the canvas, such as the time step collapsing or the first star forming." },
  ...(import.meta.env.DEV ? [{ at: "#lessons, #menu", say: "lessons walk through three experiments, a step at a time." }] : []),
  { at: "#file, #menu", say: "file saves and opens your work, and takes pictures and video." },
  { at: "#help, #menu", say: "help brings this tour back, and lists the keys." },
];

/** The list of keys the help menu shows, laid out in columns for a fixed-width face. */
const KEY_HELP = `space  play or pause        .  step
space + drag  pan           wheel or pinch  zoom
ctrl or cmd + z  undo       ctrl or cmd + shift + z  redo
escape  drop the selection or call off a drag
middle button + drag  pan

p pencil   s spray   b bucket   e eraser   i eyedropper   t stamp
l lasso    x box     m move     v velocity r spin
h temperature         w stir     k explode`;

// The help menu: the tour, the keys, somewhere to report a problem and the theme switch
menu($("help"), () => [
  { label: "tour", run: () => tour(TOUR) },
  { label: "keys", run: () => void ask(KEY_HELP, "close", "") },
  // A stand has no business sending visitors off to GitHub.
  ...(location.search.includes("kiosk") ? [] : [{ label: "report a problem", run: () => void window.open("https://github.com/WillJRoper/SimStudio/issues/new/choose", "_blank", "noopener") }]),
  { label: `${theme === "dark" ? "light" : "dark"} theme`, rule: true, run: toggleTheme },
]);
