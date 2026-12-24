/**
 * A room fitted from photos, as observe packs it for this page: Gaussians, each a
 * place, a spread, a colour and an opacity; the middle of where the photos were
 * taken; the room's outline; and each place a photo was taken from. observe's
 * `observe/scripts/splat_pack.py` writes the file and says the format; its `--unpack`
 * gives the rows this must give (`fitted-file.spec.ts`).
 */

/** Floats a Gaussian in `FittedRoom.rows`. */
export const ROW_FLOATS = 16;

/** A fitted room, unpacked. */
export interface FittedRoom {
	/** How many Gaussians. */
	count: number;
	/** The middle of where the photos were taken (their eye height its y), and the
	 *  way most of them look (level, a direction). */
	eye: [number, number, number];
	look: [number, number, number];
	/** The focal length the room was fitted at, pixels: each Gaussian was drawn 0.3
	 *  pixels squared wider than it is at that size, which the view repeats. */
	focal: number;
	/** The floor's outline, corner by corner: x and z of each, metres. */
	outline: Float32Array;
	/** Where each photo was taken from: x and z, metres. */
	stands: Float32Array;
	/** `ROW_FLOATS` a Gaussian, as the view's texture holds them: its place and
	 *  opacity; the six different entries of its 3 × 3 spread (xx xy xz yy yz zz),
	 *  metres squared; its colour in linear light; and three unused. */
	rows: Float32Array<ArrayBuffer>;
}

/** Bytes before the outline's corners (their count the last four), and 16-bit
 *  numbers a Gaussian. */
const HEAD = 80;
const FIELDS = 13;
/** A turn's three kept numbers are each over this: no more than the largest. */
const TURN_STEP = Math.SQRT1_2 / 32767;

/** Unpacks a packed room file; throws, saying why, on anything else. */
export function decodeFitted(file: ArrayBuffer): FittedRoom {
	const head = new DataView(file);
	const magic =
		file.byteLength >= HEAD
			? String.fromCharCode(head.getUint8(0), head.getUint8(1), head.getUint8(2), head.getUint8(3))
			: '';
	if (magic !== 'RSPL') throw new Error('not a room file');
	const version = head.getUint32(4, true);
	if (version !== 3) throw new Error(`a room file of version ${version}, not the packed one (3)`);
	const count = head.getUint32(8, true);
	const f = (i: number) => head.getFloat32(12 + 4 * i, true);
	// The corners, then the count of the photos' places and those, then the Gaussians.
	const standsAt = HEAD + 8 * head.getUint32(76, true) + 4;
	if (file.byteLength < standsAt) throw new Error('a room file cut short');
	const from = standsAt + 8 * head.getUint32(standsAt - 4, true);
	if (file.byteLength !== from + 2 * FIELDS * count) throw new Error('a room file cut short');
	// Copied, so the floats are aligned whatever the counts.
	const outline = new Float32Array(file.slice(HEAD, standsAt - 4));
	const stands = new Float32Array(file.slice(standsAt, from));
	const u = new Uint16Array(file, from, FIELDS * count);

	const [x0, y0, z0, wx, wy, wz] = [f(7), f(8), f(9), f(10), f(11), f(12)];
	const top = f(15);
	// A spread along an own axis, squared, by its 16-bit number: its log runs evenly.
	const variance = new Float64Array(65536);
	for (let q = 0; q < 65536; q++) variance[q] = Math.exp(2 * (f(13) + (q / 65535) * f(14)));

	const rows = new Float32Array(ROW_FLOATS * count);
	for (let i = 0; i < count; i++) {
		const p = FIELDS * i;
		const r = ROW_FLOATS * i;
		rows[r] = x0 + (u[p] / 65535) * wx;
		rows[r + 1] = y0 + (u[p + 1] / 65535) * wy;
		rows[r + 2] = z0 + (u[p + 2] / 65535) * wz;
		rows[r + 3] = (u[p + 12] & 16383) / 16383;

		// The turn, a unit quaternion x y z w: three of its numbers, and the fourth
		// (the largest, made positive) from their lengths.
		const a = (u[p + 6] - 32768) * TURN_STEP;
		const b = (u[p + 7] - 32768) * TURN_STEP;
		const c = (u[p + 8] - 32768) * TURN_STEP;
		const d = Math.sqrt(Math.max(0, 1 - a * a - b * b - c * c));
		const left = u[p + 12] >> 14;
		const x = left === 0 ? d : a;
		const y = left === 0 ? a : left === 1 ? d : b;
		const z = left <= 1 ? b : left === 2 ? d : c;
		const w = left === 3 ? d : c;
		// Its columns are the Gaussian's own axes.
		const r00 = 1 - 2 * (y * y + z * z);
		const r01 = 2 * (x * y - z * w);
		const r02 = 2 * (x * z + y * w);
		const r10 = 2 * (x * y + z * w);
		const r11 = 1 - 2 * (x * x + z * z);
		const r12 = 2 * (y * z - x * w);
		const r20 = 2 * (x * z - y * w);
		const r21 = 2 * (y * z + x * w);
		const r22 = 1 - 2 * (x * x + y * y);
		const v0 = variance[u[p + 3]];
		const v1 = variance[u[p + 4]];
		const v2 = variance[u[p + 5]];
		rows[r + 4] = r00 * r00 * v0 + r01 * r01 * v1 + r02 * r02 * v2;
		rows[r + 5] = r00 * r10 * v0 + r01 * r11 * v1 + r02 * r12 * v2;
		rows[r + 6] = r00 * r20 * v0 + r01 * r21 * v1 + r02 * r22 * v2;
		rows[r + 7] = r10 * r10 * v0 + r11 * r11 * v1 + r12 * r12 * v2;
		rows[r + 8] = r10 * r20 * v0 + r11 * r21 * v1 + r12 * r22 * v2;
		rows[r + 9] = r20 * r20 * v0 + r21 * r21 * v1 + r22 * r22 * v2;

		// Packed as a square root, which spends the 16 bits on the dark end.
		for (let k = 0; k < 3; k++) {
			const root = u[p + 9 + k] / 65535;
			rows[r + 10 + k] = top * root * root;
		}
	}
	return {
		count,
		eye: [f(0), f(1), f(2)],
		look: [f(3), f(4), f(5)],
		focal: f(6),
		outline,
		stands,
		rows,
	};
}
