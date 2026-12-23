import * as THREE from 'three';
import { buildHouse } from './build-house';
import type { CameraQuery } from './camera';
import { walkerWorld } from './footing';
import type { HouseScene, Room } from './house.model';
import { litRoom } from './lit-room';
import type { Lit } from './lit-room';
import { MaterialLibrary } from './materials';
import { bounds, roomPerimeter } from './scene-geometry';
import type { ThreeView } from './three-view';
import type { Layout } from './unwrap';

/**
 * The house as seen from inside one room: opaque walls, floor and ceiling in
 * each room's materials, furniture in its own, a sun through the windows with
 * soft shadows, and the camera at the room's `view`.
 *
 * Every room is drawn, not only the one named: the bay and the dining room are
 * seen through their openings.
 */
export function buildInterior(
	view: ThreeView,
	scene: HouseScene,
	roomName: string,
	camera: CameraQuery = {},
	/** Light only from the world outside (the path-traced reference), not the approximations. */
	physical = false,
	/** The last bake's atlas layout, which every chart it has keeps (`unwrap`). */
	layout?: Layout,
): Lit | undefined {
	const room = scene.rooms.find((r) => r.name === roomName);
	if (!room) return undefined;
	const mats = new MaterialLibrary(
		<T extends { dispose(): void }>(r: T) => view.own(r),
		true,
		() => view.requestFrame(),
	);
	// Night, physically: no daylight; the ceiling lights' glass glows instead.
	buildHouse(view, scene, mats, physical, physical && !!camera.night);

	// The everyday view draws the fixed room one-sided, as a few dozen meshes, not
	// hundreds, laid out in a lightmap; the physical reference keeps every part as it is.
	const lit = physical ? undefined : litRoom(view, scene, layout);
	if (!physical) addLight(view);
	placeCamera(view, room, camera);
	return (
		lit ?? {
			meshes: [],
			movables: [],
			moving: [],
			walls: walkerWorld([]),
			extents: new Map(),
			atlas: {
				width: 0,
				height: 0,
				charts: 0,
				layout: new Map(),
				added: [],
				removed: [],
				fresh: [],
			},
		}
	);
}

/** A soft overcast sky, and a low sun from outside the bay casting soft shadows. */
function addLight(view: ThreeView): void {
	view.scene.add(new THREE.HemisphereLight(0xdfe8f0, 0x5a5550, 0.35));
	const sun = new THREE.DirectionalLight(0xfff1dc, 2.2);
	sun.position.set(9, 4.5, 2.6);
	sun.target.position.set(0, 0, 1.4);
	sun.castShadow = true;
	sun.shadow.mapSize.set(2048, 2048);
	const cam = sun.shadow.camera;
	cam.left = cam.bottom = -7;
	cam.right = cam.top = 7;
	cam.near = 1;
	cam.far = 25;
	sun.shadow.bias = -0.0004;
	sun.shadow.normalBias = 0.02;
	view.scene.add(sun, sun.target);
}

/** Standing where the room's `view` says, looking where it says; orbiting turns
 *  the head rather than swinging round a far point, so it stays in the room. */
function placeCamera(view: ThreeView, room: Room, asked: CameraQuery): void {
	const b = bounds(roomPerimeter(room));
	const eye = new THREE.Vector3(...(asked.eye ?? room.view?.eye ?? [b?.cx ?? 0, 1.55, b?.cz ?? 0]));
	const look = new THREE.Vector3(
		...(asked.look ?? room.view?.look ?? [b?.cx ?? 0, 1.2, (b?.cz ?? 0) - 1]),
	);
	const dir = look.clone().sub(eye).normalize();
	view.camera.fov = asked.fov ?? 60;
	view.camera.position.copy(eye);
	view.controls.target.copy(eye.clone().addScaledVector(dir, 0.6));
	view.controls.minDistance = 0.1;
	view.controls.maxDistance = 1.5;
	view.camera.updateProjectionMatrix();
	view.controls.update();
}
