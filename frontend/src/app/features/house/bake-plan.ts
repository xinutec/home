import { Box3, Vector3 } from 'three';
import { type LightChange, pairKey } from './bake-file';
import { keptChanges } from './joints';
import type { LampRegion } from './probes';

/** A joint as a bake sees it: how far it is opened for its own bake, and the box its
 *  parts pass through on the way. */
export interface JointReach {
	key: string;
	at: number;
	reach: Box3;
}

/** What a bake traces, and what it keeps of the last one's. */
export interface BakePlan {
	/** The joints to bake, by key, in their order. */
	joints: string[];
	keptJoints: Map<string, LightChange>;
	/** The lamps to bake, each with the joints that make a pair with it. */
	lamps: { lamp: LampRegion; pairs: string[] }[];
	keptLamps: Map<string, LightChange>;
	/** The light probes' sources: the daylight (undefined), then each lamp. */
	sources: (string | undefined)[];
	/** How many stages it traces: the shut house, each joint, each lamp and its pairs,
	 *  each source's probes. */
	stages: number;
}

/**
 * What a bake of the house traces, `since` the last bake: every joint and lamp no edit
 * came near is kept (`keptChanges`). A joint's light reaches `margin` round where its
 * parts pass; a lamp's, its room. A lamp is kept only with its every pair, and so
 * baked again, with all of them, where one of its joints is. Without `since`, and with
 * `shutOnly` but for the shut house's own light, nothing is kept.
 */
export function planBake(
	joints: JointReach[],
	lamps: LampRegion[],
	margin: number,
	since?: {
		joints: LightChange[];
		lamps: LightChange[];
		pairs: LightChange[];
		/** Whether an edit since the last bake reaches into a box. */
		edited: (box: Box3) => boolean;
	},
	shutOnly = false,
): BakePlan {
	const nothing = () => false;
	const keptJoints = keptChanges(
		since?.joints ?? [],
		joints.map(({ key, at, reach }) => ({
			key,
			at,
			region: reach.clone().expandByScalar(margin),
		})),
		since?.edited ?? nothing,
	);
	const keptLamps = keptChanges(
		since?.lamps ?? [],
		lamps.map((l) => ({ key: l.key, at: 1, region: l.box })),
		since?.edited ?? nothing,
	);
	const lastPairs = new Map((since?.pairs ?? []).map((p) => [p.key, p]));
	for (const l of lamps) {
		const keepsPairs = pairedWith(l, joints).every(
			(j) => keptJoints.has(j.key) && lastPairs.get(pairKey(j.key, l.key))?.at === j.at,
		);
		if (!keepsPairs) keptLamps.delete(l.key);
	}
	const plan = {
		joints: shutOnly ? [] : joints.map((j) => j.key).filter((k) => !keptJoints.has(k)),
		keptJoints,
		lamps: shutOnly
			? []
			: lamps
					.filter((l) => !keptLamps.has(l.key))
					.map((lamp) => ({ lamp, pairs: pairedWith(lamp, joints).map((j) => j.key) })),
		keptLamps,
		sources: shutOnly ? [] : [undefined, ...lamps.map((l) => l.key)],
	};
	const lampStages = plan.lamps.reduce((n, l) => n + 1 + l.pairs.length, 0);
	return { ...plan, stages: 1 + plan.joints.length + lampStages + plan.sources.length };
}

/** The joints in a lamp's room, which make pairs with it: in another, its light
 *  barely reaches inside a cupboard. */
export function pairedWith(lamp: LampRegion, joints: JointReach[]): JointReach[] {
	return joints.filter((j) => lamp.box.containsPoint(j.reach.getCenter(new Vector3())));
}
