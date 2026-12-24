import { mkdirSync, mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { houseRoutes } from "../src/routes/house.js";

const dir = mkdtempSync(join(tmpdir(), "house-"));

describe("GET /house", () => {
	it("serves the scene file as JSON", async () => {
		const file = join(dir, "house.json");
		writeFileSync(file, JSON.stringify({ height: 2.4, rooms: [], furniture: [] }));
		const res = await houseRoutes(file).request("/house");
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ height: 2.4, rooms: [], furniture: [] });
	});

	it("answers 404 when there is no scene, which the page shows as 'no layout yet'", async () => {
		const res = await houseRoutes(join(dir, "absent.json")).request("/house");
		expect(res.status).toBe(404);
	});

	it("does not pass a scene that is not JSON on as one", async () => {
		const file = join(dir, "broken.json");
		writeFileSync(file, "{ not json");
		const res = await houseRoutes(file).request("/house");
		expect(res.status).toBe(500);
	});
});

describe("GET /house/bake", () => {
	it("serves the bake beside the scene, as bytes", async () => {
		const file = join(dir, "baked.json");
		writeFileSync(file, "{}");
		writeFileSync(join(dir, "baked.bake"), Buffer.from([1, 2, 3, 4]));
		const res = await houseRoutes(file).request("/house/bake");
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toBe("application/octet-stream");
		expect(Array.from(new Uint8Array(await res.arrayBuffer()))).toEqual([1, 2, 3, 4]);
	});

	it("is fetched again only when it changed: a tag of its bytes, checked each time", async () => {
		const file = join(dir, "tagged.json");
		writeFileSync(file, "{}");
		writeFileSync(join(dir, "tagged.bake"), Buffer.from([1, 2, 3, 4]));
		const first = await houseRoutes(file).request("/house/bake");
		const tag = first.headers.get("etag");
		expect(tag).toMatch(/^"[^"]+"$/);
		expect(first.headers.get("cache-control")).toBe("no-cache");
		const again = await houseRoutes(file).request("/house/bake", {
			headers: { "if-none-match": tag ?? "" },
		});
		expect(again.status).toBe(304);
		expect((await again.arrayBuffer()).byteLength).toBe(0);
		writeFileSync(join(dir, "tagged.bake"), Buffer.from([5, 6]));
		const changed = await houseRoutes(file).request("/house/bake", {
			headers: { "if-none-match": tag ?? "" },
		});
		expect(changed.status).toBe(200);
		expect(changed.headers.get("etag")).not.toBe(tag);
	});

	it("answers 404 until the scene is baked", async () => {
		const res = await houseRoutes(join(dir, "house.json")).request("/house/bake");
		expect(res.status).toBe(404);
	});
});

describe("GET /house/images/:name", () => {
	const file = join(dir, "pictured.json");
	writeFileSync(file, "{}");
	mkdirSync(join(dir, "images"), { recursive: true });
	writeFileSync(join(dir, "images", "painting.jpg"), Buffer.from([0xff, 0xd8, 0xff]));

	it("serves a picture from images/ beside the scene, by its kind", async () => {
		const res = await houseRoutes(file).request("/house/images/painting.jpg");
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toBe("image/jpeg");
		expect(Array.from(new Uint8Array(await res.arrayBuffer()))).toEqual([0xff, 0xd8, 0xff]);
	});

	it("answers 304 to the tag it gave, and 404 to a name it does not have", async () => {
		const first = await houseRoutes(file).request("/house/images/painting.jpg");
		const tag = first.headers.get("etag") ?? "";
		const again = await houseRoutes(file).request("/house/images/painting.jpg", {
			headers: { "if-none-match": tag },
		});
		expect(again.status).toBe(304);
		expect((await houseRoutes(file).request("/house/images/absent.jpg")).status).toBe(404);
	});

	it("reaches nothing outside images/: a name of letters, digits and dashes only", async () => {
		for (const name of ["..%2Fpictured.json", "painting.JPG", "painting.gif", ".jpg"])
			expect((await houseRoutes(file).request(`/house/images/${name}`)).status).toBe(404);
	});
});

