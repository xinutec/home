import {
	AfterViewInit,
	Component,
	DestroyRef,
	ElementRef,
	NgZone,
	OnDestroy,
	inject,
	signal,
	viewChild,
} from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { HttpClient, HttpErrorResponse, HttpEventType } from '@angular/common/http';
import type { HttpResponse } from '@angular/common/http';
import { filter, map, tap } from 'rxjs';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { ActivatedRoute } from '@angular/router';
import { scaffoldTitle } from '@xinutec/ui-scaffold';
import * as THREE from 'three';

import { cameraFromQuery } from './camera';
import type { CameraQuery } from './camera';
import type { FittedRoom } from './fitted-file';
import { FittedFooting, firstView } from './fitted-footing';
import { FittedView } from './fitted-view';
import type { FromFitted, ToFitted } from './fitted.worker';
import { FrameRate } from './frame-rate';
import { WalkControls } from './walk';

/** Degrees the eye sees up and down: on an upright phone wide, to see a room and
 *  not a wall, as the model's walk is; on a screen wider than tall about what the
 *  photos saw, past which the Gaussians' edges of the picture stretch. */
const FOV_UPRIGHT = 75;
const FOV_WIDE = 60;
/** How far the eye turns (the change of the way it looks, a unit long) or moves
 *  (metres) before the Gaussians are ordered again for it. */
const TURNED = 0.02;
const STEPPED = 0.05;
/** Milliseconds between frame-rate readouts. */
const FPS_READ_MS = 500;

/**
 * `/house/:room/fitted`: a room as photographed, walked through. Not the measured
 * model `/house/:room` draws: Gaussians observe fitted to photos of the room, in the
 * light of the day they were taken (`/api/house/fitted/:room`, `fitted-file`). The
 * walk is the model's (`WalkControls`), kept to where the room was photographed
 * from (`FittedFooting`). The room is in its own frame, not the house's, so each is
 * walked on its own.
 *
 * `?eye=x,y,z&look=x,y,z&fov=deg` places the eye, as the model's view takes it: for
 * a picture from a known spot.
 */
@Component({
	selector: 'app-fitted',
	templateUrl: './fitted.html',
	// The walk's own parts (stick, hint, readout, load states) are the room view's.
	styleUrls: ['./room.scss', './fitted.scss'],
	imports: [MatButtonModule, MatIconModule, MatProgressBarModule],
})
export class FittedPage implements AfterViewInit, OnDestroy {
	readonly room = inject(ActivatedRoute).snapshot.paramMap.get('room') ?? '';
	readonly loading = signal(false);
	/** How much of the room's file has come, in percent, while it downloads; else
	 *  unknown (unpacking it, ordering it). */
	readonly progress = signal<number | undefined>(undefined);
	/** A failed load: never "no photos", which is the 404 alone (`empty`). */
	readonly error = signal(false);
	readonly empty = signal(false);
	/** The browser has not the WebGL 2 to draw the room with (`FittedView`). */
	readonly undrawable = signal(false);
	/** The room is drawn and can be walked. */
	readonly walking = signal(false);
	/** Whether the walker has looked or moved yet: the hint shows until then. */
	readonly moved = signal(false);
	/** A mouse and keys, not a finger: the hint says how to walk by them. */
	readonly mouse = typeof matchMedia === 'function' && matchMedia('(pointer: fine)').matches;
	/** Frames a second while the view moves and the longest gap between two; nothing
	 *  while still. */
	readonly fps = signal('');

	private http = inject(HttpClient);
	private zone = inject(NgZone);
	private destroyed = inject(DestroyRef);
	private canvas = viewChild.required<ElementRef<HTMLCanvasElement>>('canvas');
	private stick = viewChild.required<ElementRef<HTMLDivElement>>('stick');
	private readonly query: CameraQuery = cameraFromQuery(window.location.search);

	private view?: FittedView;
	private worker?: Worker;
	private camera?: THREE.PerspectiveCamera;
	private walker?: WalkControls;
	private resizes?: ResizeObserver;
	/** The focal length the room was fitted at, pixels. */
	private fitted = 0;
	/** Where the eye was, and the way it looked, when the last order was asked for;
	 *  and whether that order is still to come. */
	private orderedFrom?: { eye: THREE.Vector3; look: THREE.Vector3 };
	private ordering = false;
	private readonly looks = new THREE.Vector3();
	private readonly frames = new FrameRate();
	private pending = false;
	private raf = 0;
	/** When the last frame was shown, and whether it asked for the next straight on:
	 *  then the next one's gap is what the eye sees. */
	private shownAt?: number;
	private followed = false;
	private fpsTimer = 0;

