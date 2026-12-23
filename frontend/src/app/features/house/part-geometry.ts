import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import type { Part } from './house.model';
import { metricBox } from './metric-uv';

/** A part's shape, centred on its box (half-width, height, half-depth). */
export function partGeometry(part: Part, hw: number, h: number, hd: number): THREE.BufferGeometry {
	switch (part.shape) {
		case 'cylinder':
			return new THREE.CylinderGeometry(hw, hw, hd * 2, around(hw)).rotateX(Math.PI / 2);
		case 'dome':
			// The upper half of a unit sphere, stretched to the box, its base at the box's foot.
			return new THREE.SphereGeometry(
				1,
				around(Math.max(hw, hd)),
				12,
				0,
				Math.PI * 2,
				0,
				Math.PI / 2,
			)
				.scale(hw, h, hd)
				.translate(0, -h / 2, 0);
		case 'folds':
			return folds(hw * 2, h, hd * 2);
		case 'fronds':
			return fronds(hw * 2, h, hd * 2);
		case 'arch':
			return arch(hw * 2, h, hd * 2, part.rise);
		case 'roll':
			return new THREE.CylinderGeometry(1, 1, hw * 2, around(Math.max(h / 2, hd)))
				.rotateZ(Math.PI / 2)
				.scale(1, h / 2, hd);
		case 'bowl':
			// The lower half of a unit sphere, stretched to the box, its flat top at the box's top.
			return new THREE.SphereGeometry(
				1,
				around(Math.max(hw, hd)),
				8,
				0,
				Math.PI * 2,
				Math.PI / 2,
				Math.PI / 2,
			)
				.scale(hw, h, hd)
				.translate(0, h / 2, 0);
		case 'disc':
			return new THREE.CylinderGeometry(1, 1, h, around(Math.max(hw, hd))).scale(hw, 1, hd);
		case 'cushion': {
			// Rounded as soft upholstery is: a third of its thinnest side, at most 6 cm.
			const r = Math.min(0.06, Math.min(hw * 2, h, hd * 2) / 3);
			return new RoundedBoxGeometry(hw * 2, h, hd * 2, 2, r);
		}
		case 'ring': {
			const tube = hd;
			return new THREE.TorusGeometry(Math.max(hw - tube, tube), tube, 16, 48).scale(
				1,
				h / (hw * 2),
				1,
			);
		}
		case 'loft': {
			if (!part.sections || part.sections.length < 2)
				throw new Error(`part ${part.id} is a loft without sections`);
			return loft(part.sections, hw, h, hd);
		}
		case 'extrude': {
			if (!part.outline || part.outline.length < 3)
				throw new Error(`part ${part.id} is an extrude without an outline`);
			// Drawn in the side's plane (depth, height), swept along its width, then turned
			// so the depth runs to the front (+z) and the sweep across x.
			const shape = new THREE.Shape(
				part.outline.map(([u, v]) => new THREE.Vector2((u - 0.5) * hd * 2, (v - 0.5) * h)),
			);
			return new THREE.ExtrudeGeometry(shape, { depth: hw * 2, bevelEnabled: false })
				.rotateY(-Math.PI / 2)
				.translate(hw, 0, 0);
		}
		case 'lathe': {
			if (!part.profile || part.profile.length < 2)
				throw new Error(`part ${part.id} is a lathe without a profile`);
			const pts = part.profile.map(([r, y]) => new THREE.Vector2(r, y - 0.5));
			// About the vertical, or lying: its length along the box's x or z.
			if (part.axis === 'x')
				return new THREE.LatheGeometry(pts, around(Math.max(h / 2, hd)))
					.rotateZ(-Math.PI / 2)
					.scale(hw * 2, h / 2, hd);
			if (part.axis === 'z')
				return new THREE.LatheGeometry(pts, around(Math.max(hw, h / 2)))
					.rotateX(Math.PI / 2)
					.scale(hw, h / 2, hd * 2);
			return byLength(
				new THREE.LatheGeometry(pts, around(Math.max(hw, hd))),
				part.profile,
				hw,
				h,
			).scale(hw, h, hd);
		}
		default:
			return metricBox(hw * 2, h, hd * 2);
	}
}

/** Metres a round shape's side may stand off its true circle, at most. */
const SAG = 0.0005;

