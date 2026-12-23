import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { WebGLPathTracer } from 'three-gpu-pathtracer';
import { type BakeStore, type LastBake, bakeHouse } from './house-bake';
import type { HouseScene } from './house.model';
import { Joints } from './joints';
import type { Lit } from './lit-room';
import { nightSkyImage, overcastSkyImage } from './sky';
import { decodeStage, encodeStage } from './stage-file';
import type { ThreeView } from './three-view';
import { oneMaterialEach, picturesLoaded } from './trace-scene';

// What the room page does for the e2e scripts, not for someone looking at the
// room: path-tracing the physical reference, exporting it, baking the light, and
// measuring a frame.

declare global {
	interface Window {
		/** e2e/bake.ts's, for a bake's stages (?stages): a kept stage's size (0 for
		 *  none), loading it into `houseStageIn`, keeping `houseStageOut`. */
		houseStageSize?: (key: string) => Promise<number>;
		houseStageLoad?: (key: string) => Promise<void>;
		houseStageKeep?: (key: string) => Promise<void>;
		houseStageIn?: Uint8Array;
		houseStageOut?: Uint8Array;
	}
}

/** A bake's stages, kept by e2e/bake.ts as each finishes: moved through the window
 *  a chunk at a time, as tens of MB do not go as one request. */
function stagesFromHost(): BakeStore {
	const { houseStageSize: size, houseStageLoad: load, houseStageKeep: keep } = window;
	if (!size || !load || !keep) throw new Error('?stages, but nothing keeps them (e2e/bake.ts)');
	return {
		get: async (key) => {
			const n = await size(key);
			if (n === 0) return undefined;
			window.houseStageIn = new Uint8Array(n);
			await load(key);
			const bytes = window.houseStageIn;
			window.houseStageIn = undefined;
			return decodeStage(bytes);
		},
		put: async (key, value) => {
			window.houseStageOut = encodeStage(value);
			await keep(key);
			window.houseStageOut = undefined;
		},
	};
}

/** Bytes as base64, in slices: a spread of the whole would overflow the stack. */
function base64(bytes: Uint8Array): string {
	let s = '';
	for (let i = 0; i < bytes.length; i += 0x8000)
		s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	return btoa(s);
}

/** Milliseconds of path tracing a frame under `?trace`: the page stays responsive. */
const TRACE_BUDGET_MS = 30;

/** Path-traces `samples` samples a pixel, then marks the canvas `data-traced`. */
export function traceRoom(host: HTMLElement, view: ThreeView, samples: number): void {
	view.paused = true;
	const tracer = new WebGLPathTracer(view.renderer);
	let stopped = false;
	view.own({
		dispose: () => {
			stopped = true;
			tracer.dispose();
		},
	});
	tracer.bounces = 8;
	tracer.transmissiveBounces = 6;
	// Whole samples, as many as fit in a frame's budget: the default, a ninth of
	// one a frame, holds a fast GPU to the screen's 60 Hz.
	tracer.tiles.set(1, 1);
	const pixel = new Float32Array(4);
	const step = () => {
		if (stopped) return;
		const start = performance.now();
		do {
			tracer.renderSample();
			// A pixel of the result, so the budget is the GPU's time, not the queue's
			// (gl.finish() does not wait in Chromium).
			view.renderer.readRenderTargetPixels(tracer.target, 0, 0, 1, 1, pixel);
		} while (tracer.samples < samples && performance.now() - start < TRACE_BUDGET_MS);
		if (tracer.samples >= samples) host.dataset['traced'] = String(Math.floor(tracer.samples));
		else requestAnimationFrame(step);
	};
	// Once every picture is in (the tracer packs its textures once), with each mesh
	// of several materials split (`oneMaterialEach`).
	const start = async () => {
		await picturesLoaded(view.scene);
		oneMaterialEach(view.scene);
		tracer.setScene(view.scene, view.camera);
		requestAnimationFrame(step);
	};
	void start();
}

/** Writes the physical scene, as `trace` would draw it, as binary glTF on
 *  `window.houseExport` for e2e/export.ts; the canvas's host then carries
 *  `data-exported`. glTF has no area lights and no environment, so the scene's
 *  extras carry them: each frosted pane's light (centre, facing, size, radiance),
 *  the sky as an equirectangular image of linear RGB floats (row 0 the nadir),
 *  and the camera, the canvas's size and the exposure. */
