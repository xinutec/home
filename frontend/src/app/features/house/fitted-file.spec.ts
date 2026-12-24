import { describe, expect, it } from 'vitest';

import { ROW_FLOATS, decodeFitted } from './fitted-file';
import { PACKED, ROWS } from './fitted-file.fixture';

function bytes(base64: string): ArrayBuffer {
	return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)).buffer;
}

describe('decodeFitted', () => {
	it("reads the file's header: the photos' middle, the fitted focal length, the outline, the photos' places", () => {
		const room = decodeFitted(bytes(PACKED));
		expect(room.count).toBe(8);
		expect(room.eye).toEqual([0.5, 1.5, -0.25]);
		expect(room.look[0]).toBeCloseTo(0.6, 6);
		expect(room.look[1]).toBe(0);
		expect(room.look[2]).toBeCloseTo(-0.8, 6);
		expect(room.focal).toBe(700);
		expect(Array.from(room.outline)).toEqual([-2.5, -2, 3.25, -2, 3.25, 2.5, -2.5, 2.5]);
		expect(Array.from(room.stands)).toEqual([0.5, -0.25, 1, 0.5, -1.5, 1]);
	});

	it("gives each Gaussian the row the packer's own unpacking gives", () => {
		const room = decodeFitted(bytes(PACKED));
		const want = new Float32Array(bytes(ROWS));
		expect(room.rows.length).toBe(want.length);
		for (let i = 0; i < room.count; i++) {
			const at = (k: number) => [room.rows[ROW_FLOATS * i + k], want[ROW_FLOATS * i + k]];
			// A spread's entries are sums that cancel: each is right to a millionth of
			// the Gaussian's largest, the rest to a millionth of themselves.
			const widest = Math.max(...[4, 7, 9].map((k) => want[ROW_FLOATS * i + k]));
			for (let k = 0; k < ROW_FLOATS; k++) {
				const [got, wanted] = at(k);
				const slack = 1e-6 * (k >= 4 && k <= 9 ? widest : Math.max(1, Math.abs(wanted)));
				expect(Math.abs(got - wanted), `Gaussian ${i}, float ${k}`).toBeLessThanOrEqual(slack);
			}
		}
	});

	it('is checked on a turn with each of its four numbers left out', () => {
		// Which was left out is the top two bits of a Gaussian's last number: were
		// the file made again without one of the four, the row check above would
		// pass with that case unread.
		// After the header (80 bytes), four corners, the count of places and three places.
		const packed = new Uint16Array(bytes(PACKED), 80 + 32 + 4 + 24);
		const left = new Set(Array.from({ length: 8 }, (_, i) => packed[13 * i + 12] >> 14));
		expect([...left].sort()).toEqual([0, 1, 2, 3]);
		// The round one is as wide every way, whatever its turn; the flat one's
		// spreads are those it was made with (0, 0.08 and 0.2 m), to the two parts
		// in ten thousand the packing keeps of a spread.
		const room = decodeFitted(bytes(PACKED));
		const spread = (i: number, k: number) => room.rows[ROW_FLOATS * i + 4 + k];
		expect(spread(2, 0) / 0.05 ** 2).toBeCloseTo(1, 3);
		expect(spread(2, 1) / 0.05 ** 2).toBeCloseTo(0, 3);
		expect((spread(3, 0) + spread(3, 3) + spread(3, 5)) / (0.08 ** 2 + 0.2 ** 2)).toBeCloseTo(1, 3);
	});

	it('says what is wrong with a file that is not a packed room', () => {
		expect(() => decodeFitted(new ArrayBuffer(4))).toThrow('not a room file');
		expect(() => decodeFitted(new TextEncoder().encode('x'.repeat(200)).buffer)).toThrow(
			'not a room file',
		);
		const exact = bytes(PACKED).slice(0);
		new DataView(exact).setUint32(4, 2, true);
		expect(() => decodeFitted(exact)).toThrow('version 2');
		expect(() => decodeFitted(bytes(PACKED).slice(0, 200))).toThrow('cut short');
		expect(() => decodeFitted(bytes(PACKED).slice(0, 100))).toThrow('cut short');
	});
});