	constructor() {
		scaffoldTitle(() =>
			this.room ? `${this.room[0].toUpperCase()}${this.room.slice(1)}, from photos` : 'Room',
		);
	}

	ngAfterViewInit(): void {
		const canvas = this.canvas().nativeElement;
		if (!this.begin(canvas)) return;
		const worker = new Worker(new URL('./fitted.worker', import.meta.url), { type: 'module' });
		worker.onmessage = (m: MessageEvent<FromFitted>) => this.heard(m.data);
		this.worker = worker;
		canvas.addEventListener('webglcontextlost', this.lost);
		canvas.addEventListener('webglcontextrestored', this.restored);
		this.resizes = new ResizeObserver(() => this.requestFrame());
		this.resizes.observe(canvas);
		// Read twice a second, outside Angular; the page changes only when the text does.
		this.zone.runOutsideAngular(() => {
			this.fpsTimer = window.setInterval(() => {
				const r = this.frames.reading(performance.now());
				const text = r ? `${r.fps} fps · slowest ${r.slowest} ms` : '';
				if (text !== this.fps()) this.fps.set(text);
			}, FPS_READ_MS);
		});
		this.load();
	}

	/** Fetches the room's file and hands it on to be unpacked. A failed load is the
	 *  error state, never "no photos": a 404 alone is that. */
	load(): void {
		this.loading.set(true);
		this.progress.set(undefined);
		this.error.set(false);
		this.empty.set(false);
		this.http
			.get(`/api/house/fitted/${encodeURIComponent(this.room)}`, {
				responseType: 'arraybuffer',
				reportProgress: true,
				observe: 'events',
			})
			.pipe(
				// Megabytes, most of the wait: the bar shows how much has come.
				tap((e) => {
					if (e.type === HttpEventType.DownloadProgress && e.total)
						this.progress.set((100 * e.loaded) / e.total);
				}),
				filter((e): e is HttpResponse<ArrayBuffer> => e.type === HttpEventType.Response),
				map((r) => r.body),
				// Leaving the page stops the download.
				takeUntilDestroyed(this.destroyed),
			)
			.subscribe({
				next: (file) => {
					// Come: what is left (unpacking, the first order) has no measure.
					this.progress.set(undefined);
					if (file && this.worker) {
						const unpack: ToFitted = { file };
						this.worker.postMessage(unpack, [file]);
					} else this.failed('the room came with no file');
				},
				error: (e: unknown) => {
					this.loading.set(false);
					if (e instanceof HttpErrorResponse && e.status === 404) this.empty.set(true);
					else this.error.set(true);
				},
			});
	}

	ngOnDestroy(): void {
		window.clearInterval(this.fpsTimer);
		cancelAnimationFrame(this.raf);
		this.resizes?.disconnect();
		const canvas = this.canvas().nativeElement;
		canvas.removeEventListener('webglcontextlost', this.lost);
		canvas.removeEventListener('webglcontextrestored', this.restored);
		this.walker?.dispose();
		this.worker?.terminate();
		this.worker = undefined;
		this.view?.dispose();
		this.view = undefined;
	}

	/** Takes the canvas to draw with; false, saying so on the page, where the
	 *  browser cannot. */
	private begin(canvas: HTMLCanvasElement): boolean {
		try {
			this.view = new FittedView(canvas);
			return true;
		} catch (e) {
			console.warn('the fitted room cannot be drawn here', e);
			this.undrawable.set(true);
			return false;
		}
	}

	/** What the worker sends: the room unpacked, an order for it, or why not. */
	private heard(message: FromFitted): void {
		const view = this.view;
		if (!view) return;
		if ('error' in message) this.failed(message.error);
		else if ('room' in message) this.open(view, message.room);
		else {
			view.order(message.order);
			this.ordering = false;
			// The first order: there is a picture now, and it can be walked.
			if (this.loading()) {
				this.loading.set(false);
				this.walking.set(true);
			}
			this.requestFrame();
		}
	}

