import * as THREE from 'three';
import type { FittedRoom } from './fitted-file';
import { EYE } from './walk';
import type { Footing } from './walk';

/** Metres the walker is kept from the room's walls. A fitted room is soft blobs a
 *  few centimetres wide: with the eye nearer a wall than this, they are a smear. */
export const WALL_MARGIN = 0.3;
/** Metres the walker may be from the nearest place a photo was taken. */
export const STAND_REACH = 0.4;

/**
 * What the walker of a fitted room walks in. A fitted room is Gaussians, with
 * nothing to walk into, and is only as good as the photos saw it. So the walker is
 * kept:
 *
 * - in the room's outline, `margin` from each wall, sliding along it: past the
 *   walls there is nothing to see;
 * - within `reach` of where a photo was taken: there the room was seen from, and
 *   there the floor was free to stand on, which a table's middle is not;
 * - with its eye at the height the photos were taken from: its floor is that far
 *   under the walk's standing eye.
 *
 * Each of the first two holds from when the walker is first inside it: one that
 * starts outside (an eye placed by the URL) walks freely until it comes in. A room
 * without an outline (under three corners), or without the photos' places, is not
 * kept in by what it lacks.
 */
export class FittedFooting implements Footing {
	private readonly corners: { x: number; z: number }[] = [];
	private readonly stands: { x: number; z: number }[] = [];
	/** 1 where the room is on an edge's left, walking the corners in order; else -1. */
	private readonly side: number;
	private readonly floor: number;

	/** `outline` and `stands`: x and z of each corner, in order round the room, and
	 *  of each place a photo was taken from; `eye`: the height they were taken at. */
	constructor(
		outline: ArrayLike<number>,
		stands: ArrayLike<number>,
		eye = EYE,
		private readonly margin = WALL_MARGIN,
		private readonly reach = STAND_REACH,
	) {
		for (let i = 0; i + 1 < outline.length; i += 2)
			this.corners.push({ x: outline[i], z: outline[i + 1] });
		for (let i = 0; i + 1 < stands.length; i += 2)
			this.stands.push({ x: stands[i], z: stands[i + 1] });
		let twice = 0;
		this.edges((a, b) => (twice += a.x * b.z - b.x * a.z));
		this.side = twice >= 0 ? 1 : -1;
		this.floor = eye - EYE;
	}

	ground(): number {
		return this.floor;
	}

	walk(feet: THREE.Vector3, dx: number, dz: number): THREE.Vector3 {
		const to = new THREE.Vector3(feet.x + dx, feet.y, feet.z + dz);
		const walled = this.corners.length >= 3 && this.inside(feet.x, feet.z);
		const led = this.stands.length > 0 && this.reached(feet.x, feet.z);
		// Into a photo's reach, then off the walls, which may take it out of reach
		// again where a photo was taken by a wall: again until the walls move it no more.
		for (let pass = 0; pass < 4; pass++) {
			if (led) this.toStand(to);
			if (!walled || this.offWalls(to) === 0) break;
		}
		// Out of either all the same (through a wall by a step longer than the
		// margin, or cornered between a wall and the reach's edge): the step is not
		// taken.
		const kept = (!walled || this.inside(to.x, to.z)) && (!led || this.reached(to.x, to.z));
		return kept ? to : feet.clone();
	}

	/** Whether [x, z] is in the outline. */
	inside(x: number, z: number): boolean {
		let within = false;
		this.edges((a, b) => {
			if (a.z > z !== b.z > z && x < a.x + ((z - a.z) / (b.z - a.z)) * (b.x - a.x))
				within = !within;
		});
		return within;
	}

	/** Whether [x, z] is within reach of where a photo was taken. */
	reached(x: number, z: number): boolean {
		// A hair over, so a walker put on the edge of a reach is in it.
		return this.stands.some((s) => Math.hypot(x - s.x, z - s.z) <= this.reach + 1e-6);
	}

