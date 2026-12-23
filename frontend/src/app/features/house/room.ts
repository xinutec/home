import {
	AfterViewInit,
	Component,
	ElementRef,
	NgZone,
	OnDestroy,
	inject,
	signal,
	viewChild,
} from '@angular/core';
import { HttpClient, HttpErrorResponse, HttpEventType } from '@angular/common/http';
import type { HttpResponse } from '@angular/common/http';
import { catchError, filter, forkJoin, map, of, tap } from 'rxjs';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { MatSlideToggleModule } from '@angular/material/slide-toggle';
import { ActivatedRoute } from '@angular/router';
import { scaffoldTitle } from '@xinutec/ui-scaffold';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

import { type Lightmap, decodeLightmap } from './bake-file';
import { LiveLight, addReflections, applyLightmap, showDaylight } from './baked-light';
import { withModels } from './assembly';
import type { HouseScene } from './house.model';
import { cameraFromQuery } from './camera';
import { GpuExposure, MeteredExposure } from './exposure';
import type { CameraQuery } from './camera';
import { buildInterior } from './room-builder';
import { fetchLastBake } from './house-bake';
import { bakeRoom, exportRoom, measureFrames, traceRoom } from './room-tools';
import type { Lit } from './lit-room';
import { Lamps } from './lamps';
import { MovingShadow } from './moving-shadow';
import { Occluders } from './occluders';
import { SlowFrames } from './frame-parts';
import { Dynamics, loadRapier } from './dynamics';
import { Movables } from './movables';
import { ProbeLight, lampRegions } from './probes';
import { overcastSky } from './sky';
import { ThreeView } from './three-view';
import { Joints } from './joints';
import { WalkControls } from './walk';
import { imageStage } from './image-stage';
import { PlanarReflections } from './planar';
import { FEATURES, type Feature, readFeature, readFeatures, writeFeature } from './view-settings';

/** Inflates a gzipped lightmap: the browser's own stream, no library. */
async function gunzip(bytes: Uint8Array): Promise<Uint8Array> {
	const stream = new Blob([bytes.slice()]).stream().pipeThrough(new DecompressionStream('gzip'));
	return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** The everyday view's exposure in baked light (the sky's zenith is 1): between
 *  what compare-view solves against keyframes 1 and 822 (180, 80). */
const BAKED_EXPOSURE = 150;
/** The log-average linear light the exposure brings to the screen's middle
 *  (`GpuExposure`): keyframe 1's view metered 0.00136, so the living room keeps about
 *  its fitted exposure, and the kitchen, metering ten times brighter, gets a tenth. */
const AUTO_KEY = 0.2;
/** AUTO_KEY in the evening: a lamp-lit room is darker than a daylit one, and a
 *  camera keeps it so. */
const EVENING_KEY = 0.1;
/** Milliseconds between frame-rate readouts. */
const FPS_READ_MS = 500;
/**
 * `/house/:room`: one room from inside, lit and in its materials.
 *
 * `?trace=N` is the physically based reference: lit only by the sky outside,
 * through the windows, and path-traced to N samples a pixel, after which the
 * canvas carries `data-traced`. Without it, the approximate everyday view.
 * `?tone=linear` drops the tone curve, so a pixel is exposure times radiance.
 */
