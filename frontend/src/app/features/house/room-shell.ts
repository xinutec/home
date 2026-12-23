import * as THREE from 'three';
import { addGlazing } from './glazing';
import type { HouseScene, Room } from './house.model';
import { MaterialLibrary, surfaceMaterial } from './materials';
import { scaleUv } from './metric-uv';
import {
	covingProfile,
	holds,
	inwardNormals,
	mitre,
	roomPerimeter,
	segments,
	wallPanels,
} from './scene-geometry';
import type { Passage, Pt, WallSeg, Well } from './scene-geometry';
import { facing, quadGeometry, shell } from './shell-mesh';
import { skirting } from './skirting';
import type { SkirtingPlan } from './skirting';
import type { Stage } from './stage';
import { withArea } from './triangles';

export function addRoomShell(
	view: Stage,
	mats: MaterialLibrary,
	scene: HouseScene,
	room: Room,
	physical: boolean,
	night: boolean,
	plan: SkirtingPlan,
	holes: Well[],
): void {
	const pts = roomPerimeter(room);
	const into = inwardNormals(pts);
	const wallMat = mats.get(surfaceMaterial(scene, room, 'walls'), THREE.DoubleSide);
	const covingMat = mats.get(surfaceMaterial(scene, room, 'ceiling'), THREE.DoubleSide);
	const skirtingMat = mats.get(surfaceMaterial(scene, room, 'skirting'));
	const segs = segments(pts);
	// The wall `by` walls on from wall i, round the outline, skipping any of no length.
	const real = segs.map((s) => Math.hypot(s.bx - s.ax, s.bz - s.az) > 1e-6);
	const step = (i: number, by: number) => {
		let j = i;
		do j = (j + by + segs.length) % segs.length;
		while (!real[j] && j !== i);
		return j;
	};
	const neighbours = (i: number): [[number, number], [number, number]] => [
		into[step(i, -1)],
		into[step(i, 1)],
	];
	// A run's end is mitred where the next wall's run comes to the same corner, or an
	// open passage's side does (its board runs on round it); else it is closed.
	const runs = plan.runs.get(room) ?? [];
	const meetsBefore = (i: number) => {
		const j = step(i, -1);
		const len = Math.hypot(segs[j].bx - segs[j].ax, segs[j].bz - segs[j].az);
		return runs[j].some(([, a1]) => a1 > len - 1e-6);
	};
	const meetsAfter = (i: number) => runs[step(i, 1)].some(([a0]) => a0 < 1e-6);
	segs.forEach((s, i) => {
		const len = Math.hypot(s.bx - s.ax, s.bz - s.az);
		if (len < 1e-6) return;
		const ops = (room.openings ?? []).filter((o) => o.wall === i);
		const inward = into[i];
		for (const p of wallPanels(len, ops, scene.height)) {
			view.scene.add(
				shell(facing(wallPanel(view, s, len, p.a0, p.a1, p.yb, p.yt, wallMat), inward), 'wall'),
			);
		}
		for (const o of ops)
			if (o.glazing) addGlazing(view, mats, scene, s, len, o, o.glazing, inward, physical, night);
		if (room.coving)
			view.scene.add(
				shell(
					facing(coving(view, s, inward, neighbours(i), scene.height, room.coving, covingMat), [
						inward[0],
						-1,
						inward[1],
					]),
					'coving',
				),
			);
		const [before, after] = neighbours(i);
		const along = (a: number): [number, number] => [
			s.ax + ((s.bx - s.ax) * a) / len,
			s.az + ((s.bz - s.az) * a) / len,
		];
		if (room.skirting)
			for (const [a0, a1] of runs[i])
				view.scene.add(
					shell(
						skirting(view, s, len, a0, a1, inward, room.skirting, skirtingMat, [
							a0 < 1e-6 && meetsBefore(i) ? before : plan.reveal(along(a0)),
							a1 > len - 1e-6 && meetsAfter(i) ? after : plan.reveal(along(a1)),
						]),
						'skirting',
					),
				);
	});
	// Round each open passage's sides that this room's surfaces take, a board on each,
	// meeting the rooms' boards on either side.
	for (const r of plan.reveals)
		if (r.room === room && room.skirting) {
			const len = Math.hypot(r.b[0] - r.a[0], r.b[1] - r.a[1]);
			const seg = { ax: r.a[0], az: r.a[1], bx: r.b[0], bz: r.b[1] };
			view.scene.add(
				shell(
					skirting(view, seg, len, 0, len, r.into, room.skirting, skirtingMat, [
						plan.board(r.room, r.a),
						plan.board(r.other, r.b),
					]),
					'skirting',
				),
			);
		}
	const floor = mats.get(surfaceMaterial(scene, room, 'floor'), THREE.DoubleSide);
	const ceiling = mats.get(surfaceMaterial(scene, room, 'ceiling'), THREE.DoubleSide);
	const cut = (by: (w: Well) => Room) => holes.filter((w) => by(w) === room).map((w) => w.outline);
	view.scene.add(
		shell(
			facing(
				flat(
					view,
					pts,
					0,
					floor,
					cut((w) => w.room),
				),
				[0, 1, 0],
			),
			'floor',
		),
	);
	view.scene.add(
		shell(
			facing(
				flat(
					view,
					pts,
					scene.height,
					ceiling,
					cut((w) => w.under),
				),
				[0, -1, 0],
			),
			'ceiling',
		),
	);
	// Round each stairwell in its floor, the floor's depth: from the ceiling under it up.
	for (const w of holes.filter((h) => h.room === room)) {
		const yb = (w.under.floor ?? 0) + scene.height - (room.floor ?? 0);
		const into = inwardNormals([...w.outline, w.outline[0]]);
		segments([...w.outline, w.outline[0]]).forEach((s, i) => {
			const len = Math.hypot(s.bx - s.ax, s.bz - s.az);
			view.scene.add(
				shell(facing(wallPanel(view, s, len, 0, len, yb, 0, wallMat), into[i]), 'wall'),
			);
		});
	}
}

