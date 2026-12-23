import { mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type BakeSums, keepSums, md5, sumsOf } from "../frontend/e2e/bake-cache.js";
import { codeOf } from "../frontend/e2e/light-code.js";

let dir: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "home-bake-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("the sums a bake leaves", () => {
	const bake = (n: number) => Buffer.from(`bake ${n}`);
	const sums = (n: number): BakeSums => ({
		raw: Buffer.from(`raw ${n}`),
		surfaces: Buffer.from(`surfaces ${n}`),
	});

	it("are found for the bake they are for, after another", () => {
		keepSums(dir, bake(1), "light", sums(1));
		keepSums(dir, bake(2), "light", sums(2));
		expect(sumsOf(dir, bake(1), "light")).toEqual(sums(1));
		expect(sumsOf(dir, bake(2), "light")).toEqual(sums(2));
	});

	it("are not taken where the light is computed otherwise, or were never kept", () => {
		keepSums(dir, bake(1), "light", sums(1));
		expect(sumsOf(dir, bake(1), "other light")).toMatch(/changed/);
		expect(sumsOf(dir, bake(2), "light")).toMatch(/no sums/);
	});

	it("are kept for the last four bakes", () => {
		for (let n = 1; n <= 6; n++) {
			keepSums(dir, bake(n), "light", sums(n));
			// Files written in one millisecond have no order: each a minute after the last.
			utimesSync(join(dir, `house-${md5(bake(n))}.json`), n * 60, n * 60);
		}
		const kept = [1, 2, 3, 4, 5, 6].filter(
			(n) => typeof sumsOf(dir, bake(n), "light") !== "string",
		);
		expect(kept).toEqual([3, 4, 5, 6]);
		expect(readdirSync(dir)).toHaveLength(4 * 3);
	});
});

describe("the light's code", () => {
	const write = (name: string, text: string) => writeFileSync(join(dir, name), text);
	const key = () => codeOf(join(dir, "baker.ts"), ["bake"]);
	const BAKER = `import * as THREE from 'three';
import { SUN } from './sky';
const TIMES = 2;
export function bake(n: number): number { return n * TIMES * SUN; }
`;
	const SKY = "export const SUN = 5;\nexport const MOON = 1;\n";
	beforeEach(() => {
		write("baker.ts", BAKER);
		write("sky.ts", SKY);
	});

	it("does not change with comments, layout or what the light does not use", () => {
		const before = key();
		write("baker.ts", BAKER.replace("const TIMES", "// How often.\nconst   TIMES"));
		write("sky.ts", SKY.replace("MOON = 1", "MOON = 9"));
		expect(key()).toBe(before);
	});

	it("does not change with a declaration moved to another file", () => {
		const before = key();
		write("baker.ts", BAKER.replace("const TIMES = 2;", "import { TIMES } from './times';"));
		write("times.ts", "export const TIMES = 2;\n");
		expect(key()).toBe(before);
	});

	it("changes with what the light uses, in its own file or one it imports", () => {
		const before = key();
		write("sky.ts", SKY.replace("SUN = 5", "SUN = 6"));
		const sky = key();
		expect(sky).not.toBe(before);
		write("baker.ts", BAKER.replace("n * TIMES", "n + TIMES"));
		expect(key()).not.toBe(sky);
	});

	it("reads a shader's code, not its comments", () => {
		const shader = (s: string) =>
			write("baker.ts", `export function bake() { return \`${s}\`; }\n`);
		shader("float a = 1.0; // one\n");
		const before = key();
		shader("// first\n  float a = 1.0;\n");
		expect(key()).toBe(before);
		shader("float a = 2.0;\n");
		expect(key()).not.toBe(before);
	});

	it("holds the real baker's: its shader, its bounces and the panes' glow", () => {
		const real = new URL("../frontend/src/app/features/house/baker.ts", import.meta.url).pathname;
		const code = codeOf(real, ["bakeLightmap", "bakeProbes"]);
		for (const part of ["omega > SMALL_ANGLE", "BOUNCES = 4", "function paneGlow", "NO_AREA = "])
			expect(code).toContain(part);
		expect(code).not.toContain("NIGHT_SKY");
	});
});
