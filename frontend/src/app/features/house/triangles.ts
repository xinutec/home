import * as THREE from 'three';

/** Square metres under which a triangle has no area, to rounding. */
export const NO_AREA = 1e-8;

/** `geom` unindexed, without the triangles of no area a triangulation leaves where a
 *  hole meets its outline: they face no way, so no light can be laid on them. */
export function withArea(geom: THREE.BufferGeometry): THREE.BufferGeometry {
	const g = geom.toNonIndexed();
	geom.dispose();
	const pos = g.getAttribute('position');
	const [a, b, c] = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
	const keep: number[] = [];
	for (let i = 0; i < pos.count; i += 3) {
		a.fromBufferAttribute(pos, i);
		b.fromBufferAttribute(pos, i + 1);
		c.fromBufferAttribute(pos, i + 2);
		if (new THREE.Triangle(a, b, c).getArea() >= NO_AREA) keep.push(i, i + 1, i + 2);
	}
	const out = new THREE.BufferGeometry();
	for (const [name, attr] of Object.entries(g.attributes)) {
		const n = attr.itemSize;
		const data = new Float32Array(keep.length * n);
		keep.forEach((v, k) => {
			for (let j = 0; j < n; j++) data[k * n + j] = attr.array[v * n + j];
		});
		out.setAttribute(name, new THREE.BufferAttribute(data, n));
	}
	g.dispose();
	return out;
}
