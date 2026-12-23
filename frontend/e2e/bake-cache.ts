// What each bake leaves beside it, in .bake-cache/ outside git, for the next to bake
// only what changed: its raw sums, the surfaces it saw, and what its light was
// computed by. Kept by the bake they are for, the last few bakes', so going back to
// an earlier house.bake (a revert) finds its own, not a whole bake to do.
import {
	existsSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';

export const md5 = (b: Buffer | string) => createHash('md5').update(b).digest('hex');

/** Bakes whose sums are kept: about 15 MB each. */
const KEEP = 4;

/** What a bake is started from: the bake before it, as raw sums and surfaces. */
export interface BakeSums {
	raw: Buffer;
	surfaces: Buffer;
}

const NAME = /^house-([0-9a-f]{32})\.json$/;
const part = (dir: string, bake: string, what: 'json' | 'raw.gz' | 'surfaces.gz') =>
	join(dir, `house-${bake}.${what}`);

/** The sums `bake` (a house.bake's bytes) left, if its light was computed by
 *  `inputs`; else why there are none to start from. */
export function sumsOf(dir: string, bake: Buffer, inputs: string): BakeSums | string {
	const id = md5(bake);
	const [meta, raw, surfaces] = [
		part(dir, id, 'json'),
		part(dir, id, 'raw.gz'),
		part(dir, id, 'surfaces.gz'),
	] as const;
	if (![meta, raw, surfaces].every((f) => existsSync(f))) return 'the last bake left no sums here';
	const kept = JSON.parse(readFileSync(meta, 'utf8')) as { inputs: string };
	if (kept.inputs !== inputs)
		return "the light's code, the lamps, the panes or the samples changed since the last bake";
	return { raw: gunzipSync(readFileSync(raw)), surfaces: gunzipSync(readFileSync(surfaces)) };
}

/** Keeps the sums `bake` was made from, and drops those of the oldest bakes. */
export function keepSums(dir: string, bake: Buffer, inputs: string, sums: BakeSums): void {
	mkdirSync(dir, { recursive: true });
	const id = md5(bake);
	writeFileSync(part(dir, id, 'raw.gz'), gzipSync(sums.raw, { level: 1 }));
	writeFileSync(part(dir, id, 'surfaces.gz'), gzipSync(sums.surfaces, { level: 1 }));
	// Last: the sums count as kept only once they are whole.
	writeFileSync(part(dir, id, 'json'), JSON.stringify({ inputs }));
	const older = readdirSync(dir)
		.map((f) => NAME.exec(f)?.[1])
		.filter((other) => other !== undefined)
		.filter((other) => other !== id)
		.map((other) => ({ other, at: statSync(part(dir, other, 'json')).mtimeMs }))
		.sort((a, b) => b.at - a.at)
		.slice(KEEP - 1);
	for (const { other } of older)
		for (const w of ['json', 'raw.gz', 'surfaces.gz'] as const)
			rmSync(part(dir, other, w), { force: true });
}

/** Days a stopped bake's finished stages wait for it to be run on. */
const STAGES_DAYS = 7;

/** Drops the stages of bakes stopped more than STAGES_DAYS ago: about 100 MB each,
 *  and no use once the scene or the code has moved on. */
export function dropOldStages(stages: string, now = Date.now()): void {
	if (!existsSync(stages)) return;
	for (const d of readdirSync(stages))
		if (now - statSync(join(stages, d)).mtimeMs > STAGES_DAYS * 86_400_000)
			rmSync(join(stages, d), { recursive: true, force: true });
}
