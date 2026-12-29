# Methods

What SimStudio solves, how, and where it stops being trustworthy. Everything is two-dimensional and runs in single precision on the GPU.

## Gas

The Euler equations for an ideal gas on a uniform grid of square cells (512 along the longer side; 256 on a phone), finite volume, unsplit.

- **Scheme:** MUSCL-Hancock, second order in space and time. Slopes are taken in the primitive variables with the monotonised central limiter, then a half-step predictor, then a Riemann flux at each face.
- **Riemann solver:** HLLC. Beside a shock (fractional pressure jump above 0.5) it falls back to HLL, which damps the ripples HLLC grows along grid-aligned shocks.
- **Cliffs:** where a neighbour is more than 8 times denser or at 8 times the pressure, the cell drops to first order so slopes cannot overshoot to negative density.
- **Floors:** density 1e-6 and pressure 1e-8 in solver units. A cell emptied to the floor restarts at rest.
- **Equation of state:** adiabatic index 5/3 by default (`stiffness` in the physics panel).
- **Time step:** one global step from the Courant condition, factor 0.4, on the fastest signal speed of gas and particles.

`src/shaders/gas_step.wgsl`, `gas_speed.wgsl`, `gas_clock.wgsl`.

## Gravity

Self-gravity of gas and particles together, from one Poisson solve on the gas grid.

- **Two dimensions:** the potential of a point mass is logarithmic and its pull falls as 1/r, not 1/r². Orbital speed around a lone mass is the same at every distance. Collapse, orbits and tides behave qualitatively as in three dimensions; rates and profiles differ.
- **Source:** gas density plus particle mass, spread onto the grid by cloud-in-cell.
- **Solver:** geometric multigrid, 5 levels, red-black Gauss-Seidel smoothing, the coarsest level solved by 16 over-relaxed sweeps. Two cycles a step, starting from the last potential; ten when gravity is first switched on.
- **Boundaries:** periodic when the box wraps both ways (the mean density is taken off the source). Otherwise isolated, with the potential on the edge set to that of the total mass at its centre of mass.
- **Coupling:** the gas takes gravity as a kick, half from the previous step and half from this one. Particles are kicked the same way with the gradient interpolated by the cloud-in-cell weights, then drift.
- **Resolution:** forces are smoothed at the scale of a cell. There is no other softening.

`src/sim/gravity.ts`, `src/shaders/multigrid.wgsl`, `gravity_source.wgsl`, `particles.wgsl`.

## Particles

Stars, dark matter and black holes are particles (up to 1,048,576). Stars and dark matter feel only gravity. Edges wrap, bounce or remove them as the edge is set.

## Cooling

Heat is lost at a rate proportional to density squared times the square root of temperature, integrated exactly over the step, down to a floor temperature. There is no heating term and no dependence on composition.

## Star formation

A cell makes a star when its gas is above the density threshold, converging, and too cold to support itself across 4 cells (a Jeans criterion for a sheet). Stars form by chance, at a rate that turns the chosen share of the gas into stars per free-fall time. A star takes at most the set mass or half the gas in its cell. Needs gravity.

## Feedback

New stars give back a set energy per unit mass over a set time; black holes give back a set energy per unit mass swallowed. Each can go in as heat, as an outward push, or half as each. Of energy given as a push, 10% becomes motion and the rest is taken as radiated away. Gas is not heated past a ceiling temperature (20 in solver units), which keeps the time step from collapsing; energy above the ceiling in thin gas is dropped.

## Black holes

Sink particles. Gas within the reach (at most 3 cells) falls in at the orbital rate at that reach, reduced for hot gas in the manner of Bondi accretion, and scaled by `appetite`. Mass and momentum are conserved. Two black holes merge when their reaches touch; this is looked for a few times a second, so a fast flyby can be missed.

## Units

The solver works in scaled units: gravity and gas dynamics are scale-free, so a scale only sets how lengths, masses and times read. A scale is a box width in parsecs and a mass unit in solar masses; times follow from Newton's constant. Temperatures assume a mean particle mass of 0.6 proton masses. `src/units.ts`.

## Checks

Opening the page with `?check` on the address runs these on the GPU and prints each against its limit (`src/sim/check.ts`):

| Check | Measures | Limit |
|---|---|---|
| Shock tube, along x and along y | mean density error against the exact Riemann solution | 0.01 |
| Shear layer | relative mass change over 300 steps | 1e-5 |
| Density wave | error in the periodic potential over its amplitude | 0.01 |
| Isolated blob | error in the potential drop from r = 0.1 to 0.3 | 0.01 |
| Cold star cluster | energy change over kinetic energy gained in collapse | 0.05 |
| Star formation | relative mass change of gas plus stars | 1e-4 |

## Known limits

- Two dimensions throughout.
- Single precision: conservation holds to about 1e-8 per run of a few hundred steps, not to machine double precision.
- A box that wraps one way only uses the isolated edge potential on its other two edges, ignoring its own copies along the wrapped direction.
- The isolated edge potential uses the total mass only, with no higher moments.
- The readout that says whether gravity is winning in a region is a rough virial estimate, as if the region were round and alone.
- Selections that cross a periodic edge are measured on their near side only in the readouts.
- A file opened on a screen of a different size is refitted cell by nearest cell, so mass is only roughly kept.
- Colour maps are interpolated linearly between stops and so differ slightly from their matplotlib namesakes.