/** Sides for a round shape of this radius: as few as keep each side within SAG of
 *  the true circle, which is what shows, up close, as a facet; finer is invisible,
 *  and each side is vertices the phone draws and the bake lights. A multiple of 4,
 *  so two parts of near radii that meet (a speaker's body and its cap) get the
 *  same, their rims meeting edge to edge; 8 for a button, 64 at most. */
function around(radius: number): number {
	const sides = radius > SAG ? Math.PI / Math.acos(1 - SAG / radius) : 0;
	return Math.max(8, Math.min(64, Math.ceil(sides / 4) * 4));
}

/** A lathe's UVs along its profile by length (three's are by point), so a picture
 *  (`MaterialSpec.image`) wraps it evenly: v is the share of the profile's length
 *  from its first point, the radius in `hw`s and the height in `h`s. */
function byLength(
	geom: THREE.LatheGeometry,
	profile: [number, number][],
	hw: number,
	h: number,
): THREE.LatheGeometry {
	const along = [0];
	for (let j = 1; j < profile.length; j++)
		along.push(
			along[j - 1] +
				Math.hypot(
					(profile[j][0] - profile[j - 1][0]) * hw,
					(profile[j][1] - profile[j - 1][1]) * h,
				),
		);
	const total = along[along.length - 1] || 1;
	const uv = geom.getAttribute('uv');
	for (let i = 0; i < uv.count; i++) uv.setY(i, along[i % profile.length] / total);
	return geom;
}

/** `geom`, centred in a box (half-width `hw`, height `h`, half-depth `hd`), cut along
 *  `plane` ([a, b, c, d] over the point's shares of the box): unindexed, the
 *  triangles where a·u + b·v + c·w >= d in group 0, the rest in group 1. Each
 *  triangle the plane crosses is cut at it, every attribute taken along the edge. */
export function split(
	geom: THREE.BufferGeometry,
	[a, b, c, d]: [number, number, number, number],
	hw: number,
	h: number,
	hd: number,
): THREE.BufferGeometry {
	const g = geom.index ? geom.toNonIndexed() : geom;
	const names = Object.keys(g.attributes);
	const attrs = names.map((n) => g.getAttribute(n));
	const pos = g.getAttribute('position');
	const side = (i: number) =>
		a * (pos.getX(i) / (2 * hw) + 0.5) +
		b * (pos.getY(i) / h + 0.5) +
		c * (pos.getZ(i) / (2 * hd) + 0.5) -
		d;
	// A corner: every attribute's values, and which side it is on.
	interface Corner {
		v: number[][];
		s: number;
	}
	const corner = (i: number): Corner => ({
		v: attrs.map((at) => Array.from({ length: at.itemSize }, (_, k) => at.getComponent(i, k))),
		s: side(i),
	});
	const between = (p: Corner, q: Corner): Corner => {
		const t = p.s / (p.s - q.s);
		return { v: p.v.map((x, n) => x.map((y, k) => y + (q.v[n][k] - y) * t)), s: 0 };
	};
	const out: [number[][][], number[][][]] = [[], []];
	for (let i = 0; i < pos.count; i += 3) {
		const tri = [corner(i), corner(i + 1), corner(i + 2)];
		// Each side's polygon (Sutherland–Hodgman against the plane), as a fan.
		for (const [k, keep] of [
			[0, (x: Corner) => x.s >= 0],
			[1, (x: Corner) => x.s < 0],
		] as const) {
			const poly: Corner[] = [];
			tri.forEach((p, j) => {
				const q = tri[(j + 1) % 3];
				if (keep(p)) poly.push(p);
				if (keep(p) !== keep(q)) poly.push(between(p, q));
			});
			for (let j = 1; j + 1 < poly.length; j++) out[k].push(poly[0].v, poly[j].v, poly[j + 1].v);
		}
	}
	const res = new THREE.BufferGeometry();
	names.forEach((n, ai) => {
		const size = attrs[ai].itemSize;
		const data = [...out[0], ...out[1]].flatMap((corner) => corner[ai]);
		res.setAttribute(n, new THREE.Float32BufferAttribute(data, size));
	});
	// A normal taken along an edge is shorter than one.
	const normal = res.getAttribute('normal');
	const v = new THREE.Vector3();
	for (let i = 0; i < normal.count; i++) {
		v.fromBufferAttribute(normal, i).normalize();
		normal.setXYZ(i, v.x, v.y, v.z);
	}
	res.addGroup(0, out[0].length, 0);
	res.addGroup(out[0].length, out[1].length, 1);
	if (g !== geom) g.dispose();
	geom.dispose();
	return res;
}

