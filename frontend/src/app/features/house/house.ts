import {
	AfterViewInit,
	Component,
	ElementRef,
	NgZone,
	OnDestroy,
	inject,
	isDevMode,
	signal,
	viewChild,
} from '@angular/core';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatProgressBarModule } from '@angular/material/progress-bar';
import { RouterLink } from '@angular/router';
import * as THREE from 'three';

import type { FittedRooms } from '../../../../../src/wire';
import { withModels } from './assembly';
import type { HouseScene, WallOpening } from './house.model';
import { bounds, roomPerimeter, segments, wallPanels } from './scene-geometry';
import type { Pt, WallSeg } from './scene-geometry';
import { ThreeView } from './three-view';

const WALL_COLOR = 0xb9b7bd;
const RED_COLOR = 0xff5252;
const FLOOR_COLOR = 0x1b1f24;
const DEFAULT_FURNITURE = '#9e9e9e';

@Component({
	selector: 'app-house',
	templateUrl: './house.html',
	styleUrl: './house.scss',
	imports: [MatButtonModule, MatIconModule, MatProgressBarModule, RouterLink],
})
export class House implements AfterViewInit, OnDestroy {
	readonly empty = signal(false);
	readonly error = signal(false);
	readonly loading = signal(false);
	/** The named rooms, each a way into its room view. */
	readonly rooms = signal<string[]>([]);
	/** Those of them fitted from photos: each a second way in, as photographed. */
	readonly fitted = signal<ReadonlySet<string>>(new Set());

	private http = inject(HttpClient);
	private zone = inject(NgZone);
	private host = viewChild.required<ElementRef<HTMLDivElement>>('canvas');

	private view?: ThreeView;
	/** Metres what is added is raised: the floor of the room being drawn. */
	private lift = 0;

	ngAfterViewInit(): void {
		this.initThree();
		this.load();
	}

	/** Fetch and build the scene. A failed load renders as the error+retry
	 *  state — never as "no house layout yet": offline or a 500 must stay
	 *  distinguishable from a genuinely absent scene (which is the 404 case). */
	load(): void {
		this.loading.set(true);
		this.error.set(false);
		this.empty.set(false);
		this.http.get<HouseScene>('/api/house').subscribe({
			next: (scene) => {
				this.loading.set(false);
				this.buildHouse(withModels(scene));
				this.loadFitted();
			},
			error: (e) => {
				this.loading.set(false);
				if (e instanceof HttpErrorResponse && e.status === 404) this.empty.set(true);
				else this.error.set(true);
			},
		});
	}

	ngOnDestroy(): void {
		this.view?.dispose();
	}

	/** Asks which rooms can be walked as photographed. Not knowing is no failure of
	 *  the house: those ways in are then not offered. */
	private loadFitted(): void {
		this.http.get<FittedRooms | null>('/api/house/fitted').subscribe({
			next: (f) => this.fitted.set(new Set(f?.rooms ?? [])),
			error: (e: unknown) => console.warn('could not ask which rooms are fitted from photos', e),
		});
	}

	private initThree(): void {
		const view = new ThreeView(this.host().nativeElement, this.zone);
		this.view = view;
		view.scene.background = new THREE.Color(0x101418);
		view.camera.position.set(6, 6, 8);
		view.scene.add(new THREE.AmbientLight(0xffffff, 0.8));
		const dir = new THREE.DirectionalLight(0xffffff, 1.0);
		dir.position.set(5, 10, 7);
		view.scene.add(dir);
		const grid = new THREE.GridHelper(20, 20, 0x2a2f36, 0x20242a);
		view.own(grid);
		view.scene.add(grid);
		view.requestFrame();
	}

	private buildHouse(scene: HouseScene): void {
		const h = scene.height;
		const wallMat = this.own(
			new THREE.MeshStandardMaterial({
				color: WALL_COLOR,
				transparent: true,
				opacity: 0.35,
				side: THREE.DoubleSide,
			}),
		);
		// A `?red=14,5` URL param tints those walls (by GLOBAL index — walls are
		// counted across the rooms in order) semi-transparent red, same opacity.
		const red = this.redWalls();
		const redMat = this.own(
			new THREE.MeshStandardMaterial({
				color: RED_COLOR,
				transparent: true,
				opacity: 0.35,
				side: THREE.DoubleSide,
			}),
		);

		// Each room is its own outline: render its walls (cut by its openings) and
		// its floor. A wall shared between two rooms is simply drawn by each of them.
		let n = 0;
		const allPts: Pt[] = [];
		for (const room of scene.rooms ?? []) {
			this.lift = room.floor ?? 0;
			const pts = roomPerimeter(room);
			allPts.push(...pts);
			const ops = room.openings ?? [];
			segments(pts).forEach((s, i) => {
				this.renderWall(
					s,
					ops.filter((o) => o.wall === i),
					h,
					red.has(n) ? redMat : wallMat,
				);
				if (isDevMode()) {
					// Number each wall (global index) so you can say "change wall 7".
					const label = this.numberSprite(String(n));
					label.position.set((s.ax + s.bx) / 2, h * 0.5, (s.az + s.bz) / 2);
					this.add(label);
				}
				n++;
			});
			this.addFloor(pts);
		}
		this.lift = 0;
		this.empty.set(n === 0);
		this.rooms.set((scene.rooms ?? []).flatMap((r) => (r.name ? [r.name] : [])));

		// Furniture as coloured boxes (world coordinates).
		for (const f of scene.furniture ?? []) {
			const mat = this.own(new THREE.MeshStandardMaterial({ color: f.color ?? DEFAULT_FURNITURE }));
			const mesh = new THREE.Mesh(this.own(new THREE.BoxGeometry(f.w, f.h, f.d)), mat);
			mesh.position.set(f.cx, (f.y0 ?? 0) + f.h / 2, f.cz);
			this.add(mesh);
		}

		this.frameBounds(allPts);
		this.requestFrame();
	}

