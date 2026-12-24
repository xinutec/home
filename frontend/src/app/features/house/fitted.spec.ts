import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { ActivatedRoute, convertToParamMap, provideRouter } from '@angular/router';
import { describe, expect, it } from 'vitest';

import { FittedPage } from './fitted';

function setup(room = 'dining') {
	TestBed.configureTestingModule({
		imports: [FittedPage],
		providers: [
			provideHttpClient(),
			provideHttpClientTesting(),
			provideRouter([]),
			{
				provide: ActivatedRoute,
				useValue: { snapshot: { paramMap: convertToParamMap({ room }) } },
			},
		],
	});
	const fixture = TestBed.createComponent(FittedPage);
	// No detectChanges(): ngAfterViewInit would take a WebGL 2 canvas and a worker
	// the test environment has not. The load states are exercised through load().
	const http = TestBed.inject(HttpTestingController);
	return { cmp: fixture.componentInstance, http };
}

describe('FittedPage load states', () => {
	it('asks for the file of the room in the address', () => {
		const { cmp, http } = setup('living');
		cmp.load();
		expect(cmp.loading()).toBe(true);
		const asked = http.expectOne('/api/house/fitted/living');
		expect(asked.request.responseType).toBe('arraybuffer');
	});

	it('keeps a name in one piece of the path, whatever is in it', () => {
		const { cmp, http } = setup('../house');
		cmp.load();
		http.expectOne('/api/house/fitted/..%2Fhouse');
	});

	it('shows a 404 as no photos of the room yet, not as a failure', () => {
		const { cmp, http } = setup();
		cmp.load();
		http
			.expectOne('/api/house/fitted/dining')
			.flush(new ArrayBuffer(0), { status: 404, statusText: 'Not Found' });
		expect(cmp.loading()).toBe(false);
		expect(cmp.empty()).toBe(true);
		expect(cmp.error()).toBe(false);
	});

	it('shows a server failure, and being offline, as the error state, never as no photos', () => {
		const { cmp, http } = setup();
		cmp.load();
		http
			.expectOne('/api/house/fitted/dining')
			.flush(new ArrayBuffer(0), { status: 500, statusText: 'Server Error' });
		expect(cmp.loading()).toBe(false);
		expect(cmp.error()).toBe(true);
		expect(cmp.empty()).toBe(false);
		cmp.load();
		http.expectOne('/api/house/fitted/dining').error(new ProgressEvent('error'));
		expect(cmp.error()).toBe(true);
		expect(cmp.empty()).toBe(false);
	});

	it('fetches again on a retry, the error cleared while it loads', () => {
		const { cmp, http } = setup();
		cmp.load();
		http
			.expectOne('/api/house/fitted/dining')
			.flush(new ArrayBuffer(0), { status: 500, statusText: 'Server Error' });
		cmp.load();
		expect(cmp.error()).toBe(false);
		expect(cmp.loading()).toBe(true);
		http.expectOne('/api/house/fitted/dining');
	});

	it('names the room in the bar as the one from photos', () => {
		const { cmp } = setup('dining');
		expect(cmp.room).toBe('dining');
	});
});
