import { describe, expect, it } from 'vitest';

import { DepthOrder } from './fitted-order';

/** The same numbers each run. */
function random(seed: number): () => number {
	let s = seed;
	return () => {
		s = (s * 1664525 + 1013904223) % 4294967296;
		return s / 4294967296;
	};
}

describe('DepthOrder', () => {
	it('draws the farthest first, along the way the eye looks', () => {
		// Four along x, the eye at the origin looking along +x: the farthest is x = 4.
		const places = new Float32Array([2, 0, 0, 4, 0, 0, 1, 0, 0, 3, 0, 0]);
		const order = new DepthOrder(places);
		expect(Array.from(order.from([0, 0, 0], [1, 0, 0]))).toEqual([1, 3, 0, 2]);
		// Looking the other way, the order is the other way round.
		expect(Array.from(order.from([0, 0, 0], [-1, 0, 0]))).toEqual([2, 0, 3, 1]);
		// The eye's place moves every depth alike and changes nothing.
		expect(Array.from(order.from([10, 5, -3], [1, 0, 0]))).toEqual([1, 3, 0, 2]);
	});

	it('orders every Gaussian once, each no nearer than the one after by a step', () => {
		const next = random(11);
		const count = 5000;
		const places = Float32Array.from({ length: 3 * count }, () => 8 * next() - 4);
		const eye = [0.3, 1.6, -0.2] as const;
		const look = [0.6, -0.1, 0.79] as const;
		const order = new DepthOrder(places).from(eye, look);
		expect(new Set(order).size).toBe(count);
		const depth = (i: number) =>
			(places[3 * i] - eye[0]) * look[0] +
			(places[3 * i + 1] - eye[1]) * look[1] +
			(places[3 * i + 2] - eye[2]) * look[2];
		const depths = Array.from(order, depth);
		const step = (Math.max(...depths) - Math.min(...depths)) / 65535;
		for (let k = 1; k < count; k++) expect(depths[k]).toBeLessThanOrEqual(depths[k - 1] + step);
	});

	it("keeps the file's order among Gaussians at one depth, and sorts none as none", () => {
		// All in the plane the eye looks square at: one depth.
		const places = new Float32Array([0, 1, 5, 2, 0, 5, -1, 3, 5]);
		expect(Array.from(new DepthOrder(places).from([0, 0, 0], [0, 0, 1]))).toEqual([0, 1, 2]);
		expect(new DepthOrder(new Float32Array(0)).from([0, 0, 0], [0, 0, 1]).length).toBe(0);
	});
});