@Component({
	selector: 'app-room',
	templateUrl: './room.html',
	styleUrl: './room.scss',
	imports: [MatButtonModule, MatIconModule, MatProgressBarModule, MatSlideToggleModule],
})
export class RoomPage implements AfterViewInit, OnDestroy {
	readonly empty = signal(false);
	readonly error = signal(false);
	readonly loading = signal(false);
	/** How much of the bake has come, in percent, while it downloads; else unknown
	 *  (the scene alone, or the room being built from it). */
	readonly progress = signal<number | undefined>(undefined);
	/** Walking the room in the first person (not while tracing or baking). */
	readonly walking = signal(false);
	/** A mouse and keys, not a finger: the hint says how to walk by them. */
	readonly mouse = typeof matchMedia === 'function' && matchMedia('(pointer: fine)').matches;
	/** Whether the walker has looked or moved yet: the hint shows until then. */
	readonly moved = signal(false);
	/** Frames a second while the view moves, the longest gap between frames shown, the
	 *  most CPU work one took; `idle` while still. */
	readonly fps = signal('');
	/** With `?stats`: what one frame costs, once measured. */
	readonly stats = signal('');
	/** The view's settings panel, open or not. */
	readonly settingsOpen = signal(false);
	/** Who is signed in here, once asked (`/api/me`): the view's slow frames are
	 *  sent only from a signed-in browser (`SlowFrames`). */
	readonly who = signal<{ signedIn: boolean; name?: string } | undefined>(undefined);
	/** Sign-in, coming back to this view as it was opened. */
	readonly signInUrl = `/login?return_to=${encodeURIComponent(location.pathname + location.search)}`;
	/** Which of the engine's features are on on this device (`view-settings`), and
	 *  the list the settings show; whether it draws the fine image. */
	readonly features = signal(readFeatures());
	readonly featureList = FEATURES;
	readonly fine = readFeature('fine');
	readonly room = inject(ActivatedRoute).snapshot.paramMap.get('room') ?? '';

	private http = inject(HttpClient);
	private zone = inject(NgZone);
	private host = viewChild.required<ElementRef<HTMLDivElement>>('canvas');
	private stick = viewChild.required<ElementRef<HTMLDivElement>>('stick');
	private crosshair = viewChild.required<ElementRef<HTMLDivElement>>('crosshair');
	private view?: ThreeView;
	/** The light as doors open and lamps switch, once a lightmap applies. */
	private liveLight?: LiveLight;
	/** The lamps, once a lightmap with their light applies. */
	private lamps?: Lamps;
	/** The moving things' shadows from the lamp lighting the view most, with the lamps. */
	private shadow?: MovingShadow;
	/** What the moving things shade what is near them by, by day, in the fast view
	 *  (the fine one's contact shading does it there). */
	private occluders?: Occluders;
	/** The lamps' light in rooms they are not in, once a lightmap with it applies. */
	private farLight?: ProbeLight;
	/** All the light probes' light, for what moves. */
	private movesLight?: ProbeLight;
	/** The reflections, to capture again when the light changes. */
	private recapture?: () => void;
	/** Whether the reflections are projected onto their room's box, a uniform
	 *  every reflecting surface shares. */
	private readonly boxedReflections = { value: readFeature('reflections') };
	/** The flat glossy panes (the TV) reflecting the room as it is, once lit. */
	private planar?: PlanarReflections;
	/** Whether the exposure follows the view as it is walked (`light`). */
	private exposureFollows = false;
	private readonly query: CameraQuery = cameraFromQuery(window.location.search);
	private fpsTimer = 0;

	constructor() {
		scaffoldTitle(() => (this.room ? this.room[0].toUpperCase() + this.room.slice(1) : 'Room'));
	}

