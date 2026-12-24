/** Steps the depths are sorted in. */
const STEPS = 65536;

/**
 * The order a fitted room's Gaussians are drawn in: the farthest first, by their
 * depth along the way the eye looks. They are see-through, so each is laid over
 * what is behind it.
 *
 * A counting sort of the depths in 65536 steps: one pass to count, one to place,
 * where a comparison sort of a third of a million is tens of milliseconds a turn of
 * the head. Gaussians in one step (a fifth of a millimetre apart in depth, in a
 * room) keep the file's order.
 */
export class DepthOrder {
	private readonly count: number;
	private readonly depth: Float32Array;
	private readonly step: Uint16Array;
	private readonly starts = new Uint32Array(STEPS + 1);

	/** `places`: x, y and z of each Gaussian. */
	constructor(private readonly places: Float32Array) {
		this.count = Math.floor(places.length / 3);
		this.depth = new Float32Array(this.count);
		this.step = new Uint16Array(this.count);
	}

	/** Which Gaussian to draw first, second and so on, seen from `eye` looking along
	 *  `look` (a direction). A new array each time, to hand to another thread. */
	from(
		eye: readonly [number, number, number],
		look: readonly [number, number, number],
	): Uint32Array<ArrayBuffer> {
		const { count, places, depth, step, starts } = this;
		let near = Infinity;
		let far = -Infinity;
		for (let i = 0; i < count; i++) {
			// As the array holds it: the nearest and farthest are then depths it has, and
			// none is nearer than the nearest by a rounding.
			const d = Math.fround(
				(places[3 * i] - eye[0]) * look[0] +
					(places[3 * i + 1] - eye[1]) * look[1] +
					(places[3 * i + 2] - eye[2]) * look[2],
			);
			depth[i] = d;
			if (d < near) near = d;
			if (d > far) far = d;
		}
		const scale = (STEPS - 1) / Math.max(far - near, 1e-6);
		starts.fill(0);
		for (let i = 0; i < count; i++) {
			// The farthest in step 0. Kept in the steps there are: one past the last
			// would wrap to the first in `step` and put two Gaussians in one place.
			const s = Math.min(STEPS - 1, Math.max(0, STEPS - 1 - Math.floor((depth[i] - near) * scale)));
			step[i] = s;
			starts[s + 1]++;
		}
		for (let s = 0; s < STEPS; s++) starts[s + 1] += starts[s];
		const order = new Uint32Array(count);
		for (let i = 0; i < count; i++) order[starts[step[i]]++] = i;
		return order;
	}
}