/** The wall's thickness at a doorway: floor, soffit and jambs between the two
 *  rooms' openings. */
export function addPassage(
	view: Stage,
	mats: MaterialLibrary,
	scene: HouseScene,
	p: Passage,
): void {
	const wall = mats.get(surfaceMaterial(scene, p.room, 'walls'), THREE.DoubleSide);
	const floor = mats.get(surfaceMaterial(scene, p.room, 'floor'), THREE.DoubleSide);
	for (const [quad, mat] of [
		[p.floor, floor],
		[p.soffit, wall],
		...p.jambs.map((j) => [j, wall] as const),
	] as const) {
		const mesh = new THREE.Mesh(view.own(quadGeometry(quad)), mat);
		mesh.receiveShadow = true;
		mesh.castShadow = true;
		view.scene.add(mesh);
	}
}

/** A wall's coving: its profile swept along the wall's top, into the room. Strips
 *  meet at the corners by overlapping, which the eye does not see. */
function coving(
	view: Stage,
	s: WallSeg,
	inward: [number, number],
	[before, after]: [[number, number], [number, number]],
	height: number,
	c: { drop: number; depth: number },
	mat: THREE.Material,
): THREE.Mesh {
	const prof = covingProfile(c.drop, c.depth);
	const pos: number[] = [];
	// Each end cut to meet the next wall's coving, as a mitred moulding is.
	for (const [u, v] of prof) {
		const a = mitre({ x: s.ax, z: s.az }, inward, before, u);
		const b = mitre({ x: s.bx, z: s.bz }, inward, after, u);
		pos.push(a.x, height - v, a.z, b.x, height - v, b.z);
	}
	const index: number[] = [];
	for (let k = 0; k < prof.length - 1; k++) {
		const [a, b, c2, d] = [2 * k, 2 * k + 1, 2 * k + 2, 2 * k + 3];
		index.push(a, b, c2, b, d, c2);
	}
	const geom = view.own(new THREE.BufferGeometry());
	geom.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
	geom.setIndex(index);
	geom.computeVertexNormals();
	const mesh = new THREE.Mesh(geom, mat);
	mesh.castShadow = mesh.receiveShadow = true;
	return mesh;
}

