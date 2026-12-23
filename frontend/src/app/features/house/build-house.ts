import * as THREE from 'three';
import { partsOf, pieceId, solidsOf } from './assembly';
import type { JointState } from './assembly';
import type { Furniture, HouseScene, Part } from './house.model';
import { MaterialLibrary, named, partMaterial } from './materials';
import { partGeometry, split } from './part-geometry';
import { addPassage, addRoomShell } from './room-shell';
import { nearestRoom, passages, wells } from './scene-geometry';
import { shellKind } from './shell-mesh';
import { skirtingPlan } from './skirting';
import { solidTag, tagSolid } from './solid-tag';
import type { SolidTag } from './solid-tag';
import type { Stage } from './stage';

/**
 * The house's meshes, as drawn: every room's shell and windows, the passages
 * between rooms, and every piece as its parts, in place. Each mesh says which room
 * it is in (`userData.room`, the room whose reflections it takes) and what it is
 * (`solidTag`).
 */
export function buildHouse(
	stage: Stage,
	scene: HouseScene,
	mats: MaterialLibrary,
	physical: boolean,
	night: boolean,
): void {
	const tag = (from: number, room: string | undefined, solid: (o: THREE.Object3D) => SolidTag) => {
		const shared = scene.rooms.find((r) => r.name === room)?.reflections ?? room;
		for (const o of stage.scene.children.slice(from)) {
			o.userData['room'] = shared;
			// Lights are not solids.
			if (o instanceof THREE.Mesh) tagSolid(o, solid(o));
		}
	};
	const plan = skirtingPlan(scene);
	const holes = wells(scene);
	for (const r of scene.rooms) {
		const from = stage.scene.children.length;
		addRoomShell(stage, mats, scene, r, physical, night, plan, holes);
		// Drawn from its floor up; stood on its storey.
		for (const o of stage.scene.children.slice(from)) o.position.y += r.floor ?? 0;
		tag(from, r.name, (o) => ({ kind: shellKind(o), room: r.name }));
	}
	for (const p of passages(scene)) {
		const from = stage.scene.children.length;
		addPassage(stage, mats, scene, p);
		tag(from, p.room.name, () => ({ kind: 'passage', room: p.room.name }));
	}
	// Each piece as its parts, closed; a piece without parts is its box. A lamp's
	// meshes say which it is (`userData.lamp`), and its glowing part's that they glow.
	const lamps = new Map((scene.lights ?? []).map((l) => [l.piece, l]));
	for (const f of scene.furniture) {
		const room = nearestRoom(scene.rooms, f.cx, f.cz, f.y0 ?? 0);
		const lamp = lamps.get(pieceId(f));
		lamps.delete(pieceId(f));
		let glows = false;
		for (const mesh of pieceMeshes(stage, scene, f, mats)) {
			const from = stage.scene.children.length;
			stage.scene.add(mesh);
			if (night && materialOf(f, mesh) === LAMP_MATERIAL) addLampLight(stage, mesh);
			const part = solidTag(mesh);
			if (part?.kind !== 'part') throw new Error('`pieceMeshes` made a mesh without its part');
			if (f.movable) mesh.userData['movable'] = pieceId(f);
			if (lamp) {
				mesh.userData['lamp'] = lamp.id;
				mesh.userData['glows'] = part.part === lamp.glows;
				glows ||= part.part === lamp.glows;
			}
			tag(from, room, () => ({ ...part, room }));
		}
		if (lamp && !glows)
			throw new Error(`the light ${lamp.id}: ${pieceId(f)} has no part ${lamp.glows}`);
	}
	for (const l of lamps.values()) throw new Error(`the light ${l.id}: no piece ${l.piece}`);
}

/** What a piece's part mesh is made of, by its scene key (`pieceMeshes` keeps it). */
function materialOf(f: Furniture, mesh: THREE.Mesh): string | undefined {
	const key: unknown = mesh.userData['material'];
	return typeof key === 'string' ? key : f.material;
}

/** A box's faces as three's BoxGeometry orders its groups: +x, -x, +y, -y, +z, -z. */
const BOX_FACES = ['right', 'left', 'top', 'bottom', 'front', 'back'] as const;

/**
 * A piece's parts as drawn, in place, with its joints at `state` (closed where it
 * says nothing): each mesh a part, named for the physics (`solidTag`), and what
 * moves says on which joint (`userData.moves`, `piece/part`). `buildHouse`
 * draws them closed; the physics sweeps a door or drawer through its travel by
 * drawing its parts along it.
 */