	ngAfterViewInit(): void {
		const view = new ThreeView(this.host().nativeElement, this.zone, (r) => {
			// Linear still scales by the exposure; NoToneMapping would drop it too.
			r.toneMapping = this.query.linear ? THREE.LinearToneMapping : THREE.ACESFilmicToneMapping;
			r.outputColorSpace = THREE.SRGBColorSpace;
			r.shadowMap.enabled = true;
			r.shadowMap.type = THREE.PCFSoftShadowMap;
			r.toneMappingExposure = this.query.exposure ?? 1;
		});
		this.view = view;
		// Read twice a second, outside Angular; the page changes only when the text does.
		this.zone.runOutsideAngular(() => {
			this.fpsTimer = window.setInterval(() => {
				const r = view.frames.reading(performance.now());
				// The GPU's time where the browser can say it; else that it cannot.
				const gpu = view.gpu
					? r?.gpu === undefined
						? ''
						: ` · gpu ${r.gpu} ms`
					: ' · no gpu timer';
				const text = r
					? `${r.fps} fps · slowest ${r.slowest} ms · work ${r.work} ms${gpu}`
					: 'idle';
				if (text !== this.fps()) this.zone.run(() => this.fps.set(text));
			}, FPS_READ_MS);
		});
		if ((this.query.trace || this.query.export) && this.query.night) {
			// Night: nothing outside; the room is lit by its ceiling lights (buildInterior).
			view.scene.environment = null;
			view.scene.background = new THREE.Color(0, 0, 0);
		} else if (this.query.trace || this.query.export) {
			// The physical reference: the room lit by the sky outside, through its windows alone.
			const sky = view.own(overcastSky());
			view.scene.environment = sky;
			view.scene.background = sky;
		} else {
			// Light that has bounced around a room, for what the sun does not reach.
			const pmrem = new THREE.PMREMGenerator(view.renderer);
			view.scene.environment = view.own(pmrem.fromScene(new RoomEnvironment(), 0.04).texture);
			view.scene.environmentIntensity = 0.45;
			pmrem.dispose();
			view.scene.background = new THREE.Color(0xcfd8de); // overcast sky, through the windows
		}
		this.load();
	}

	/** A failed load is the error state, never "no such room": 404 alone is absent. */
	load(): void {
		this.loading.set(true);
		this.progress.set(undefined);
		this.error.set(false);
		this.empty.set(false);
		// The bake may be missing (404) or stale; either way the room is drawn without it.
		// Megabytes, most of the wait: the bar shows how much has come.
		const bake = this.http
			.get('/api/house/bake', {
				responseType: 'arraybuffer',
				reportProgress: true,
				observe: 'events',
			})
			.pipe(
				tap((e) => {
					if (e.type === HttpEventType.DownloadProgress && e.total)
						this.progress.set((100 * e.loaded) / e.total);
				}),
				filter((e): e is HttpResponse<ArrayBuffer> => e.type === HttpEventType.Response),
				map((r) => r.body ?? undefined),
				// Come: what is left (decoding, building) has no measure.
				tap(() => this.progress.set(undefined)),
				catchError(() => of(undefined)),
			);
		forkJoin([this.http.get<HouseScene>('/api/house'), bake]).subscribe({
			next: ([scene, baked]) => void this.open(withModels(scene), baked),
			error: (e) => {
				this.loading.set(false);
				if (e instanceof HttpErrorResponse && e.status === 404) this.empty.set(true);
				else this.error.set(true);
			},
		});
	}

