import * as THREE from 'three';

/** Where the builder puts what it makes: a scene, and a keeper of what to dispose.
 *  A ThreeView is one; the physics builds into a bare scene. */
export interface Stage {
	readonly scene: THREE.Scene;
	own<T extends { dispose(): void }>(resource: T): T;
}
