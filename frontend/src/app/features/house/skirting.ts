import * as THREE from 'three';
import type { HouseScene, Room } from './house.model';
import {
	inwardNormals,
	mitre,
	passages,
	roomPerimeter,
	roomSkirting,
	segments,
} from './scene-geometry';
import type { WallSeg } from './scene-geometry';
import type { Stage } from './stage';

/** Where every room's skirting runs and ends, and round which passages' sides it
 *  goes on: what a room's boards need to know of each other's, and of the sides'. */
export interface SkirtingPlan {
	/** Each room's runs, by wall (`roomSkirting`). */
	runs: Map<Room, [number, number][][]>;
	/** Each open passage's sides: a board from `a` (in `room`) to `b` (in `other`),
	 *  facing `into` the opening. */
	reveals: {
		room: Room;
		other: Room;
		a: [number, number];
		b: [number, number];
		into: [number, number];
	}[];
	/** The side whose board meets a room's board ending at `p`: its facing; else none. */
	reveal(p: [number, number]): [number, number] | undefined;
	/** The wall's inward normal of `room`'s board ending at `p`; none if no board does. */
	board(room: Room, p: [number, number]): [number, number] | undefined;
}

export function skirtingPlan(scene: HouseScene): SkirtingPlan {
	const near = (p: [number, number], q: [number, number]) =>
		Math.hypot(p[0] - q[0], p[1] - q[1]) < 1e-6;
	const runs = new Map(scene.rooms.map((r) => [r, roomSkirting(scene, r)]));
	const ends = scene.rooms.flatMap((r) => {
		const pts = roomPerimeter(r);
		const into = inwardNormals(pts);
		return segments(pts).flatMap((s, i) => {
			const len = Math.hypot(s.bx - s.ax, s.bz - s.az);
			return (runs.get(r)?.[i] ?? []).flatMap((run) =>
				run.map((a) => ({
					room: r,
					p: [s.ax + ((s.bx - s.ax) * a) / len, s.az + ((s.bz - s.az) * a) / len] as [
						number,
						number,
					],
					normal: into[i],
				})),
			);
		});
	});
	const reveals = passages(scene)
		.filter((p) => p.skirtingRound)
		.flatMap((p) =>
			p.jambs.map(([a, b], k) => {
				const into: [number, number] = k === 0 ? p.into : [-p.into[0], -p.into[1]];
				return {
					room: p.room,
					other: p.other,
					a: [a[0], a[2]] as [number, number],
					b: [b[0], b[2]] as [number, number],
					into,
				};
			}),
		);
	return {
		runs,
		reveals,
		reveal: (p) => reveals.find((r) => near(r.a, p) || near(r.b, p))?.into,
		board: (room, p) => ends.find((e) => e.room === room && near(e.p, p))?.normal,
	};
}

/** One run of skirting, `a0` to `a1` along the wall: a board `height` tall and
 *  `depth` out from it. Where another board meets it (`meets`, at its start and end:
 *  that board's wall's inward normal) its end is mitred to that one's, as a moulding
 *  is cut; anywhere else (a doorway) it ends square, closed. */
export function skirting(
	view: Stage,
	s: WallSeg,
	len: number,
	a0: number,
	a1: number,
	inward: [number, number],
	k: { height: number; depth: number },
	mat: THREE.Material,
	[before, after]: [[number, number] | undefined, [number, number] | undefined],
): THREE.Mesh {
	const [dx, dz] = [(s.bx - s.ax) / len, (s.bz - s.az) / len];
	const atWall = (a: number) => ({ x: s.ax + dx * a, z: s.az + dz * a });
	// The board's two ends, `u` out from the wall.
	const start = (u: number) =>
		before
			? mitre(atWall(a0), inward, before, u)
			: { x: atWall(a0).x + inward[0] * u, z: atWall(a0).z + inward[1] * u };
	const end = (u: number) =>
		after
			? mitre(atWall(a1), inward, after, u)
			: { x: atWall(a1).x + inward[0] * u, z: atWall(a1).z + inward[1] * u };
	const pos: number[] = [];
	const uv: number[] = [];
	const v3 = (p: { x: number; z: number }, y: number) => new THREE.Vector3(p.x, y, p.z);
	// A quad, wound to face `want`: two triangles.
	const quad = (q: THREE.Vector3[], want: THREE.Vector3) => {
		const n = new THREE.Vector3()
			.subVectors(q[1], q[0])
			.cross(new THREE.Vector3().subVectors(q[2], q[0]));
		const order = n.dot(want) >= 0 ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2];
		for (const i of order) {
			pos.push(q[i].x, q[i].y, q[i].z);
			uv.push(q[i].x + q[i].z, q[i].y);
		}
	};
	const out = new THREE.Vector3(inward[0], 0, inward[1]);
	const [h, d] = [k.height, k.depth];
	quad([v3(start(d), 0), v3(end(d), 0), v3(end(d), h), v3(start(d), h)], out);
	quad(
		[v3(start(0), h), v3(end(0), h), v3(end(d), h), v3(start(d), h)],
		new THREE.Vector3(0, 1, 0),
	);
	const along = new THREE.Vector3(dx, 0, dz);
	if (!before)
		quad(
			[v3(start(0), 0), v3(start(d), 0), v3(start(d), h), v3(start(0), h)],
			along.clone().negate(),
		);
	if (!after) quad([v3(end(0), 0), v3(end(d), 0), v3(end(d), h), v3(end(0), h)], along);
	const geom = view.own(new THREE.BufferGeometry());
	geom.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
	geom.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
	geom.computeVertexNormals();
	const mesh = new THREE.Mesh(geom, mat);
	mesh.castShadow = mesh.receiveShadow = true;
	return mesh;
}