export function pieceMeshes(
	stage: Stage,
	scene: HouseScene,
	f: Furniture,
	mats: MaterialLibrary,
	state: JointState = {},
): THREE.Mesh[] {
	const parts = partsOf(f);
	return solidsOf(f, state).map((sol, k) => {
		const part = parts[k];
		const [hw, h, hd] = [sol.hw, sol.y1 - sol.y0, sol.hd];
		const spec = partMaterial(scene, f, part);
		// A picture goes on a box's front (+z, the fifth of its faces, the others plain),
		// or round a lathe (`byLength`).
		const onBox = spec.image !== undefined && part.shape === undefined;
		if (spec.image && ((!onBox && part.shape !== 'lathe') || part.split))
			throw new Error(`${pieceId(f)}/${part.id}: a picture goes on a box's front or round a lathe`);
		const shape = onBox ? new THREE.BoxGeometry(hw * 2, h, hd * 2) : partGeometry(part, hw, h, hd);
		const geom = stage.own(part.split ? split(shape, part.split.plane, hw, h, hd) : shape);
		// A sheet has two faces to see; a solid shows only its outside.
		const sheet = part.shape === 'folds' || part.shape === 'fronds';
		const side = sheet ? THREE.DoubleSide : THREE.FrontSide;
		const material = mats.get(spec, side);
		const plain = onBox ? mats.get({ ...spec, image: undefined }, side) : material;
		const mesh = new THREE.Mesh(
			geom,
			onBox
				? BOX_FACES.map((face) => (face === (spec.imageFace ?? 'front') ? material : plain))
				: part.split
					? [material, mats.get(named(scene, part.split.material), side)]
					: material,
		);
		mesh.position.set(sol.x, (sol.y0 + sol.y1) / 2, sol.z);
		mesh.rotation.y = sol.yaw;
		mesh.castShadow = mesh.receiveShadow = true;
		mesh.userData['material'] = part.material ?? f.material;
		const joint = movedBy(parts, part);
		if (joint) mesh.userData['moves'] = `${sol.piece}/${joint}`;
		tagSolid(mesh, { kind: 'part', piece: sol.piece, part: sol.part, sheet, soft: !!f.soft });
		return mesh;
	});
}

/** The nearest part, this one or one it is fixed to, that moves on a joint. */
function movedBy(parts: Part[], part: Part): string | undefined {
	for (let p: Part | undefined = part; p; p = parts.find((q) => q.id === p?.parent))
		if (p.joint) return p.id;
	return undefined;
}

/** The material of the glass a ceiling light shines through, at night. */
const LAMP_MATERIAL = 'lamp-shade';

/** A lit bulb behind frosted glass, warm white (2700 K, linear): the brightness is
 *  the exposure's to set, as a camera does, so any unit serves. */
const LAMP: [number, number, number] = [1, 0.4, 0.095];

const LAMP_RADIANCE = 100;

/** A lit lamp's glass as the light it sends out: an even emitter on each face of
 *  its box but the top (it is flush with the ceiling), facing out, so a path tracer
 *  can aim at it as at a frosted pane. */
function addLampLight(view: Stage, glass: THREE.Mesh): void {
	glass.updateMatrixWorld(true);
	const box = new THREE.Box3().setFromObject(glass);
	const [c, size] = [box.getCenter(new THREE.Vector3()), box.getSize(new THREE.Vector3())];
	const colour = new THREE.Color(...LAMP);
	const out = 0.002;
	const bottom = new THREE.RectAreaLight(colour, LAMP_RADIANCE, size.x, size.z);
	bottom.position.set(c.x, box.min.y - out, c.z);
	bottom.rotation.x = -Math.PI / 2; // facing straight down
	view.scene.add(bottom);
	for (const [dx, dz] of [
		[1, 0],
		[-1, 0],
		[0, 1],
		[0, -1],
	] as const) {
		const across = dx ? size.z : size.x;
		const side = new THREE.RectAreaLight(colour, LAMP_RADIANCE, across, size.y);
		const x = c.x + dx * (size.x / 2 + out);
		const z = c.z + dz * (size.z / 2 + out);
		side.position.set(x, c.y, z);
		side.lookAt(x + dx, c.y, z + dz);
		view.scene.add(side);
	}
}