	/** Hands the camera to a walker: from the room's own view, standing, unless the
	 *  URL placed the camera (a comparison with a photo keeps its exact pose). A tap
	 *  on a door or drawer opens it, or shuts it; on a lamp, switches it, and it is
	 *  evening while one is on (`?night`: every one, from the start; `?lamps=a,b`:
	 *  those); on a thing that can be picked up, picks it up, and a tap again lets it
	 *  go. */
	private async walk(view: ThreeView, joints: Joints, lit: Lit, scene: HouseScene): Promise<void> {
		const standing = !this.query.eye;
		const lamps = this.lamps;
		const canvas = view.renderer.domElement;
		// The one world the walker, the doors and the things are in, built once the
		// room is drawn. Its build time on the host, to measure (`data-physics`, ms).
		const physicsFrom = performance.now();
		const dynamics = view.own(
			new Dynamics(await loadRapier(), [...lit.meshes, ...lit.moving], joints.specs(), lit.walls),
		);
		joints.driveBy(dynamics);
		const movables = new Movables(
			view.scene,
			lit.movables,
			dynamics,
			this.movesLight,
			(r) => view.own(r),
			(key) => {
				const how = scene.furniture.find((f) => f.id === key)?.movable;
				if (!how) throw new Error(`${key} is not movable`);
				return how;
			},
			this.occluders,
		);
		// What moves takes the daylight by day, and every lamp at its weight.
		// The things' shade follows the light's direction where they are.
		const lightMoves = () => {
			this.movesLight?.show((source) =>
				source === undefined
					? lamps?.evening
						? [0, 0, 0]
						: [1, 1, 1]
					: (lamps?.weight(source) ?? [0, 0, 0]),
			);
			movables.relight();
		};
		lightMoves();
		// The lamp the moving things' shadows are cast from: the one lighting the eye most.
		let casting: string | undefined;
		let wasCarried = false;
		const show = () => {
			const brightest = this.features().shadows
				? lamps?.brightestAt(view.camera.position)
				: undefined;
			if (brightest !== casting) {
				casting = brightest;
				this.shadow?.aim(casting === undefined ? undefined : lamps?.source(casting));
			}
			this.liveLight?.show(
				(key) => joints.openness(key),
				(key) => lamps?.weight(key) ?? [0, 0, 0],
				lamps?.evening ? 0 : 1,
				casting,
			);
		};
		const host = this.host().nativeElement;
		// The fine image through the image stage, its exposure multiplied in its camera
		// pass; else the room straight to the screen, its exposure metered.
		const exposure =
			this.exposureFollows && this.fine
				? view.own(
						new GpuExposure(
							lamps?.evening ? EVENING_KEY : AUTO_KEY,
							view.renderer.toneMappingExposure,
						),
					)
				: undefined;
		if (exposure) view.renderer.toneMappingExposure = 1;
		const stage = this.fine
			? imageStage(
					view.renderer,
					view.scene,
					view.camera,
					host.clientWidth,
					host.clientHeight,
					exposure,
				)
			: undefined;
		const metered =
			this.exposureFollows && !this.fine
				? view.own(
						new MeteredExposure(
							view.renderer,
							view.scene,
							view.camera,
							lamps?.evening ? EVENING_KEY : AUTO_KEY,
							view.renderer.toneMappingExposure,
						),
					)
				: undefined;
		if (metered) view.afterRender = (now) => metered.update(now);
		view.beforeRender = (now) => {
			// The light that fills the room the eye is in, balanced to its daylight's colour.
			const light = this.movesLight;
			const room = light?.at(view.camera.position);
			if (light && room) stage?.balance(light.light(room), light.daylight(room));
			view.parts.mark('balance');
			// The world a step on, the doors and drawers in it, then drawn where it has them.
			const carried = movables.update(now, view.camera);
			view.parts.mark('physics');
			const opening = joints.update();
			view.parts.mark('doors');
			show();
			view.parts.mark('light');
			// The shadow map again only as the things move (and the frame they stop).
			this.shadow?.render(view.renderer, view.scene, () => movables.boxes(), carried || wasCarried);
			wasCarried = carried;
			view.parts.mark('shadow');
			this.planar?.draw(view.renderer, view.camera);
			view.parts.mark('panes');
			return opening || carried;
		};
		// The light all through: the lamps' glow, the windows, the lightmap, then what
		// the reflections see of it, and the exposure's aim.
		const switched = () => {
			if (!lamps) return;
			lamps.showGlow();
			this.farLight?.show((source) => (source === undefined ? [0, 0, 0] : lamps.weight(source)));
			lightMoves();
			showDaylight(view.scene, lamps.evening ? 0 : 1);
			// By day the things shade what is near them; in the evening the lamps cast.
			this.shadeByThings();
			show();
			this.recapture?.();
			stage?.aimExposure(lamps.evening ? EVENING_KEY : AUTO_KEY);
			metered?.aim(lamps.evening ? EVENING_KEY : AUTO_KEY);
			view.requestFrame();
		};
		if (lamps && this.query.night) lamps.allOn();
		for (const key of this.query.lamps ?? []) lamps?.toggle(key);
		if (lamps && (this.query.night || this.query.lamps)) switched();
		const caster = new THREE.Raycaster();
		const tapped = (x: number, y: number) => {
			const box = canvas.getBoundingClientRect();
			const ndc = new THREE.Vector2(
				((x - box.left) / box.width) * 2 - 1,
				-((y - box.top) / box.height) * 2 + 1,
			);
			caster.setFromCamera(ndc, view.camera);
			if (movables.holding) {
				movables.drop();
				view.requestFrame();
				return;
			}
			const thing = movables.pick(caster.ray, [...lit.meshes, ...lit.moving]);
			if (thing) {
				movables.hold(thing, view.camera);
				view.requestFrame();
				return;
			}
			const lamp = lamps?.pick(caster.ray);
			if (lamps && lamp) {
				lamps.toggle(lamp);
				switched();
				return;
			}
			const joint = joints.pick(caster.ray);
			if (!joint) return;
			joints.toggle(joint);
			view.requestFrame();
		};
		const walker = new WalkControls(
			view.camera,
			view.renderer.domElement,
			this.stick().nativeElement,
			dynamics,
			() => {
				if (!this.moved()) this.zone.run(() => this.moved.set(true));
				view.requestFrame();
			},
			standing,
			tapped,
			this.crosshair().nativeElement,
		);
		// Every shader the walk draws with, built before its first frame (the
		// moving things' and the meter's are new): built in a frame, they stalled it
		// 0.3-0.6 s on a phone.
		await view.renderer.compileAsync(view.scene, view.camera);
		await metered?.warm();
		view.useMover(walker);
		if (stage) view.useStage(stage);
		if (this.query.stats) {
			measureFrames(host, view, (text) => this.zone.run(() => this.stats.set(text)));
		}
		// Slow frames, to the server: what stutters on a phone, as it happens.
		const slow = view.own(new SlowFrames(this.room));
		view.onFrame = (ms, parts) => slow.frame(ms, parts);
		this.walking.set(true);
		canvas.dataset['physics'] = String(Math.round(performance.now() - physicsFrom));
		view.requestFrame();
	}

