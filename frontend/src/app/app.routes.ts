import { Routes } from '@angular/router';
import { EnvironmentPage } from './features/environment/environment';
import { FittedPage } from './features/house/fitted';
import { House } from './features/house/house';
import { RoomPage } from './features/house/room';
import { UsagePage } from './features/usage/usage';

export const routes: Routes = [
	{ path: '', pathMatch: 'full', redirectTo: 'environment' },
	// Peer main screens the view menu switches between, none above another.
	{
		path: 'environment',
		title: 'Home · environment',
		component: EnvironmentPage,
		data: { top: true },
	},
	{ path: 'claude', title: 'Home · Claude usage', component: UsagePage, data: { top: true } },
	{ path: 'house', title: 'Home · house', component: House, data: { top: true } },
	{ path: 'house/:room', title: 'Home · room', component: RoomPage, data: { up: '/house' } },
	// The same room as photographed: a second way into it from the house.
	{
		path: 'house/:room/fitted',
		title: 'Home · room from photos',
		component: FittedPage,
		data: { up: '/house' },
	},
	{ path: '**', redirectTo: 'environment' },
];
