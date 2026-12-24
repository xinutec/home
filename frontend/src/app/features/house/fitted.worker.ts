/**
 * Off the page's thread: a fitted room's file unpacked, and the order its
 * Gaussians are drawn in, again each time the eye has moved (`DepthOrder`). A
 * third of a million of them is milliseconds of sorting a turn of the head, which
 * the walk would stutter by.
 *
 * Typed against the page's globals, as the rest of the app's TypeScript program
 * is: `addEventListener` and `postMessage` are the worker's own here, of the
 * shapes used.
 */
import { ROW_FLOATS, decodeFitted } from './fitted-file';
import type { FittedRoom } from './fitted-file';
import { DepthOrder } from './fitted-order';

/** To the worker: a room's file, or where the eye is and the way it looks. */
export type ToFitted =
	{ file: ArrayBuffer } | { eye: [number, number, number]; look: [number, number, number] };

/** From it: the room unpacked, an order to draw it in, or why the file is no room. */
export type FromFitted =
	{ room: FittedRoom } | { order: Uint32Array<ArrayBuffer> } | { error: string };

let order: DepthOrder | undefined;

function post(message: FromFitted, transfer: Transferable[] = []): void {
	postMessage(message, { transfer });
}

addEventListener('message', (m: MessageEvent<ToFitted>) => {
	const asked = m.data;
	if ('file' in asked) {
		let room: FittedRoom;
		try {
			room = decodeFitted(asked.file);
		} catch (e) {
			post({ error: e instanceof Error ? e.message : 'the room file could not be read' });
			return;
		}
		// The places stay here, for the orders; the rows go to the page's texture.
		const places = new Float32Array(3 * room.count);
		for (let i = 0; i < room.count; i++)
			for (let k = 0; k < 3; k++) places[3 * i + k] = room.rows[ROW_FLOATS * i + k];
		order = new DepthOrder(places);
		post({ room }, [room.rows.buffer]);
		return;
	}
	if (!order) return;
	const drawn = order.from(asked.eye, asked.look);
	post({ order: drawn }, [drawn.buffer]);
});