/** One solid slab of a wall, with UVs in metres so a texture keeps its scale. */
function wallPanel(
	view: Stage,
	s: WallSeg,
	len: number,
	a0: number,
	a1: number,
	yb: number,
	yt: number,
	mat: THREE.Material,
): THREE.Mesh {
	const geom = view.own(new THREE.PlaneGeometry(a1 - a0, yt - yb));
	scaleUv(geom, a1 - a0, yt - yb);
	const dx = (s.bx - s.ax) / len;
	const dz = (s.bz - s.az) / len;
	const along = (a0 + a1) / 2;
	const mesh = new THREE.Mesh(geom, mat);
	mesh.position.set(s.ax + dx * along, (yb + yt) / 2, s.az + dz * along);
	mesh.rotation.y = -Math.atan2(s.bz - s.az, s.bx - s.ax);
	mesh.castShadow = mesh.receiveShadow = true;
	return mesh;
}

/** The room's outline as a horizontal surface at height `y`: its floor or ceiling,
 *  `holes` cut from it. ShapeGeometry's UVs are the outline's coordinates, so already
 *  in metres. */
function flat(
	view: Stage,
	pts: Pt[],
	y: number,
	mat: THREE.Material,
	holes: Pt[][] = [],
): THREE.Mesh {
	const at = (p: Pt) => new THREE.Vector2(p.x, p.z);
	// The outline closes on its first corner; the shape closes itself.
	const shape = new THREE.Shape(pts.slice(0, -1).map(at));
	const geom = view.own(
		withArea(new THREE.ShapeGeometry(holes.length === 0 ? shape : cutSquare(pts, holes))),
	);
	geom.rotateX(Math.PI / 2); // XY shape → XZ plane
	const mesh = new THREE.Mesh(geom, mat);
	mesh.position.y = y;
	mesh.receiveShadow = true;
	mesh.castShadow = y > 0; // the ceiling shades what is under it
	return mesh;
}

/**
 * The outline `pts` with `holes` cut from it, as rectangles: the grid every corner
 * of them makes, each cell of it in the outline and in no hole, a row's cells run
 * together. A triangulation takes a hole only inside its outline; a stairwell
 * against a room's walls meets it, and came out a wedge, floor over half its
 * stairs. Square corners only, as every room with a hole has.
 */
function cutSquare(pts: Pt[], holes: Pt[][]): THREE.Shape[] {
	for (const outline of [pts, ...holes])
		for (let i = 0; i < outline.length; i++) {
			const [a, b] = [outline[i], outline[(i + 1) % outline.length]];
			if (Math.abs(a.x - b.x) > 1e-6 && Math.abs(a.z - b.z) > 1e-6)
				throw new Error('a floor with a hole in it has a corner that is not square');
		}
	const sorted = (v: number[]) =>
		[...new Set(v.map((n) => Math.round(n * 1e6) / 1e6))].sort((a, b) => a - b);
	const all = [pts, ...holes].flat();
	const xs = sorted(all.map((p) => p.x));
	const zs = sorted(all.map((p) => p.z));
	const filled = (x: number, z: number) => holds(pts, x, z) && !holes.some((h) => holds(h, x, z));
	const out: THREE.Shape[] = [];
	for (let j = 0; j + 1 < zs.length; j++) {
		const [z0, z1] = [zs[j], zs[j + 1]];
		let from: number | undefined;
		for (let i = 0; i + 1 <= xs.length; i++) {
			const inside = i + 1 < xs.length && filled((xs[i] + xs[i + 1]) / 2, (z0 + z1) / 2);
			if (inside && from === undefined) from = xs[i];
			if (!inside && from !== undefined) {
				const x1 = xs[i];
				out.push(
					new THREE.Shape([
						new THREE.Vector2(from, z0),
						new THREE.Vector2(x1, z0),
						new THREE.Vector2(x1, z1),
						new THREE.Vector2(from, z1),
					]),
				);
				from = undefined;
			}
		}
	}
	return out;
}
