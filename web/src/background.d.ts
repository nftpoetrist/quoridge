import type { Side } from './chains.ts';
/** The network each half of the page stands for. The first call sets the colors at once, later ones let them change softly. */
export function paintSides(left: Side, right: Side): void;
