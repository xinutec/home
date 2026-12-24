import { describe, expect, it } from 'vitest';
import * as THREE from 'three';

import { FittedFooting, STAND_REACH, WALL_MARGIN, firstView } from './fitted-footing';
import { EYE } from './walk';

/** Walks in a straight line in 5 cm steps, a frame each; where it ends. */
function walk(f: FittedFooting, from: [number, number], to: [number, number]): [number, number] {
	let feet = new THREE.Vector3(from[0], f.ground(), from[1]);
	const steps = Math.ceil(Math.hypot(to[0] - from[0], to[1] - from[1]) / 0.05);
	for (let k = 0; k < steps; k++)
		feet = f.walk(feet, (to[0] - from[0]) / steps, (to[1] - from[1]) / steps);
	return [feet.x, feet.z];
}

/** A room 4 m along x and 3 m along z, a corner at the origin. */
const ROOM = [0, 0, 4, 0, 4, 3, 0, 3];
/** That room with its far corner (x and z over 2) walled off: an L. */
const ELL = [0, 0, 4, 0, 4, 2, 2, 2, 2, 3, 0, 3];
const M = WALL_MARGIN;

describe('FittedFooting in the outline', () => {
	it('walks freely in the room, and stops the margin short of a wall', () => {
		const f = new FittedFooting(ROOM, []);
		const [x, z] = walk(f, [1, 1], [3, 2]);
		expect(x).toBeCloseTo(3, 6);
		expect(z).toBeCloseTo(2, 6);
		const [wx, wz] = walk(f, [2, 1.5], [6, 1.5]);
		expect(wx).toBeCloseTo(4 - M, 6);
		expect(wz).toBeCloseTo(1.5, 6);
	});

	it('slides along a wall it is walked into at a slant', () => {
		const [x, z] = walk(new FittedFooting(ROOM, []), [2, 1], [5, 2]);
		expect(x).toBeCloseTo(4 - M, 6);
		expect(z).toBeCloseTo(2, 2);
	});

	it('stops in a corner the margin from both its walls', () => {
		const [x, z] = walk(new FittedFooting(ROOM, []), [2, 1.5], [6, 5.5]);
		expect(x).toBeCloseTo(4 - M, 6);
		expect(z).toBeCloseTo(3 - M, 6);
	});

	it('is the same whichever way round the corners go', () => {
		const back = [0, 3, 4, 3, 4, 0, 0, 0];
		const [x, z] = walk(new FittedFooting(back, []), [2, 1.5], [6, 5.5]);
		expect(x).toBeCloseTo(4 - M, 6);
		expect(z).toBeCloseTo(3 - M, 6);
	});

	it('goes round a corner that points into the room, never nearer it than the margin', () => {
		const f = new FittedFooting(ELL, []);
		// From the long arm towards the short one, straight through the corner at (2, 2).
		let feet = new THREE.Vector3(3.5, 0, 1);
		let nearest = Infinity;
		for (let k = 0; k < 120; k++) {
			feet = f.walk(feet, -0.03, 0.025);
			nearest = Math.min(nearest, Math.hypot(feet.x - 2, feet.z - 2));
			expect(f.inside(feet.x, feet.z)).toBe(true);
		}
		expect(nearest).toBeGreaterThanOrEqual(M - 1e-6);
		// It came round into the short arm, and is kept from its walls there.
		expect(feet.x).toBeCloseTo(M, 6);
		expect(feet.z).toBeCloseTo(3 - M, 6);
	});

	it('lets a walker that starts outside walk in, and keeps it in from then', () => {
		const f = new FittedFooting(ROOM, []);
		// Through the wall at x = 0 as if it were not there, then the margin off it at once.
		const [x, z] = walk(f, [-1, 1.5], [2, 1.5]);
		expect(f.inside(x, z)).toBe(true);
		expect(x).toBeGreaterThan(1.9);
		expect(z).toBeCloseTo(1.5, 6);
		const [bx] = walk(f, [2, 1.5], [-3, 1.5]);
		expect(bx).toBeCloseTo(M, 6);
	});

	it('does not go through a wall from right against it', () => {
		const f = new FittedFooting(ROOM, []);
		// Nearer the wall than the margin, as an eye placed by the URL can be. A step
		// just through it is turned back to the margin; one far through is not taken.
		const near = f.walk(new THREE.Vector3(3.98, 0, 1.5), 0.1, 0);
		expect(near.x).toBeCloseTo(4 - M, 6);
		const far = f.walk(new THREE.Vector3(3.98, 0, 1.5), 0.5, 0);
		expect(far.x).toBeCloseTo(3.98, 6);
		// Away from the wall it walks as anywhere.
		expect(f.walk(new THREE.Vector3(3.98, 0, 1.5), -0.3, 0).x).toBeCloseTo(3.68, 6);
	});

	it('walks freely where the room has no outline', () => {
		const [x, z] = walk(new FittedFooting([], []), [0, 0], [30, -20]);
		expect(x).toBeCloseTo(30, 6);
		expect(z).toBeCloseTo(-20, 6);
	});
});

