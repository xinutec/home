import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import type { Furniture, HouseScene } from './house.model';
import { MaterialLibrary } from './materials';
import { metricBox } from './metric-uv';
import { pieceMeshes } from './build-house';

/** Each face's [u, v] extent, in BoxGeometry's face order (+x, -x, +y, -y, +z, -z). */
function spans(w: number, h: number, d: number): [number, number][] {
	const uv = metricBox(w, h, d).getAttribute('uv');
	return [0, 1, 2, 3, 4, 5].map((face) => {
		const us = [0, 1, 2, 3].map((k) => uv.getX(face * 4 + k));
		const vs = [0, 1, 2, 3].map((k) => uv.getY(face * 4 + k));
		return [Math.max(...us) - Math.min(...us), Math.max(...vs) - Math.min(...vs)];
	});
}

describe('metricBox', () => {
	it('runs the grain (u) along each face’s longer side, in metres', () => {
		// A tall unit: up its front and sides, along its top.
		const [px, , py, , pz] = spans(0.6, 2.1, 0.5);
		expect(px[0]).toBeCloseTo(2.1);
		expect(px[1]).toBeCloseTo(0.5);
		expect(pz[0]).toBeCloseTo(2.1);
		expect(py[0]).toBeCloseTo(0.6);
		// A long shelf keeps it along its length.
		const [, , top, , front] = spans(1.3, 0.02, 0.3);
		expect(front[0]).toBeCloseTo(1.3);
		expect(top[0]).toBeCloseTo(1.3);
	});
});

describe('a lathe lying down', () => {
	/** A cone, widest at its profile's bottom, filling a 0.3 × 0.1 × 0.2 box, along `axis`. */
	function cone(axis: 'x' | 'z'): THREE.BufferGeometry {
		const stage = { scene: new THREE.Scene(), own: <T>(r: T) => r };
		const f: Furniture = {
			id: 'cone',
			cx: 0,
			cz: 0,
			w: 0.3,
			d: 0.2,
			h: 0.1,
			parts: [
				{
					id: 'body',
					size: [0.3, 0.1, 0.2],
					at: [0, 0.05, 0],
					shape: 'lathe',
					axis,
					profile: [
						[0, 0],
						[1, 0],
						[0, 1],
					],
				},
			],
		};
		const scene: HouseScene = { height: 2.4, rooms: [], furniture: [f] };
		const [mesh] = pieceMeshes(stage, scene, f, new MaterialLibrary(stage.own, false));
		return mesh.geometry;
	}
	/** The extent of the vertices within `eps` of the box's - end along `axis`, across it. */
	const across = (g: THREE.BufferGeometry, along: 0 | 2, eps: number) => {
		const p = g.getAttribute('position');
		const min = Math.min(...Array.from({ length: p.count }, (_, i) => p.getComponent(i, along)));
		const ys = Array.from({ length: p.count }, (_, i) => i)
			.filter((i) => p.getComponent(i, along) < min + eps)
			.map((i) => p.getY(i));
		return Math.max(...ys) - Math.min(...ys);
	};

	it('fills its box, its profile running along the axis from its - end', () => {
		for (const axis of ['x', 'z'] as const) {
			const g = cone(axis);
			g.computeBoundingBox();
			// Round as a polygon of many sides is: to within a few millimetres.
			const size = g.boundingBox?.getSize(new THREE.Vector3()).toArray() ?? [];
			[0.3, 0.1, 0.2].forEach((v, i) => expect(Math.abs(size[i] - v)).toBeLessThan(0.003));
			// The wide end is at the - end: across it there, the box's full height.
			expect(across(g, axis === 'x' ? 0 : 2, 1e-6)).toBeCloseTo(0.1, 3);
		}
	});
});

describe('an extrude', () => {
	it('sweeps its side outline across its width, its front to the box’s front', () => {
		const stage = { scene: new THREE.Scene(), own: <T>(r: T) => r };
		// A wedge, tall at its back: [back to front, bottom to top].
		const f: Furniture = {
			id: 'wedge',
			cx: 0,
			cz: 0,
			w: 0.3,
			d: 0.2,
			h: 0.1,
			parts: [
				{
					id: 'body',
					size: [0.3, 0.1, 0.2],
					at: [0, 0.05, 0],
					shape: 'extrude',
					outline: [
						[0, 0],
						[1, 0],
						[0, 1],
					],
				},
			],
		};
		const scene: HouseScene = { height: 2.4, rooms: [], furniture: [f] };
		const [mesh] = pieceMeshes(stage, scene, f, new MaterialLibrary(stage.own, false));
		const g = mesh.geometry;
		g.computeBoundingBox();
		const size = g.boundingBox?.getSize(new THREE.Vector3()).toArray() ?? [];
		[0.3, 0.1, 0.2].forEach((v, i) => expect(size[i]).toBeCloseTo(v, 6));
		// Its top is at its back.
		const p = g.getAttribute('position');
		const top = Array.from({ length: p.count }, (_, i) => i).filter((i) => p.getY(i) > 0.05 - 1e-6);
		expect(top.every((i) => Math.abs(p.getZ(i) + 0.1) < 1e-6)).toBe(true);
	});
});

