import * as THREE from 'three';
import type { Surfaces } from './edits';
import { walkerWorld } from './footing';
import type { WalkerWorld } from './footing';
import type { HouseScene } from './house.model';
import { mergeStatic } from './merge';
import { roomPerimeter } from './scene-geometry';
import { oneSided } from './sides';
import { unwrap } from './unwrap';
import type { Atlas, Layout } from './unwrap';

/** The everyday view's fixed room, merged, and where each surface's light is in
 *  the lightmap (its geometries' `uv1`). */
export interface Lit {
	meshes: THREE.Mesh[];
	/** The doors and drawers, merged, each saying its joint (`userData.moves`): lit
	 *  from the probes, as what is picked up is; not in the lightmap. */
	moving: THREE.Mesh[];
	/** Each room's box, floor to ceiling, by name: its meshes carry `userData.room`. */
	extents: Map<string, THREE.Box3>;
	atlas: Atlas;
	/** What can be picked up, as drawn, apart from `meshes`: no lightmap, no bake. */
	movables: THREE.Mesh[];
	/** What the walker walks among (`walkerWorld`). */
	walls: WalkerWorld;
}

/** The lightmap's resolution, metres a pixel: fine enough for the shadow line where
 *  a shelf meets a wall. */
const LIGHTMAP_TEXEL = 0.02;

/**
 * The house built into `stage` (`buildHouse`) made the room the lightmap lights:
 * drawn one-sided, merged into a few dozen meshes, laid out in its atlas (keeping
 * `layout`'s charts, the last bake's). What a bake is checked against
 * (`roomChecksum`): built so by the page, and by the check that the committed bake
 * still fits the scene.
 */
export function litRoom(
	stage: { scene: THREE.Scene; own: <T extends { dispose(): void }>(r: T) => T },
	scene: HouseScene,
	layout?: Layout,
): Lit {
	oneSided(stage.scene, (g) => stage.own(g));
	// Before merging: merged, a mesh no longer says what it is.
	const walls = walkerWorld(stage.scene.children);
	const merged = mergeStatic(stage.scene, (g) => stage.own(g));
	// The doors and drawers apart: lit from the probes, they are not in the lightmap.
	// Each its own materials, which the lightmap's are not (`applyLightmap`).
	const meshes = merged.filter((m) => m.userData['moves'] === undefined);
	const moving = merged.filter((m) => m.userData['moves'] !== undefined);
	for (const m of moving)
		m.material = Array.isArray(m.material)
			? m.material.map((x) => stage.own(x.clone()))
			: stage.own(m.material.clone());
	return {
		meshes,
		moving,
		walls,
		movables: stage.scene.children.filter(
			(o): o is THREE.Mesh => o instanceof THREE.Mesh && o.userData['movable'] !== undefined,
		),
		extents: roomExtents(scene),
		atlas: unwrap(
			meshes.map((m) => m.geometry),
			LIGHTMAP_TEXEL,
			layout,
			meshes.map(madeOf),
		),
	};
}

/** What a mesh is made of, as the bake sees it: its colour, roughness, how much
 *  light it lets through, and how many sides it shows. Changed, its charts are new. */
function madeOf(m: THREE.Mesh): string {
	const mat = m.material;
	if (Array.isArray(mat)) return 'many';
	const std = mat instanceof THREE.MeshStandardMaterial ? mat : undefined;
	const through = mat instanceof THREE.MeshPhysicalMaterial ? mat.transmission : 0;
	return [std?.color.getHexString() ?? '-', std?.roughness ?? '-', through, mat.side].join('|');
}

/** The surfaces the bake's light meets, where they stand: the lightmap's, and the
 *  doors and drawers, which stand in the light though they are not in the lightmap.
 *  Each triangle, and a hash of what it is made of (`madeOf`) and the colour it
 *  bounces: a picture is drawn on white, and bounces its mean. */
export function surfacesOf(lit: Pick<Lit, 'meshes' | 'moving'>): Surfaces {
	const tris: number[] = [];
	const salts: number[] = [];
	for (const m of [...lit.meshes, ...lit.moving]) {
		m.updateMatrixWorld();
		const p = m.geometry.getAttribute('position').clone().applyMatrix4(m.matrixWorld);
		let h = 0x811c9dc5;
		for (const c of `${madeOf(m)}|${bounced(m)}`) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
		for (let i = 0; i < p.count; i++) tris.push(p.getX(i), p.getY(i), p.getZ(i));
		for (let t = 0; t < p.count / 3; t++) salts.push(h >>> 0);
	}
	return { tris: Float32Array.from(tris), salts: Uint32Array.from(salts) };
}

/** The colour a mesh bounces light in, as `MaterialLibrary` keeps it. */
function bounced(m: THREE.Mesh): string {
	const albedo: unknown = Array.isArray(m.material) ? undefined : m.material.userData['albedo'];
	return albedo instanceof THREE.Color ? albedo.getHexString() : '-';
}

/** Each room's box, by its outline's bounds, floor to ceiling: its reflections are
 *  seen from its middle and projected onto it. */
function roomExtents(scene: HouseScene): Map<string, THREE.Box3> {
	const out = new Map<string, THREE.Box3>();
	for (const r of scene.rooms) {
		const pts = roomPerimeter(r);
		if (!r.name || pts.length === 0) continue;
		const floor = r.floor ?? 0;
		const box = new THREE.Box3();
		for (const p of pts) {
			box.expandByPoint(new THREE.Vector3(p.x, floor, p.z));
			box.expandByPoint(new THREE.Vector3(p.x, floor + scene.height, p.z));
		}
		out.set(r.name, box);
	}
	return out;
}
