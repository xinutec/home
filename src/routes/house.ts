/**
 * The house scene: scenes/house.json, the hand-measured rooms and furniture that
 * the 3D view draws. Passed through as JSON; scenes/README.md is the format.
 *
 * Read on every request, so an edited scene needs no restart. A missing file is
 * a 404, which the page shows as "no layout yet" rather than as a failure.
 * /house/bake serves the light baked for it, when there is one; /house/images/:name
 * the pictures its materials are painted with (scenes/images/). POST
 * /house/frames takes the view's slow frames from a signed-in browser.
 *
 * /house/fitted lists the rooms fitted from photos, and /house/fitted/:room serves
 * one: observe's packed room file (`observe/scripts/splat_pack.py` says the
 * format), from fitted/ beside the scene. Nothing here writes them: observe
 * publishes a room into that directory on the server
 * (`observe/scripts/room_publish.py`), so none is in this repository.
 */

import { createHash } from "node:crypto";
import type { FileHandle } from "node:fs/promises";
import { open, readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { Hono } from "hono";
import { db } from "../db/pool.js";
import type { AppEnv } from "../env.js";
import { FrameBatch, SlowFrame } from "../telemetry.js";
import type { FittedRooms } from "../wire.js";
import { oneLine } from "./api.js";

export function houseRoutes(scenePath: string): Hono<AppEnv> {
	const app = new Hono<AppEnv>();

	// dev-lint: allow-unauthenticated-route every read on home is public, and the scene is the room layout the page draws
	app.get("/house", async (c) => {
		let text: string;
		try {
			text = await readFile(scenePath, "utf8");
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code === "ENOENT") {
				return c.json({ error: "no house scene" }, 404);
			}
			throw err;
		}
		// Parsed, so a broken edit fails here rather than in every browser.
		return c.json(JSON.parse(text) as unknown);
	});

	// dev-lint: allow-unauthenticated-route every read on home is public, and the bake is the light the page draws the scene in
	app.get("/house/bake", async (c) => {
		// The light baked onto the scene's vertices (frontend .../house/bake-file.ts),
		// beside the scene: house.json's is house.bake. Absent until baked.
		let bytes: Buffer;
		try {
			bytes = await readFile(scenePath.replace(/\.json$/, ".bake"));
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code === "ENOENT") {
				return c.json({ error: "no bake" }, 404);
			}
			throw err;
		}
		// Megabytes a visit, the same until the next bake: the browser asks each time
		// (no-cache) and, the tag its bytes', is told it has it (304).
		const tag = `"${createHash("sha1").update(bytes).digest("base64url")}"`;
		const headers = { etag: tag, "cache-control": "no-cache" };
		if (c.req.header("if-none-match") === tag) return c.body(null, 304, headers);
		return c.body(new Uint8Array(bytes), 200, {
			...headers,
			"content-type": "application/octet-stream",
		});
	});

	// dev-lint: allow-unauthenticated-route every read on home is public, and these are the pictures the scene's materials are painted with
	app.get("/house/images/:name", async (c) => {
		// Beside the scene, in images/: a name of letters, digits and dashes only, so
		// no request reaches outside it.
		const name = c.req.param("name");
		const kind = /^[a-z0-9-]+\.(jpg|png)$/.exec(name)?.[1];
		if (!kind) return c.json({ error: "no such image" }, 404);
		let bytes: Buffer;
		try {
			bytes = await readFile(join(dirname(scenePath), "images", name));
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code === "ENOENT") {
				return c.json({ error: "no such image" }, 404);
			}
			throw err;
		}
		const tag = `"${createHash("sha1").update(bytes).digest("base64url")}"`;
		const headers = { etag: tag, "cache-control": "no-cache" };
		if (c.req.header("if-none-match") === tag) return c.body(null, 304, headers);
		return c.body(new Uint8Array(bytes), 200, {
			...headers,
			"content-type": kind === "jpg" ? "image/jpeg" : "image/png",
		});
	});

	// dev-lint: allow-unauthenticated-route every read on home is public, and this says which rooms the page can show as photographed
	app.get("/house/fitted", async (c) => {
		// A room is its file's name. No directory is no room published yet.
		let names: string[];
		try {
			names = await readdir(join(dirname(scenePath), "fitted"));
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
			names = [];
		}
		const rooms = names.flatMap((n) => /^([a-z0-9-]+)\.rspl$/.exec(n)?.[1] ?? []).sort();
		return c.json({ rooms } satisfies FittedRooms);
	});

	// dev-lint: allow-unauthenticated-route every read on home is public, and a fitted room is what the page draws of it
	app.get("/house/fitted/:room", async (c) => {
		// A name of letters, digits and dashes only, so no request reaches outside fitted/.
		const room = c.req.param("room");
		if (!/^[a-z0-9-]+$/.test(room)) return c.json({ error: "no such room" }, 404);
		let file: FileHandle;
		try {
			file = await open(join(dirname(scenePath), "fitted", `${room}.rspl`));
		} catch (err) {
			if ((err as NodeJS.ErrnoException).code === "ENOENT") {
				return c.json({ error: "no such room" }, 404);
			}
			throw err;
		}
		// Megabytes, so sent as they are read, not held: a few visitors at once would
		// otherwise hold the pod's memory. The length and the tag are the open file's,
		// so a room published meanwhile (renamed into place) cannot give one file's
		// length to another's bytes.
		let sent = false;
		try {
			const info = await file.stat();
			if (!info.isFile()) return c.json({ error: "no such room" }, 404);
			const tag = `"${info.size.toString(36)}-${Math.round(info.mtimeMs).toString(36)}"`;
			const headers = { etag: tag, "cache-control": "no-cache" };
			if (c.req.header("if-none-match") === tag) return c.body(null, 304, headers);
			const full = {
				...headers,
				"content-type": "application/octet-stream",
				"content-length": String(info.size),
			};
			// A HEAD is answered by this handler too, and would leave the file open.
			if (c.req.method === "HEAD") return c.body(null, 200, full);
			sent = true;
			// The stream closes the file when it ends, or when the reader goes away.
			return c.body(Readable.toWeb(file.createReadStream()) as ReadableStream, 200, full);
		} finally {
			if (!sent) await file.close();
		}
	});

	// The view's slow frames, as a phone sends them: logged as `house-frame` lines
	// beside the request trace, and kept (house_frame), as a deploy clears the log.
	// Session-gated, as /telemetry: an ungated write on a public host is an open one.
	app.post("/house/frames", async (c) => {
		const session = c.get("session");
		if (!session) return c.json({ error: "not authenticated" }, 401);
		const batch = FrameBatch.safeParse(await c.req.json().catch(() => null));
		if (!batch.success) {
			return c.json({ error: "invalid payload", detail: batch.error.flatten() }, 400);
		}
		const device = oneLine(batch.data.device, 160);
		const user = session.userId;
		const rows = [];
		for (const raw of batch.data.slow) {
			const f = SlowFrame.safeParse(raw);
			if (!f.success || !Number.isFinite(f.data.at) || !Number.isFinite(f.data.ms)) continue;
			const parts = Object.entries(f.data.parts)
				.filter(([, ms]) => Number.isFinite(ms))
				.slice(0, 24)
				.map(([name, ms]) => `${oneLine(name, 24).replace(/[ =]/g, "_")}=${ms.toFixed(1)}`)
				.join(" ");
			const room = oneLine(f.data.room, 64);
			const ms = Math.min(Math.max(f.data.ms, 0), 999_999);
			rows.push({ user_id: user, at: new Date(f.data.at), device, room, ms, parts });
			console.log(
				`house-frame user=${user} room=${room} ms=${ms.toFixed(1)} ${parts} at=${f.data.at}`,
			);
		}
		console.log(
			`house-frames user=${user} frames=${batch.data.frames} slow=${rows.length} device=${device}`,
		);
		if (rows.length > 0) await db().insertInto("house_frame").values(rows).execute();
		return c.body(null, 204);
	});

	return app;
}