/** Ovals along x, [along, centre, half-height, half-depth] as shares of the box
 *  (half-width `hw`, height `h` from its middle, half-depth `hd`), skinned ring to
 *  ring, each end closed by a fan unless it is a tip. Its UVs in metres: along x,
 *  and round each ring. */
function loft(
	sections: [number, number, number, number][],
	hw: number,
	h: number,
	hd: number,
): THREE.BufferGeometry {
	const rings = sections.map(([u, c, ry, rz]) => ({
		x: (u - 0.5) * hw * 2,
		y: (c - 0.5) * h,
		ry: ry * h,
		rz: rz * hd,
	}));
	const sides = around(Math.max(...rings.map((r) => Math.max(r.ry, r.rz))));
	const pos: number[] = [];
	const uv: number[] = [];
	const index: number[] = [];
	for (const r of rings) {
		const girth = Math.PI * (r.ry + r.rz);
		for (let k = 0; k <= sides; k++) {
			const a = (2 * Math.PI * k) / sides;
			pos.push(r.x, r.y - r.ry * Math.cos(a), r.rz * Math.sin(a));
			uv.push(r.x, (girth * k) / sides);
		}
	}
	const at = (i: number, k: number) => i * (sides + 1) + k;
	for (let i = 0; i + 1 < rings.length; i++)
		for (let k = 0; k < sides; k++)
			index.push(
				at(i, k),
				at(i + 1, k),
				at(i + 1, k + 1),
				at(i, k),
				at(i + 1, k + 1),
				at(i, k + 1),
			);
	// Each end that is not a tip closed by a fan from its middle.
	for (const [i, out] of [
		[0, -1],
		[rings.length - 1, 1],
	] as const) {
		const r = rings[i];
		if (Math.max(r.ry, r.rz) < 1e-9) continue;
		const mid = pos.length / 3;
		pos.push(r.x, r.y, 0);
		uv.push(r.x, 0);
		for (let k = 0; k < sides; k++)
			index.push(...(out < 0 ? [mid, at(i, k), at(i, k + 1)] : [mid, at(i, k + 1), at(i, k)]));
	}
	const geom = new THREE.BufferGeometry();
	geom.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
	geom.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
	geom.setIndex(index);
	geom.computeVertexNormals();
	// A tip's ring is one point, in triangles of no area: it faces along the loft.
	const normal = geom.getAttribute('normal');
	for (const [i, out] of [
		[0, -1],
		[rings.length - 1, 1],
	] as const) {
		if (Math.max(rings[i].ry, rings[i].rz) >= 1e-9) continue;
		for (let k = 0; k <= sides; k++) normal.setXYZ(at(i, k), out, 0, 0);
	}
	return geom;
}

/** A slab `w` wide, `h` tall and `d` deep whose top arches `rise` above its
 *  shoulders (a half circle across its width when absent), centred. */
function arch(w: number, h: number, d: number, rise = w / 2): THREE.BufferGeometry {
	const half = w / 2;
	const up = Math.min(rise, h);
	// The circle through both shoulders and the crown.
	const r = (up * up + half * half) / (2 * up);
	const shoulder = h / 2 - up;
	const centre = shoulder - (r - up);
	const a = Math.atan2(shoulder - centre, half);
	const outline = new THREE.Shape();
	outline.moveTo(-half, -h / 2);
	outline.lineTo(half, -h / 2);
	outline.lineTo(half, shoulder);
	outline.absarc(0, centre, r, a, Math.PI - a, false);
	outline.lineTo(-half, -h / 2);
	return new THREE.ExtrudeGeometry(outline, {
		depth: d,
		bevelEnabled: false,
		curveSegments: 32,
	}).translate(0, 0, -d / 2);
}

/** Pleats a curtain bunches into: one about every FOLD_PITCH metres across. */
const FOLD_PITCH = 0.055;