	// A camera-facing number on a dark disc — drawn to a canvas, used as a sprite
	// texture. depthTest off + high renderOrder so it's never hidden by walls.
	private numberSprite(text: string): THREE.Sprite {
		const px = 128;
		const canvas = document.createElement('canvas');
		canvas.width = canvas.height = px;
		const ctx = canvas.getContext('2d')!;
		ctx.fillStyle = 'rgba(16,20,24,0.88)';
		ctx.beginPath();
		ctx.arc(px / 2, px / 2, px * 0.42, 0, Math.PI * 2);
		ctx.fill();
		ctx.fillStyle = '#ffd166';
		ctx.font = `bold ${px * 0.52}px sans-serif`;
		ctx.textAlign = 'center';
		ctx.textBaseline = 'middle';
		ctx.fillText(text, px / 2, px / 2);
		const tex = this.own(new THREE.CanvasTexture(canvas));
		tex.anisotropy = 4;
		const sprite = new THREE.Sprite(
			this.own(new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false })),
		);
		sprite.scale.setScalar(0.45);
		sprite.renderOrder = 999;
		return sprite;
	}

	// Wall indices to tint red, from the `?red=14,5` query param (debug marking).
	private redWalls(): Set<number> {
		const raw = new URLSearchParams(window.location.search).get('red') ?? '';
		return new Set(
			raw
				.split(',')
				.map((s) => parseInt(s.trim(), 10))
				.filter((n) => !Number.isNaN(n)),
		);
	}

	// Render one wall segment, cut by its openings (see wallPanels).
	private renderWall(s: WallSeg, ops: WallOpening[], h: number, mat: THREE.Material): void {
		const len = Math.hypot(s.bx - s.ax, s.bz - s.az);
		if (len < 1e-6) return;
		for (const p of wallPanels(len, ops, h)) this.addWallPanel(s, len, p.a0, p.a1, p.yb, p.yt, mat);
	}

	// One rectangular slab of a wall, spanning [a0,a1] along the segment (metres
	// from its start) and [yb,yt] vertically. Used to build piers/lintels/sills
	// around openings.
	private addWallPanel(
		s: WallSeg,
		len: number,
		a0: number,
		a1: number,
		yb: number,
		yt: number,
		mat: THREE.Material,
	): void {
		const w = a1 - a0;
		const ht = yt - yb;
		if (w < 1e-6 || ht < 1e-6) return;
		const dx = (s.bx - s.ax) / len;
		const dz = (s.bz - s.az) / len;
		const along = (a0 + a1) / 2;
		// A flat plane (no thickness); rotated about Y so its width runs along the
		// wall, height stays vertical, normal points across the wall. Double-sided
		// material shows it from inside and out.
		const mesh = new THREE.Mesh(this.own(new THREE.PlaneGeometry(w, ht)), mat);
		mesh.position.set(s.ax + dx * along, (yb + yt) / 2, s.az + dz * along);
		mesh.rotation.y = -Math.atan2(s.bz - s.az, s.bx - s.ax);
		this.add(mesh);
	}

	private addFloor(pts: Pt[]): void {
		if (pts.length < 3) return;
		const shape = new THREE.Shape();
		shape.moveTo(pts[0].x, pts[0].z);
		for (const p of pts.slice(1)) shape.lineTo(p.x, p.z);
		const geom = this.own(new THREE.ShapeGeometry(shape));
		geom.rotateX(Math.PI / 2); // XY shape → XZ floor plane
		const mesh = new THREE.Mesh(
			geom,
			this.own(new THREE.MeshStandardMaterial({ color: FLOOR_COLOR, side: THREE.DoubleSide })),
		);
		mesh.position.y = -0.01;
		this.add(mesh);
	}

	private frameBounds(pts: Pt[]): void {
		const b = bounds(pts);
		const view = this.view;
		if (!b || !view) return;
		view.controls.target.set(b.cx, 1, b.cz);
		view.camera.position.set(b.cx + b.span * 0.9, b.span * 0.9, b.cz + b.span * 1.2);
		view.controls.update();
	}

	/** Kept for disposal when the page closes. */
	private own<T extends { dispose(): void }>(resource: T): T {
		return this.view ? this.view.own(resource) : resource;
	}

	/** Adds `object`, raised onto the storey being drawn (`lift`). */
	private add(object: THREE.Object3D): void {
		object.position.y += this.lift;
		this.view?.scene.add(object);
	}

	private requestFrame(): void {
		this.view?.requestFrame();
	}
}