	/** Builds the room the scene describes, its atlas laid out to the bake's (where
	 *  each chart was baked), then walks it, or bakes, traces or exports it. A whole
	 *  bake lays its atlas out afresh. */
	private async open(scene: HouseScene, baked: ArrayBuffer | undefined): Promise<void> {
		const map = baked ? await decodeLightmap(baked, gunzip) : undefined;
		this.loading.set(false);
		const view = this.view;
		if (!view) return;
		const physical = !!this.query.trace || !!this.query.export;
		const fresh = !!this.query.bake && !this.query.since;
		const lit = buildInterior(
			view,
			scene,
			this.room,
			this.query,
			physical,
			fresh ? undefined : map?.layout,
		);
		if (!lit) this.empty.set(true);
		else if (physical || this.query.bake) await this.runTool(view, scene, lit, map);
		else {
			const joints = new Joints(scene, [...lit.meshes, ...lit.moving]);
			this.light(view, scene, lit, map);
			void this.walk(view, joints, lit, scene);
		}
		view.requestFrame();
	}

	/** What an e2e script asked for by the URL, in place of the walk (`room-tools`):
	 *  the scene exported, path-traced, or its light baked. */
	private async runTool(
		view: ThreeView,
		scene: HouseScene,
		lit: Lit,
		map: Lightmap | undefined,
	): Promise<void> {
		const { export: exported, trace, bake: samples } = this.query;
		const host = this.host().nativeElement;
		const last = samples && this.query.since && map ? await fetchLastBake(map) : undefined;
		// Left while it loaded.
		if (this.view !== view) return;
		this.zone.runOutsideAngular(() => {
			if (exported) exportRoom(host, view, !!this.query.night);
			else if (trace) traceRoom(host, view, trace);
			else if (samples)
				bakeRoom(host, view, scene, lit, {
					samples,
					since: last,
					shutOnly: !!this.query.shut,
					stages: !!this.query.stages,
				});
		});
	}

