/**
 * Small line drawings for the things that can be painted and shown.
 */

/** The inside of each drawing, as SVG markup on a 24 by 24 grid. */
const GLYPHS: Record<string, string> = {
  // Drifting wisps.
  gas: '<path d="M3 8c3-3 6 3 9 0s6-3 9 0M3 13c3-3 6 3 9 0s6-3 9 0M3 18c3-3 6 3 9 0s6-3 9 0"/>',
  // A four-pointed star with a small companion.
  stars: '<path d="M10 4l1.8 5.2L17 11l-5.2 1.8L10 18l-1.8-5.2L3 11l5.2-1.8zM18.5 15l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z"/>',
  // A halo that is felt, not seen: a dotted ring round a faint core.
  "dark matter": '<circle cx="12" cy="12" r="8.5" stroke-dasharray="1.5 3"/><circle cx="12" cy="12" r="4" stroke-dasharray="1.5 2.5"/><circle cx="12" cy="12" r="0.8" fill="currentColor"/>',
  // A dark disc inside its glowing ring.
  "black hole": '<circle cx="12" cy="12" r="4" fill="currentColor"/><ellipse cx="12" cy="12" rx="9.5" ry="3.5"/>',
};

/**
 * The drawing for a material or layer, as SVG markup that takes the text colour.
 *
 * @param name The material or layer to draw.
 *
 * @returns The markup (an empty drawing for a name with no glyph).
 */
export const glyph = (name: string) => `<svg class="glyph" viewBox="0 0 24 24" aria-hidden="true">${GLYPHS[name] ?? ""}</svg>`;
