import { Box3, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { type LightChange, pairKey } from './bake-file';
import { type JointReach, planBake } from './bake-plan';
import type { LampRegion } from './probes';

const box = (x0: number, x1: number) => new Box3(new Vector3(x0, 0, 0), new Vector3(x1, 1, 1));
/** Two rooms along x, 0-5 and 5-10, a lamp and a cupboard door in each. */
const lamps: LampRegion[] = [
	{ key: 'west', room: 'a', box: box(0, 5) },
	{ key: 'east', room: 'b', box: box(5, 10) },
];
const joints: JointReach[] = [
	{ key: 'door-a', at: 90, reach: box(1, 1.5) },
	{ key: 'door-b', at: 90, reach: box(8, 8.5) },
];
const change = (key: string, at: number): LightChange => ({
	key,
	at,
	texels: new Uint32Array(),
	delta: new Float32Array(),
});
/** The last bake, everything in it, and an edit reaching `where`. */
const since = (where?: Box3) => ({
	joints: joints.map((j) => change(j.key, j.at)),
	lamps: lamps.map((l) => change(l.key, 1)),
	pairs: [change(pairKey('door-a', 'west'), 90), change(pairKey('door-b', 'east'), 90)],
	edited: (b: Box3) => !!where?.intersectsBox(b),
});
const traced = (p: ReturnType<typeof planBake>) => ({
	joints: p.joints,
	lamps: p.lamps.map((l) => l.lamp.key),
});

describe('planBake', () => {
	it('bakes everything the first time, each lamp with the doors of its own room', () => {
		const p = planBake(joints, lamps, 0.75);
		expect(traced(p)).toEqual({ joints: ['door-a', 'door-b'], lamps: ['west', 'east'] });
		expect(p.lamps.map((l) => l.pairs)).toEqual([['door-a'], ['door-b']]);
		// The shut house, two doors, two lamps with a pair each, three sources' probes.
		expect(p.stages).toBe(1 + 2 + 4 + 3);
	});

	it('traces no door or lamp where nothing was edited, only the probes', () => {
		const p = planBake(joints, lamps, 0.75, since());
		expect(traced(p)).toEqual({ joints: [], lamps: [] });
		expect(p.stages).toBe(1 + 3);
	});

	it('bakes again the door and the lamp an edit came near, and keeps the others', () => {
		const p = planBake(joints, lamps, 0.75, since(box(2, 2.1)));
		expect(traced(p)).toEqual({ joints: ['door-a'], lamps: ['west'] });
		expect([...p.keptJoints.keys()]).toEqual(['door-b']);
	});

	it('bakes a lamp again, though no edit reached it, where one of its doors opens farther', () => {
		const wider = joints.map((j) => (j.key === 'door-b' ? { ...j, at: 110 } : j));
		expect(traced(planBake(wider, lamps, 0.75, since()))).toEqual({
			joints: ['door-b'],
			lamps: ['east'],
		});
	});

	it('bakes the shut house alone when asked', () => {
		expect(planBake(joints, lamps, 0.75, undefined, true).stages).toBe(1);
	});
});