export function exportRoom(host: HTMLElement, view: ThreeView, night: boolean): void {
	view.paused = true;
	const run = async () => {
		const scene = view.scene;
		// The exporter writes each picture's pixels: they must have come.
		await picturesLoaded(scene);
		scene.updateMatrixWorld(true);
		const lights: object[] = [];
		scene.traverse((o) => {
			if (!(o instanceof THREE.RectAreaLight)) return;
			const facing = new THREE.Vector3(0, 0, -1).applyQuaternion(
				o.getWorldQuaternion(new THREE.Quaternion()),
			);
			const up = new THREE.Vector3(0, 1, 0).applyQuaternion(
				o.getWorldQuaternion(new THREE.Quaternion()),
			);
			lights.push({
				centre: o.getWorldPosition(new THREE.Vector3()).toArray(),
				facing: facing.toArray(),
				up: up.toArray(),
				size: [o.width, o.height],
				radiance: o.color.clone().multiplyScalar(o.intensity).toArray(),
			});
		});
		// The image scene.environment was made from (the room page's overcastSky),
		// or at night a black one.
		const { width, height, data } = night ? nightSkyImage() : overcastSkyImage();
		const rgb = new Float32Array(width * height * 3);
		for (let i = 0; i < width * height; i++) rgb.set(data.subarray(i * 4, i * 4 + 3), i * 3);
		const cam = view.camera;
		const canvas = view.renderer.domElement;
		const ratio = view.renderer.getPixelRatio();
		scene.userData = {
			lights,
			sky: { width, height, rgb: base64(new Uint8Array(rgb.buffer)) },
			camera: {
				position: cam.position.toArray(),
				quaternion: cam.quaternion.toArray(),
				fov: cam.fov,
			},
			image: [Math.round(canvas.width / ratio), Math.round(canvas.height / ratio)],
			exposure: view.renderer.toneMappingExposure,
		};
		const glb = await new GLTFExporter().parseAsync(scene, { binary: true });
		if (!(glb instanceof ArrayBuffer)) throw new Error('the exporter wrote JSON, not binary glTF');
		Object.assign(window, { houseExport: new Uint8Array(glb) });
		host.dataset['exported'] = JSON.stringify({ bytes: glb.byteLength, lights: lights.length });
	};
	void run().catch(
		(e: unknown) => (host.dataset['exported'] = JSON.stringify({ error: String(e) })),
	);
}

/** Bakes the house's light (`bakeHouse`), `since` the bake the page is fed if
 *  asked, and leaves it, as scenes/house.bake stores it before compression, on
 *  `window.houseBake` for e2e/bake.ts, with its raw sums and the surfaces it saw
 *  for the next bake; the canvas's host then carries `data-baked`. */
export function bakeRoom(
	host: HTMLElement,
	view: ThreeView,
	scene: HouseScene,
	lit: Lit,
	asked: { samples: number; since?: LastBake; shutOnly: boolean; stages: boolean },
): void {
	const joints = new Joints(scene, [...lit.meshes, ...lit.moving]);
	const run = async () => {
		const baked = await bakeHouse(
			view.renderer,
			lit,
			joints,
			asked.samples,
			(done, of) => (host.dataset['baking'] = `${done} of ${of}`),
			asked.since,
			asked.shutOnly,
			scene,
			asked.stages ? stagesFromHost() : undefined,
		);
		// The room it is for, beside it, for e2e scripts that inspect the light.
		Object.assign(window, {
			houseBake: baked.file,
			houseRaw: baked.raw,
			houseSurfaces: baked.seen,
			houseRoom: lit,
			houseLight: baked.light,
		});
		host.dataset['baked'] = JSON.stringify(baked.report);
	};
	// A failed bake says so on the host, for e2e/bake.ts to report.
	view.paused = true;
	void run().catch((e: unknown) => (host.dataset['baked'] = JSON.stringify({ error: String(e) })));
}

/** Draws frames back to back, as the walker sees them (the image stage), for 3 s
 *  after a second's warm-up (shaders build on the first frames), then puts on the
 *  canvas's host what one costs: the GPU's time (`GpuTimer`: median and 90th
 *  percentile, none without a timer), frames a second, draw calls and triangles
 *  (all of a frame's passes), the meshes in the scene and the pixels. */
export function measureFrames(
	host: HTMLElement,
	view: ThreeView,
	said: (text: string) => void,
): void {
	const r = view.renderer;
	const start = performance.now() + 1000;
	const end = start + 3000;
	const gpu: number[] = [];
	let frames = 0;
	const before = view.beforeRender;
	// Counted over the whole frame, every pass's draws, not the last pass's.
	r.info.autoReset = false;
	view.onGpuTime = (ms) => {
		if (performance.now() >= start) gpu.push(ms);
	};
	view.beforeRender = (now) => {
		before?.(now);
		if (now < end) {
			r.info.reset();
			if (now >= start) frames++;
			return true;
		}
		view.beforeRender = before;
		view.onGpuTime = undefined;
		const { calls, triangles } = r.info.render;
		r.info.autoReset = true;
		let meshes = 0;
		view.scene.traverse((o) => {
			if (o instanceof THREE.Mesh) meshes++;
		});
		gpu.sort((a, b) => a - b);
		const at = (q: number) => Math.round(gpu[Math.floor(q * (gpu.length - 1))] * 10) / 10;
		const timed = gpu.length > 0 ? { gpu: at(0.5), gpu90: at(0.9) } : {};
		const fps = Math.round(frames / 3);
		const pixels = [r.domElement.width, r.domElement.height];
		host.dataset['stats'] = JSON.stringify({ fps, ...timed, calls, triangles, meshes, pixels });
		const gpuText = gpu.length > 0 ? `gpu ${at(0.5)} ms (90%: ${at(0.9)})` : 'no gpu timer';
		said(
			`${fps} fps · ${gpuText} · ${calls} draw calls · ${triangles} triangles · ${meshes} meshes · ${pixels.join('×')} px`,
		);
		return false;
	};
	view.requestFrame();
}
