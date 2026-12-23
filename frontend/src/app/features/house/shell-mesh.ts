import * as THREE from 'three';
import type { P3 } from './scene-geometry';
import type { SolidTag } from './solid-tag';

/** Names what a shell mesh is, for the physics (`solidTag`). */
export function shell(mesh: THREE.Mesh, kind: string): THREE.Mesh {
	mesh.userData['shell'] = kind;
	return mesh;
}

/** Marks which way a surface faces into its room, [x, z] or [x, y, z]: the lightmap
 *  view draws it from that side only (`sides.ts`). */
export function facing(
	mesh: THREE.Mesh,
	dir: [number, number] | [number, number, number],
): THREE.Mesh {
	const [x, y, z] = dir.length === 2 ? [dir[0], 0, dir[1]] : dir;
	mesh.userData['facing'] = new THREE.Vector3(x, y, z).normalize();
	return mesh;
}

/** Four corners in order as two triangles, UVs the x, z in metres (so a carpet tiles). */
export function quadGeometry(q: P3[]): THREE.BufferGeometry {
	const g = new THREE.BufferGeometry();
	const pos = [q[0], q[1], q[2], q[0], q[2], q[3]].flat();
	g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
	const uv = [q[0], q[1], q[2], q[0], q[2], q[3]].flatMap(([x, , z]) => [x, z]);
	g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
	g.computeVertexNormals();
	return g;
}

/** A shell mesh's kind, from what made it (`userData.shell`). */
export function shellKind(o: THREE.Object3D): Exclude<SolidTag['kind'], 'part' | 'passage'> {
	const k: unknown = o.userData['shell'];
	if (
		k === 'wall' ||
		k === 'floor' ||
		k === 'ceiling' ||
		k === 'coving' ||
		k === 'skirting' ||
		k === 'frame' ||
		k === 'glass'
	)
		return k;
	throw new Error(`a room's shell made a mesh it did not name: ${o.type}`);
}