	/** Gives the room to the view, and the eye to a walker: where a photo was taken
	 *  (`firstView`), unless the URL placed it. A room loaded again (the browser took
	 *  the GPU back) keeps its walker. */
	private open(view: FittedView, room: FittedRoom): void {
		try {
			view.load(room.rows, room.count);
		} catch (e) {
			this.failed(e instanceof Error ? e.message : 'the room could not be drawn');
			return;
		}
		this.fitted = room.focal;
		this.orderedFrom = undefined;
		this.ordering = false;
		if (!this.camera) {
			const camera = new THREE.PerspectiveCamera();
			const footing = new FittedFooting(room.outline, room.stands, room.eye[1]);
			const first = firstView(room, footing);
			const eye = this.query.eye ?? first.eye;
			const look = this.query.look ?? [
				eye[0] + first.look[0],
				eye[1] + first.look[1],
				eye[2] + first.look[2],
			];
			camera.position.set(...eye);
			camera.lookAt(...look);
			this.camera = camera;
			this.walker = new WalkControls(
				camera,
				this.canvas().nativeElement,
				this.stick().nativeElement,
				footing,
				() => {
					if (!this.moved()) this.moved.set(true);
					this.requestFrame();
				},
				// Not `standing`: that takes the model's angle of view, and this has its own.
				false,
			);
		}
		this.requestFrame();
	}

	private failed(why: string): void {
		console.warn(`the fitted room “${this.room}” could not be shown: ${why}`);
		this.loading.set(false);
		this.error.set(true);
	}

	/** Drawn on demand: a look, a step, a new order or a new size each ask for a
	 *  frame, and a still room costs nothing. */
	private requestFrame(): void {
		if (this.pending || !this.view) return;
		this.pending = true;
		this.zone.runOutsideAngular(() => {
			this.raf = requestAnimationFrame((shown) => this.frame(shown));
		});
	}

	private frame(shown: number): void {
		this.pending = false;
		const { view, camera } = this;
		if (!view || !camera) return;
		const start = performance.now();
		const gap = this.followed && this.shownAt !== undefined ? shown - this.shownAt : undefined;
		this.shownAt = shown;
		const moving = this.walker?.update() ?? false;
		view.resize();
		camera.updateMatrixWorld();
		const look = camera.getWorldDirection(this.looks);
		this.reorder(camera.position, look);
		const fov = this.query.fov ?? (view.aspect < 1 ? FOV_UPRIGHT : FOV_WIDE);
		view.draw(camera.matrixWorldInverse.elements, THREE.MathUtils.degToRad(fov), this.fitted);
		// Where the picture is from, for whoever reads the page from outside (a test).
		const data = this.canvas().nativeElement.dataset;
		data['eye'] = camera.position
			.toArray()
			.map((v) => v.toFixed(3))
			.join(',');
		data['look'] = look
			.toArray()
			.map((v) => v.toFixed(3))
			.join(',');
		const end = performance.now();
		if (view.ready) this.frames.frame(end, end - start, gap);
		this.followed = moving;
		if (moving) this.requestFrame();
	}

	/** Asks for a new order where the eye has turned or moved enough to change it,
	 *  one at a time: the next is asked from where the eye is by then. */
	private reorder(eye: THREE.Vector3, look: THREE.Vector3): void {
		if (this.ordering || !this.worker) return;
		const from = this.orderedFrom;
		if (from && from.look.distanceTo(look) <= TURNED && from.eye.distanceTo(eye) <= STEPPED) return;
		this.ordering = true;
		this.orderedFrom = { eye: eye.clone(), look: look.clone() };
		const order: ToFitted = { eye: [eye.x, eye.y, eye.z], look: [look.x, look.y, look.z] };
		this.worker.postMessage(order);
	}

	/** The browser took the GPU back (a phone does, of a page long in the
	 *  background): nothing drawn is left. It says when it may be drawn again. */
	private readonly lost = (e: Event): void => {
		e.preventDefault();
		cancelAnimationFrame(this.raf);
		this.pending = false;
		this.view = undefined;
		this.walking.set(false);
	};

	private readonly restored = (): void => {
		if (this.begin(this.canvas().nativeElement)) this.load();
	};
}