describe("GET /house/fitted", () => {
	it("lists the rooms that have a file in fitted/ beside the scene, by name", async () => {
		const own = mkdtempSync(join(tmpdir(), "house-fitted-"));
		const file = join(own, "house.json");
		mkdirSync(join(own, "fitted"));
		for (const name of ["living.rspl", "dining.rspl", "living.rspl.new", "notes.txt", "Hall.rspl"])
			writeFileSync(join(own, "fitted", name), Buffer.from([1]));
		const res = await houseRoutes(file).request("/house/fitted");
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ rooms: ["dining", "living"] });
	});

	it("lists none where no room has been published: no directory is no failure", async () => {
		const own = mkdtempSync(join(tmpdir(), "house-fitted-"));
		const res = await houseRoutes(join(own, "house.json")).request("/house/fitted");
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ rooms: [] });
	});
});

describe("GET /house/fitted/:room", () => {
	const own = mkdtempSync(join(tmpdir(), "house-fitted-"));
	const file = join(own, "house.json");
	mkdirSync(join(own, "fitted"));
	writeFileSync(join(own, "fitted", "dining.rspl"), Buffer.from([82, 83, 80, 76, 3, 0, 0, 0]));
	mkdirSync(join(own, "fitted", "folder.rspl"));

	it("serves the room's file as bytes, saying how many there are", async () => {
		const res = await houseRoutes(file).request("/house/fitted/dining");
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toBe("application/octet-stream");
		expect(res.headers.get("content-length")).toBe("8");
		expect(Array.from(new Uint8Array(await res.arrayBuffer()))).toEqual([
			82, 83, 80, 76, 3, 0, 0, 0,
		]);
	});

	it("is fetched again only when it changed: a tag of the file, checked each time", async () => {
		const first = await houseRoutes(file).request("/house/fitted/dining");
		await first.arrayBuffer();
		const tag = first.headers.get("etag");
		expect(tag).toMatch(/^"[^"]+"$/);
		expect(first.headers.get("cache-control")).toBe("no-cache");
		const again = await houseRoutes(file).request("/house/fitted/dining", {
			headers: { "if-none-match": tag ?? "" },
		});
		expect(again.status).toBe(304);
		expect((await again.arrayBuffer()).byteLength).toBe(0);
		// The same length written later is another file.
		const path = join(own, "fitted", "dining.rspl");
		writeFileSync(path, Buffer.from([82, 83, 80, 76, 3, 0, 0, 1]));
		utimesSync(path, new Date(), new Date(Date.now() + 5000));
		const changed = await houseRoutes(file).request("/house/fitted/dining", {
			headers: { "if-none-match": tag ?? "" },
		});
		expect(changed.status).toBe(200);
		expect(changed.headers.get("etag")).not.toBe(tag);
		expect(new Uint8Array(await changed.arrayBuffer())[7]).toBe(1);
	});

	it("answers a HEAD with the file's length and tag, and no bytes", async () => {
		const res = await houseRoutes(file).request("/house/fitted/dining", { method: "HEAD" });
		expect(res.status).toBe(200);
		expect(res.headers.get("content-length")).toBe("8");
		expect(res.headers.get("etag")).toMatch(/^"[^"]+"$/);
		expect((await res.arrayBuffer()).byteLength).toBe(0);
	});

	it("answers 404 to a room with no file, and reaches nothing outside fitted/", async () => {
		writeFileSync(join(own, "secret.rspl"), Buffer.from([1]));
		for (const name of ["kitchen", "..%2Fsecret", "Dining", "dining.rspl", "folder", "%2E%2E"])
			expect((await houseRoutes(file).request(`/house/fitted/${name}`)).status).toBe(404);
	});
});