	/** Lights the room from its lightmap, if one came and it is for this room as built;
	 *  else it keeps the approximate light. */
	private light(view: ThreeView, scene: HouseScene, lit: Lit, map: Lightmap | undefined): void {
		const texture = map && applyLightmap(view.scene, lit, map);
		const applied = !!texture;
		// The lamps can light the room only from a bake that has their light.
		if (map && texture && map.lamps.length > 0) {
			this.lamps = new Lamps(scene, lit.meshes);
			// Before the reflections copy the materials: each glowing part glows alone.
			for (const m of this.lamps.ownMaterials()) view.own(m);
			this.shadow = view.own(new MovingShadow());
		}
		if (map && texture && (map.joints.length > 0 || map.lamps.length > 0))
			this.liveLight = view.own(
				new LiveLight(view.renderer, view.scene, texture, map.joints, map.lamps, map.pairs),
			);
		if (map && texture && map.probes.length > 0) {
			// A room's surfaces take only the lamps of other rooms: the rest is their
			// lightmap's.
			const lampRoom = new Map(lampRegions(scene).map((l) => [l.key, l.room]));
			this.farLight = view.own(
				new ProbeLight(map.probes, (g) => g.lamp !== undefined && lampRoom.get(g.lamp) !== g.room),
			);
			this.movesLight = view.own(new ProbeLight(map.probes, () => true));
			// The doors and drawers, not in the lightmap, as what is picked up.
			for (const m of lit.moving) this.movesLight.dress(m, (r) => view.own(r));
		}
		if (applied) {
			if (lit.movables.length > 0 && !this.fine) {
				this.occluders = new Occluders();
				this.shadeByThings();
			}
			const reflections = addReflections(
				view.renderer,
				view.scene,
				lit,
				this.farLight,
				this.shadow,
				this.occluders,
				this.boxedReflections,
			);
			for (const t of reflections.owned) view.own(t);
			this.recapture = reflections.recapture;
			this.planar = view.own(new PlanarReflections(scene, view.scene, lit.meshes));
			this.planar.show(this.features().planar);
		}
		view.renderer.toneMappingExposure = this.query.exposure ?? (applied ? BAKED_EXPOSURE : 1);
		// The exposure follows the view (`GpuExposure`, in the image stage) unless
		// the URL fixed it; without float targets, it stays as fitted.
		this.exposureFollows =
			applied &&
			this.query.exposure === undefined &&
			view.renderer.extensions.has('EXT_color_buffer_float');
		view.requestFrame();
	}

	/** Switches `feature` on or off, kept on this device: at once, or by reloading
	 *  the page where it changes how the view is built. */
	setFeature(feature: Feature, on: boolean): void {
		writeFeature(feature, on);
		if (FEATURES.find((f) => f.feature === feature)?.reload) {
			location.reload();
			return;
		}
		this.features.update((f) => ({ ...f, [feature]: on }));
		this.shadeByThings();
		this.boxedReflections.value = this.features().reflections;
		this.planar?.show(this.features().planar);
		this.view?.requestFrame();
	}

	/** The things' daylight shade as the settings and the hour have it: by day only,
	 *  the lamps casting in the evening. */
	private shadeByThings(): void {
		if (!this.occluders) return;
		const f = this.features();
		this.occluders.on = f.occlusion && !this.lamps?.evening;
		this.occluders.directional = f.directional;
	}

	/** Opens or closes the view's settings; opening asks who is signed in. */
	toggleSettings(): void {
		const open = !this.settingsOpen();
		this.settingsOpen.set(open);
		if (!open) return;
		this.http.get<{ signedIn: boolean; name?: string }>('/api/me').subscribe({
			next: (me) => this.who.set(me),
			error: (e: unknown) => console.warn('could not ask who is signed in', e),
		});
	}

	ngOnDestroy(): void {
		window.clearInterval(this.fpsTimer);
		this.view?.dispose();
		this.view = undefined;
	}
}