describe('FittedFooting among the places photos were taken from', () => {
	/** Photos taken every 20 cm along z = 1.5, from x = 1 to x = 3. */
	const LINE = Array.from({ length: 11 }, (_, i) => [1 + 0.2 * i, 1.5]).flat();

	it('walks along where the photos were taken, and no further from them than their reach', () => {
		const f = new FittedFooting(ROOM, LINE);
		const [x, z] = walk(f, [1, 1.5], [3, 1.5]);
		expect(x).toBeCloseTo(3, 6);
		expect(z).toBeCloseTo(1.5, 6);
		// Sideways from the line: as far as a photo's reach.
		const [, sz] = walk(f, [2, 1.5], [2, 3]);
		expect(sz).toBeCloseTo(1.5 + STAND_REACH, 3);
		// On past its end: the last photo's reach.
		const [ex] = walk(f, [2.8, 1.5], [5, 1.5]);
		expect(ex).toBeCloseTo(3 + STAND_REACH, 6);
	});

	it("slides along the edge of the photos' reach when walked out of it at a slant", () => {
		const f = new FittedFooting(ROOM, LINE);
		// Along the line and away from it at once: stopped going away, not going along.
		const [x, z] = walk(f, [1.2, 1.5], [3.2, 2.9]);
		expect(x).toBeGreaterThan(2.9);
		expect(z).toBeLessThanOrEqual(1.5 + STAND_REACH + 1e-6);
		expect(z).toBeGreaterThan(1.5 + 0.8 * STAND_REACH);
	});

	it('goes round what the photographer went round: no photo, no standing there', () => {
		// Photos from a ring a metre across, round a table at (2, 1.5).
		const ring = Array.from({ length: 24 }, (_, i) => [
			2 + Math.cos((i * Math.PI) / 12),
			1.5 + Math.sin((i * Math.PI) / 12),
		]).flat();
		const f = new FittedFooting([-1, -1.5, 5, -1.5, 5, 4.5, -1, 4.5], ring);
		// Straight at the table's middle from the ring: stopped where the reach ends.
		const [x, z] = walk(f, [1, 1.5], [2, 1.5]);
		expect(Math.hypot(x - 2, z - 1.5)).toBeGreaterThan(1 - STAND_REACH - 0.02);
		// Round the ring to its other side: every step is taken within reach of a photo.
		let feet = new THREE.Vector3(1, 0, 1.5);
		for (let k = 0; k < 200; k++) {
			const a = Math.PI - (k * Math.PI) / 200;
			const b = Math.PI - ((k + 1) * Math.PI) / 200;
			feet = f.walk(feet, Math.cos(b) - Math.cos(a), Math.sin(b) - Math.sin(a));
			expect(f.reached(feet.x, feet.z)).toBe(true);
		}
		expect(feet.x).toBeCloseTo(3, 1);
		expect(feet.z).toBeCloseTo(1.5, 1);
	});

	it('keeps the margin from a wall even where a photo was taken against it', () => {
		// One photo 5 cm from the wall at x = 4, others leading to it.
		const f = new FittedFooting(ROOM, [...LINE, 3.4, 1.5, 3.7, 1.5, 3.95, 1.5]);
		const [x, z] = walk(f, [2, 1.5], [6, 1.5]);
		expect(x).toBeCloseTo(4 - M, 6);
		expect(z).toBeCloseTo(1.5, 6);
	});

	it('lets a walker that starts out of reach of every photo walk to one, then keeps it', () => {
		const f = new FittedFooting(ROOM, LINE);
		const [x, z] = walk(f, [2, 2.6], [2, 1.5]);
		expect(x).toBeCloseTo(2, 6);
		expect(z).toBeCloseTo(1.5, 6);
		const [, bz] = walk(f, [2, 1.5], [2, 2.9]);
		expect(bz).toBeCloseTo(1.5 + STAND_REACH, 3);
	});

	it("stands with its eye at the photos' height", () => {
		// The walk's eye is `EYE` over its floor: photos from 1.39 m put the floor under 0.
		expect(new FittedFooting(ROOM, LINE, 1.39).ground()).toBeCloseTo(1.39 - EYE, 9);
		expect(new FittedFooting(ROOM, LINE).ground()).toBe(0);
		const f = new FittedFooting(ROOM, LINE, 1.39);
		expect(f.walk(new THREE.Vector3(2, f.ground(), 1.5), 0.1, 0).y).toBeCloseTo(1.39 - EYE, 9);
	});
});

