import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { buildHouse } from './build-house';
import { editedCells } from './edits';
import type { HouseScene } from './house.model';
import { litRoom, surfacesOf } from './lit-room';
import { MaterialLibrary } from './materials';

/** A 6 m square room with a cabinet at (1, 1), its one door hinged, and a jar in
 *  a printed label across from it at (5, 5). */
const scene = (door: string, label: string): HouseScene =>
	({
		height: 2.4,
		rooms: [
			{
				name: 'room',
				start: [0, 0],
				walls: [
					[0, 6],
					[90, 6],
					[90, 6],
					[90, 6],
				],
			},
		],
		materials: {
			carcass: { color: '#888888' },
			door: { color: door },
			label: { color: label, image: 'x.jpg' },
		},
		furniture: [
			{
				id: 'cabinet',
				cx: 1,
				cz: 1,
				w: 0.6,
				d: 0.4,
				h: 0.8,
				material: 'carcass',
				parts: [
					{ id: 'body', size: [0.6, 0.8, 0.36], at: [0, 0.4, -0.02] },
					{
						id: 'door',
						size: [0.6, 0.8, 0.02],
						at: [0, 0.4, 0.19],
						material: 'door',
						joint: { type: 'hinge', pivot: [-0.3, 0.4, 0.2], range: [0, -90] },
					},
				],
			},
			{
				id: 'jar',
				cx: 5,
				cz: 5,
				w: 0.2,
				d: 0.2,
				h: 0.3,
				y0: 1,
				material: 'label',
				parts: [
					{
						id: 'body',
						size: [0.2, 0.3, 0.2],
						at: [0, 0.15, 0],
						shape: 'lathe',
						profile: [
							[1, 0],
							[1, 1],
						],
					},
				],
			},
		],
	}) as unknown as HouseScene;

function surfaces(door = '#aa0000', label = '#444444') {
	const stage = { scene: new THREE.Scene(), own: <T>(r: T) => r };
	const s = scene(door, label);
	buildHouse(stage, s, new MaterialLibrary(stage.own, false), false, false);
	const lit = litRoom(stage, s);
	expect(lit.moving.length, 'the door moves').toBeGreaterThan(0);
	return surfacesOf(lit);
}

describe('surfacesOf', () => {
	const cabinet = new THREE.Vector3(1, 0.4, 1);
	const jar = new THREE.Vector3(5, 1.15, 5);

	it('finds no edit in the same house built twice', () => {
		expect(editedCells(surfaces(), surfaces(), 0.75).size).toBe(0);
	});

	it('finds a door painted anew: it stands in the light, though not in the lightmap', () => {
		const cells = editedCells(surfaces(), surfaces('#00aa00'), 0.75);
		expect(cells.has(cabinet)).toBe(true);
		expect(cells.has(jar)).toBe(false);
	});

	it('finds a jar whose picture has another mean colour, though it is drawn on white', () => {
		const cells = editedCells(surfaces(), surfaces('#aa0000', '#bbbbbb'), 0.75);
		expect(cells.has(jar)).toBe(true);
		expect(cells.has(cabinet)).toBe(false);
	});
});