describe('a loft', () => {
	it('skins its sections into a surface facing out, ends closed', () => {
		const stage = { scene: new THREE.Scene(), own: <T>(r: T) => r };
		// A blunt end, a sinking middle, a tip: [along, centre, half-height, half-depth].
		const f: Furniture = {
			id: 'fish',
			cx: 0,
			cz: 0,
			w: 0.3,
			d: 0.1,
			h: 0.1,
			parts: [
				{
					id: 'body',
					size: [0.3, 0.1, 0.1],
					at: [0, 0.05, 0],
					shape: 'loft',
					sections: [
						[0, 0.5, 0.5, 1],
						[0.5, 0.4, 0.4, 0.8],
						[1, 0.2, 0, 0],
					],
				},
			],
		};
		const scene: HouseScene = { height: 2.4, rooms: [], furniture: [f] };
		const [mesh] = pieceMeshes(stage, scene, f, new MaterialLibrary(stage.own, false));
		const g = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry;
		g.computeBoundingBox();
		const size = g.boundingBox?.getSize(new THREE.Vector3()).toArray() ?? [];
		[0.3, 0.1, 0.1].forEach((v, i) => expect(Math.abs(size[i] - v)).toBeLessThan(0.003));
		// Every face faces away from the axis it is skinned round, or out of its end.
		const p = g.getAttribute('position');
		const [a, b, c] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
		let inward = 0;
		for (let i = 0; i < p.count; i += 3) {
			a.fromBufferAttribute(p, i);
			b.fromBufferAttribute(p, i + 1);
			c.fromBufferAttribute(p, i + 2);
			const n = new THREE.Triangle(a, b, c).getNormal(new THREE.Vector3());
			const mid = a.clone().add(b).add(c).divideScalar(3);
			// Out from the centre of the box's middle: the loft is convex enough for that.
			if (n.dot(mid.sub(new THREE.Vector3(-0.05, 0, 0))) < 0) inward++;
		}
		expect(inward).toBe(0);
	});
});

describe('a part split by a plane', () => {
	it('keeps its whole surface, each side in its own material, cut at the plane', () => {
		const stage = { scene: new THREE.Scene(), own: <T>(r: T) => r };
		const scene: HouseScene = {
			height: 2.4,
			rooms: [],
			furniture: [],
			materials: { white: { color: '#ffffff' } },
		};
		const part = {
			id: 'body',
			size: [0.2, 0.1, 0.1] as [number, number, number],
			at: [0, 0.05, 0] as [number, number, number],
		};
		const area = (g: THREE.BufferGeometry, from: number, count: number) => {
			const p = g.getAttribute('position');
			const [a, b, c] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
			let sum = 0;
			for (let i = from; i < from + count; i += 3) {
				a.fromBufferAttribute(p, i);
				b.fromBufferAttribute(p, i + 1);
				c.fromBufferAttribute(p, i + 2);
				sum += new THREE.Triangle(a, b, c).getArea();
			}
			return sum;
		};
		const mesh = (f: Furniture) =>
			pieceMeshes(stage, scene, f, new MaterialLibrary(stage.own, false))[0];
		const plain = mesh({ id: 'a', cx: 0, cz: 0, w: 0.2, d: 0.1, h: 0.1, parts: [part] });
		// Below a slanted plane, u + v < 0.8, in white.
		const cut = mesh({
			id: 'b',
			cx: 0,
			cz: 0,
			w: 0.2,
			d: 0.1,
			h: 0.1,
			parts: [{ ...part, split: { plane: [1, 1, 0, 0.8], material: 'white' } }],
		});
		const whole = area(
			plain.geometry.index ? plain.geometry.toNonIndexed() : plain.geometry,
			0,
			36,
		);
		const [over, under] = cut.geometry.groups;
		expect(
			area(cut.geometry, over.start, over.count) + area(cut.geometry, under.start, under.count),
		).toBeCloseTo(whole, 9);
		expect(Array.isArray(cut.material) && cut.material.length).toBe(2);
		// Every corner on its own side of the plane, or on it.
		const p = cut.geometry.getAttribute('position');
		const side = (i: number) => p.getX(i) / 0.2 + 0.5 + p.getY(i) / 0.1 + 0.5 - 0.8;
		for (let i = over.start; i < over.start + over.count; i++)
			expect(side(i)).toBeGreaterThan(-1e-6);
		for (let i = under.start; i < under.start + under.count; i++)
			expect(side(i)).toBeLessThan(1e-6);
	});
});
