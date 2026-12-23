import * as THREE from 'three';

/** What a mesh of the house is, for the physics (`solidTag`): a part of a piece,
 *  or a room's surface of a kind. */
export type SolidTag =
	/** `sheet`: an open surface (a curtain's folds, leaves), with no inside. */
	| { kind: 'part'; piece: string; part: string; room?: string; sheet: boolean; soft: boolean }
	| {
			kind: 'wall' | 'floor' | 'ceiling' | 'coving' | 'skirting' | 'frame' | 'glass' | 'passage';
			room?: string;
	  };

/** What each mesh `buildHouse` made is. */
const solids = new WeakMap<THREE.Object3D, SolidTag>();

/** What a mesh of the house is, as `buildHouse` made it; undefined for anything else. */
export function solidTag(o: THREE.Object3D): SolidTag | undefined {
	return solids.get(o);
}

/** Says what the mesh `o` is. */
export function tagSolid(o: THREE.Object3D, tag: SolidTag): void {
	solids.set(o, tag);
}