/** A sheet `w` wide and `h` tall, rippled `d` deep across its width, centred. */
function folds(w: number, h: number, d: number): THREE.BufferGeometry {
	const n = Math.max(1, Math.round(w / FOLD_PITCH));
	const steps = n * 12;
	const pos: number[] = [];
	for (let i = 0; i <= steps; i++) {
		const x = -w / 2 + (w * i) / steps;
		const z = (d / 2) * Math.sin((2 * Math.PI * n * i) / steps);
		pos.push(x, -h / 2, z, x, h / 2, z);
	}
	const index: number[] = [];
	for (let i = 0; i < steps; i++) {
		const [a, b, c, e] = [2 * i, 2 * i + 1, 2 * i + 2, 2 * i + 3];
		index.push(a, c, b, b, c, e);
	}
	const geom = new THREE.BufferGeometry();
	geom.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
	geom.setIndex(index);
	geom.computeVertexNormals();
	return geom;
}

const FROND_LEAVES = 34;

/** Metres across a crown's stem. */
const FROND_STEM = 0.025;

const FROND_STEPS = 6;

/** A crown of long leaves, as a dracaena's: from one point they spread round by the
 *  golden angle, the inner ones upright, the outer ones lower and drooping at their
 *  tips, each a strip widest at its middle; scaled to fill the box, on a stem from
 *  the box's foot to that point. */
function fronds(w: number, h: number, d: number): THREE.BufferGeometry {
	const pos: number[] = [];
	for (let k = 0; k < FROND_LEAVES; k++) {
		const phi = k * 2.39996;
		const f = k / (FROND_LEAVES - 1);
		const rise = ((80 - 70 * f) * Math.PI) / 180;
		const length = 0.6 + 0.4 * f;
		const droop = 0.25 + 0.6 * f;
		const [dx, dz] = [Math.cos(phi), Math.sin(phi)];
		// A point at its foot and at its tip, where it has no width: two edges there
		// would meet in triangles of no area, which have no facing.
		for (let i = 0; i <= FROND_STEPS; i++) {
			const t = i / FROND_STEPS;
			const out = length * t * Math.cos(rise);
			const y = length * t * Math.sin(rise) - droop * length * t * t;
			const half = 0.07 * length * Math.pow(Math.sin(Math.PI * t), 0.8);
			pos.push(out * dx + half * dz, y, out * dz - half * dx);
			if (i > 0 && i < FROND_STEPS) pos.push(out * dx - half * dz, y, out * dz + half * dx);
		}
	}
	const xs = pos.filter((_, i) => i % 3 === 0);
	const ys = pos.filter((_, i) => i % 3 === 1);
	const zs = pos.filter((_, i) => i % 3 === 2);
	const [sx, sz] = [Math.max(...xs.map(Math.abs)), Math.max(...zs.map(Math.abs))];
	const [y0, y1] = [Math.min(...ys), Math.max(...ys)];
	for (let i = 0; i < pos.length; i += 3) {
		pos[i] = (pos[i] / sx) * (w / 2);
		pos[i + 1] = ((pos[i + 1] - y0) / (y1 - y0) - 0.5) * h;
		pos[i + 2] = (pos[i + 2] / sz) * (d / 2);
	}
	const index: number[] = [];
	// A leaf's vertices: its foot, then a left and a right at each step between, then
	// its tip.
	const row = 2 * FROND_STEPS;
	for (let k = 0; k < FROND_LEAVES; k++) {
		const foot = k * row;
		const tip = foot + row - 1;
		const left = (i: number) => foot + 2 * i - 1;
		index.push(foot, left(1), left(1) + 1);
		for (let i = 1; i < FROND_STEPS - 1; i++) {
			const a = left(i);
			index.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
		}
		index.push(left(FROND_STEPS - 1), tip, left(FROND_STEPS - 1) + 1);
	}
	// The stem: two crossed strips up to where the leaves spread.
	const top = (-y0 / (y1 - y0) - 0.5) * h;
	const r = FROND_STEM / 2;
	for (const [ax, az] of [
		[r, 0],
		[0, r],
	]) {
		const a = pos.length / 3;
		pos.push(-ax, -h / 2, -az, ax, -h / 2, az, -ax, top, -az, ax, top, az);
		index.push(a, a + 1, a + 2, a + 2, a + 1, a + 3);
	}
	const geom = new THREE.BufferGeometry();
	geom.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
	geom.setIndex(index);
	geom.computeVertexNormals();
	return geom;
}