	/** The place a photo was taken from nearest [x, z], of those the walker may
	 *  stand at (in the outline, off its walls); none if there is none. */
	stand(x: number, z: number): { x: number; z: number } | undefined {
		let best: { x: number; z: number } | undefined;
		let nearest = Infinity;
		for (const s of this.stands) {
			if (this.corners.length >= 3 && !(this.inside(s.x, s.z) && this.offWalls({ ...s }) === 0))
				continue;
			const d = Math.hypot(x - s.x, z - s.z);
			if (d < nearest) [best, nearest] = [s, d];
		}
		return best;
	}

	/** Moves `to` off each wall it is nearer than the margin: straight off the wall
	 *  along it, away from a corner at one. Again while any moved it, as a corner's
	 *  two walls do. How many times it was moved. */
	private offWalls(to: { x: number; z: number }): number {
		let moves = 0;
		for (let pass = 0; pass < 4; pass++) {
			let moved = false;
			this.edges((a, b) => {
				const [ex, ez] = [b.x - a.x, b.z - a.z];
				const length = Math.hypot(ex, ez);
				if (length < 1e-9) return;
				const along = ((to.x - a.x) * ex + (to.z - a.z) * ez) / (length * length);
				const t = Math.min(1, Math.max(0, along));
				const [vx, vz] = [to.x - (a.x + t * ex), to.z - (a.z + t * ez)];
				const d = Math.hypot(vx, vz);
				if (d >= this.margin - 1e-9) return;
				moved = true;
				if (along > 0 && along < 1) {
					// How far into the room from the wall's line: under zero, through it.
					const [nx, nz] = [(-ez / length) * this.side, (ex / length) * this.side];
					const into = (to.x - a.x) * nx + (to.z - a.z) * nz;
					to.x += (this.margin - into) * nx;
					to.z += (this.margin - into) * nz;
				} else if (d > 1e-9) {
					to.x += ((this.margin - d) * vx) / d;
					to.z += ((this.margin - d) * vz) / d;
				}
			});
			if (!moved) break;
			moves++;
		}
		return moves;
	}

	/** Moves `to`, where it is out of every photo's reach, back to the edge of the
	 *  nearest one's: the walker slides round it. */
	private toStand(to: { x: number; z: number }): void {
		let nearest = Infinity;
		let from = this.stands[0];
		for (const s of this.stands) {
			const d = Math.hypot(to.x - s.x, to.z - s.z);
			if (d < nearest) [from, nearest] = [s, d];
		}
		if (nearest <= this.reach) return;
		to.x = from.x + ((to.x - from.x) * this.reach) / nearest;
		to.z = from.z + ((to.z - from.z) * this.reach) / nearest;
	}

	/** Each wall: a corner and the next, the last with the first. */
	private edges(f: (a: { x: number; z: number }, b: { x: number; z: number }) => void): void {
		const n = this.corners.length;
		for (let i = 0; i < n; i++) f(this.corners[i], this.corners[(i + 1) % n]);
	}
}

/** Metres the first place may be from the photos' middle and still look the way
 *  most of them look. */
const AT_THE_MIDDLE = 0.3;

/**
 * Where the walk of a fitted room starts, and the way it looks (a direction): at
 * the place a photo was taken from nearest the middle of them all, at their
 * height. The middle itself can be where nobody stood: photos taken walking round
 * a table have theirs in the table. From a place away from the middle the walker
 * looks at the middle, across what the photographer walked round; at it, the way
 * most photos look. A room without the photos' places starts at their middle.
 */
export function firstView(
	room: Pick<FittedRoom, 'eye' | 'look'>,
	footing: FittedFooting,
): { eye: [number, number, number]; look: [number, number, number] } {
	const [mx, my, mz] = room.eye;
	const at = footing.stand(mx, mz) ?? { x: mx, z: mz };
	const away = Math.hypot(mx - at.x, mz - at.z);
	return {
		eye: [at.x, my, at.z],
		look: away > AT_THE_MIDDLE ? [(mx - at.x) / away, 0, (mz - at.z) / away] : room.look,
	};
}