describe('firstView', () => {
	const middle = {
		eye: [2, 1.5, 1.5] as [number, number, number],
		look: [0, 0, -1] as [number, number, number],
	};

	it('starts where a photo was taken, looking at the middle of them all across the room', () => {
		// Photos from round a table: their middle is in the table.
		const ring = Array.from({ length: 8 }, (_, i) => [
			2 + Math.cos((i * Math.PI) / 4),
			1.5 + 0.9 * Math.sin((i * Math.PI) / 4),
		]).flat();
		const view = firstView(middle, new FittedFooting([-1, -1.5, 5, -1.5, 5, 4.5, -1, 4.5], ring));
		// The nearest to the middle are the two at the ring's narrow sides, 0.9 m off.
		expect(view.eye[0]).toBeCloseTo(2, 6);
		expect(Math.abs(view.eye[2] - 1.5)).toBeCloseTo(0.9, 6);
		expect(view.eye[1]).toBe(1.5);
		expect(view.look[0]).toBeCloseTo(0, 6);
		expect(view.look[2]).toBeCloseTo(view.eye[2] > 1.5 ? -1 : 1, 6);
	});

	it('looks the way most photos look where one was taken at their middle', () => {
		const view = firstView(middle, new FittedFooting(ROOM, [2.1, 1.5, 3, 1.5]));
		expect(view.eye).toEqual([2.1, 1.5, 1.5]);
		expect(view.look).toEqual([0, 0, -1]);
	});

	it('does not start at a photo taken against a wall, or outside the room', () => {
		// The nearest to the middle is outside; the next is 10 cm from a wall.
		const stands = [2, -0.5, 2, 0.1, 3.2, 2.2];
		const view = firstView({ ...middle, eye: [2, 1.5, 0.2] }, new FittedFooting(ROOM, stands));
		expect(view.eye).toEqual([3.2, 1.5, 2.2]);
	});

	it("starts at the photos' middle in a room that does not say where they were taken", () => {
		const view = firstView(middle, new FittedFooting(ROOM, []));
		expect(view.eye).toEqual([2, 1.5, 1.5]);
		expect(view.look).toEqual([0, 0, -1]);
	});
});
