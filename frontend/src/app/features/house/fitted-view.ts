import { ROW_FLOATS } from './fitted-file';

/** Gaussians a row of the data texture, four texels each: 2048 texels across,
 *  the width every WebGL 2 has. */
const ACROSS = 512;
/** A canvas pixel is no finer than this many to a CSS pixel: a phone's three is
 *  over twice the pixels to fill, and the photos the room was fitted to are coarser
 *  than either. */
const FINEST = 2;

/**
 * Each Gaussian a quad that covers it on the screen, as observe fits them
 * (`splat_raster.py`, and its `splat_view.html`, which this is): its 3 × 3 spread
 * projected to the screen's plane where it lies, `uWider` added, shown out to
 * where it is 1/255, no more opaque than 0.99.
 */
const VERTEX = `#version 300 es
precision highp float; precision highp int; precision highp sampler2D;
uniform sampler2D uData;
uniform mat4 uView;            // room to eye: x right, y up, z back
uniform vec2 uFocal, uSize;    // focal lengths and the picture's size, pixels
uniform float uWider;          // added to a Gaussian's spread on the screen, pixels squared
in uint aWhich;                // which Gaussian this one of the ordered places is
in vec2 aCorner;               // the quad's corner, -1 to 1
out vec4 vColour; out vec2 vAt;
void main() {
  ivec2 at = ivec2(int(aWhich % ${ACROSS}u) * 4, int(aWhich / ${ACROSS}u));
  vec4 a = texelFetch(uData, at, 0), b = texelFetch(uData, at + ivec2(1, 0), 0), c = texelFetch(uData, at + ivec2(2, 0), 0), d = texelFetch(uData, at + ivec2(3, 0), 0);
  vec3 e = (uView * vec4(a.xyz, 1.0)).xyz; float depth = -e.z;
  gl_Position = vec4(0.0, 0.0, 2.0, 1.0);  // off the picture unless set below
  if (depth < 0.15 || depth > 40.0) return;
  float tx = e.x / depth, ty = e.y / depth;
  vec2 lim = 1.3 * 0.5 * uSize / uFocal;
  float txc = clamp(tx, -lim.x, lim.x), tyc = clamp(ty, -lim.y, lim.y);
  mat3 S = mat3(b.x, b.y, b.z, b.y, b.w, c.x, b.z, c.x, c.y);  // its spread in the room
  mat3 V = mat3(uView);
  // the screen's plane near it, straightened (rows: across, up): J = [fx/d 0 fx tx/d; 0 fy/d fy ty/d]
  vec3 j0 = vec3(uFocal.x / depth, 0.0, uFocal.x * txc / depth) * V, j1 = vec3(0.0, uFocal.y / depth, uFocal.y * tyc / depth) * V;
  float A = dot(j0, S * j0) + uWider, B = dot(j0, S * j1), C = dot(j1, S * j1) + uWider;
  float mid = 0.5 * (A + C), half_ = sqrt(max(0.25 * (A - C) * (A - C) + B * B, 1e-9));
  float l1 = mid + half_, l2 = max(mid - half_, 0.05);
  vec2 v1 = normalize(abs(B) > 1e-6 ? vec2(B, l1 - A) : (A >= C ? vec2(1.0, 0.0) : vec2(0.0, 1.0))), v2 = vec2(-v1.y, v1.x);
  float opacity = a.w, reach = sqrt(max(2.0 * log(255.0 * opacity), 0.0));  // how many of its own widths out it still shows
  if (reach <= 0.0 || sqrt(l1) * reach > 2.0 * max(uSize.x, uSize.y)) return;
  vec2 px = uFocal * vec2(tx, ty) + aCorner.x * v1 * sqrt(l1) * reach + aCorner.y * v2 * sqrt(l2) * reach;
  gl_Position = vec4(px / (0.5 * uSize), 0.0, 1.0);
  vAt = aCorner * reach;
  vColour = vec4(c.zw, d.x, opacity);
}`;
const FRAGMENT = `#version 300 es
precision highp float;
in vec4 vColour; in vec2 vAt; out vec4 colour;
void main() {
  float alpha = min(0.99, vColour.a * exp(-0.5 * dot(vAt, vAt)));
  if (alpha < 1.0 / 255.0) discard;
  colour = vec4(vColour.rgb * alpha, alpha);
}`;
/** The picture in linear light, through the screen's curve. */
const SHOW_VERTEX = `#version 300 es
in vec2 aCorner; out vec2 vUv;
void main() { vUv = 0.5 * aCorner + 0.5; gl_Position = vec4(aCorner, 0.0, 1.0); }`;
const SHOW_FRAGMENT = `#version 300 es
precision highp float; uniform sampler2D uPicture; in vec2 vUv; out vec4 colour;
void main() {
  vec3 lin = clamp(texture(uPicture, vUv).rgb, 0.0, 1.0);
  colour = vec4(mix(12.92 * lin, 1.055 * pow(max(lin, vec3(0.0031308)), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, lin)), 1.0);
}`;

/** `thing`, or an error saying the browser made no `what`. */
function made<T>(thing: T | null, what: string): T {
	if (thing === null) throw new Error(`the browser made no ${what}`);
	return thing;
}

/**
 * A fitted room drawn in a canvas with WebGL 2: its Gaussians in a texture, one
 * quad each, laid over one another from the farthest (`order`), in linear light in
 * a picture of half floats, and that through the screen's curve at the end.
 *
 * In linear light or not at all: a third of the dining room's Gaussians are
 * brighter than white, see-through and laid over one another, and composited
 * straight onto the screen in its own curve the room came out 15 of the screen's
 * 255 levels darker, the next room through a doorway dark. A browser that cannot
 * draw into half floats is told it cannot draw the room.
 */
export class FittedView {
	private readonly gl: WebGL2RenderingContext;
	private readonly draws: WebGLProgram;
	private readonly shows: WebGLProgram;
	private readonly quad: WebGLBuffer;
	private readonly which: WebGLBuffer;
	private readonly data: WebGLTexture;
	private readonly picture: WebGLTexture;
	private readonly target: WebGLFramebuffer;
	private readonly splats: WebGLVertexArrayObject;
	private readonly screen: WebGLVertexArrayObject;
	private readonly at: Record<
		'uData' | 'uView' | 'uFocal' | 'uSize' | 'uWider',
		WebGLUniformLocation | null
	>;
	private readonly picturedAt: WebGLUniformLocation | null;
	private count = 0;
	/** Whether an order has come for the room loaded: out of order it is confetti. */
	private ordered = false;

	/** Throws where the browser has no WebGL 2, or cannot draw into half floats. */
	constructor(private readonly canvas: HTMLCanvasElement) {
		const gl = canvas.getContext('webgl2', { antialias: false, alpha: false });
		if (!gl) throw new Error('no WebGL 2');
		// Half floats can be drawn into only with one of these.
		if (
			gl.getExtension('EXT_color_buffer_float') === null &&
			gl.getExtension('EXT_color_buffer_half_float') === null
		)
			throw new Error('no drawing into half floats');
		this.gl = gl;
		this.draws = this.program(VERTEX, FRAGMENT);
		this.shows = this.program(SHOW_VERTEX, SHOW_FRAGMENT);
		this.at = {
			uData: gl.getUniformLocation(this.draws, 'uData'),
			uView: gl.getUniformLocation(this.draws, 'uView'),
			uFocal: gl.getUniformLocation(this.draws, 'uFocal'),
			uSize: gl.getUniformLocation(this.draws, 'uSize'),
			uWider: gl.getUniformLocation(this.draws, 'uWider'),
		};
		this.picturedAt = gl.getUniformLocation(this.shows, 'uPicture');

		this.quad = made(gl.createBuffer(), 'buffer');
		gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
		gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
		this.which = made(gl.createBuffer(), 'buffer');
		this.data = made(gl.createTexture(), 'texture');
		this.picture = made(gl.createTexture(), 'texture');
		this.target = made(gl.createFramebuffer(), 'framebuffer');

		this.splats = made(gl.createVertexArray(), 'vertex array');
		gl.bindVertexArray(this.splats);
		const corner = gl.getAttribLocation(this.draws, 'aCorner');
		gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
		gl.enableVertexAttribArray(corner);
		gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);
		const which = gl.getAttribLocation(this.draws, 'aWhich');
		gl.bindBuffer(gl.ARRAY_BUFFER, this.which);
		gl.enableVertexAttribArray(which);
		gl.vertexAttribIPointer(which, 1, gl.UNSIGNED_INT, 0, 0);
		gl.vertexAttribDivisor(which, 1);

		this.screen = made(gl.createVertexArray(), 'vertex array');
		gl.bindVertexArray(this.screen);
		const shown = gl.getAttribLocation(this.shows, 'aCorner');
		gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
		gl.enableVertexAttribArray(shown);
		gl.vertexAttribPointer(shown, 2, gl.FLOAT, false, 0, 0);
		gl.bindVertexArray(null);
		this.resize();
	}

	/** The room's Gaussians: `ROW_FLOATS` each (`FittedRoom.rows`). Nothing is drawn
	 *  of them until an order comes. */
	load(rows: Float32Array, count: number): void {
		const gl = this.gl;
		const height = Math.max(1, Math.ceil(count / ACROSS));
		const most: unknown = gl.getParameter(gl.MAX_TEXTURE_SIZE);
		if (typeof most === 'number' && height > most)
			throw new Error(`a room of ${count} Gaussians is more than this browser's textures hold`);
		// Whole rows of texels: the last one's rest is nothing.
		const texels = new Float32Array(ACROSS * ROW_FLOATS * height);
		texels.set(rows.subarray(0, ROW_FLOATS * count));
		gl.bindTexture(gl.TEXTURE_2D, this.data);
		gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, ACROSS * 4, height, 0, gl.RGBA, gl.FLOAT, texels);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
		gl.bindBuffer(gl.ARRAY_BUFFER, this.which);
		gl.bufferData(gl.ARRAY_BUFFER, 4 * count, gl.DYNAMIC_DRAW);
		this.count = count;
		this.ordered = false;
	}

	/** The order to draw the Gaussians in from now on, the farthest first. */
	order(order: Uint32Array): void {
		if (order.length !== this.count) return;
		const gl = this.gl;
		gl.bindBuffer(gl.ARRAY_BUFFER, this.which);
		gl.bufferSubData(gl.ARRAY_BUFFER, 0, order);
		this.ordered = true;
	}

	/** Whether there is a room to draw, in an order. */
	get ready(): boolean {
		return this.count > 0 && this.ordered;
	}

	/** The picture's width over its height. */
	get aspect(): number {
		return this.canvas.width / Math.max(1, this.canvas.height);
	}

	/** Sizes the picture to the canvas as it is laid out; true if that changed it. */
	resize(): boolean {
		const gl = this.gl;
		const fine = Math.min(window.devicePixelRatio || 1, FINEST);
		const w = Math.max(1, Math.round(this.canvas.clientWidth * fine));
		const h = Math.max(1, Math.round(this.canvas.clientHeight * fine));
		if (this.canvas.width === w && this.canvas.height === h) return false;
		this.canvas.width = w;
		this.canvas.height = h;
		gl.bindTexture(gl.TEXTURE_2D, this.picture);
		gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
		gl.bindFramebuffer(gl.FRAMEBUFFER, this.target);
		gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.picture, 0);
		gl.bindFramebuffer(gl.FRAMEBUFFER, null);
		return true;
	}

	/**
	 * Draws the room: `view` takes the room to the eye (x right, y up, z back; 16
	 * numbers, a column at a time), `fov` is the eye's angle of view up and down
	 * (radians), and `fitted` the focal length the room was fitted at (pixels). The
	 * fit drew every Gaussian 0.3 pixels squared wider than it is, at its own size:
	 * fine texture is made of Gaussians narrower than that, which on a finer screen
	 * would stand apart, so each is widened here by as much of this screen's pixels.
	 */
	draw(view: ArrayLike<number>, fov: number, fitted: number): void {
		const gl = this.gl;
		const [w, h] = [this.canvas.width, this.canvas.height];
		const focal = (0.5 * h) / Math.tan(0.5 * fov);
		gl.bindFramebuffer(gl.FRAMEBUFFER, this.target);
		gl.viewport(0, 0, w, h);
		gl.clearColor(0, 0, 0, 1);
		gl.clear(gl.COLOR_BUFFER_BIT);
		if (this.ready) {
			gl.enable(gl.BLEND);
			gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
			gl.useProgram(this.draws);
			gl.bindVertexArray(this.splats);
			gl.activeTexture(gl.TEXTURE0);
			gl.bindTexture(gl.TEXTURE_2D, this.data);
			gl.uniform1i(this.at.uData, 0);
			gl.uniformMatrix4fv(this.at.uView, false, Float32Array.from(view));
			gl.uniform2f(this.at.uFocal, focal, focal);
			gl.uniform2f(this.at.uSize, w, h);
			gl.uniform1f(this.at.uWider, 0.3 * Math.max(1, fitted > 0 ? (focal / fitted) ** 2 : 1));
			gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.count);
			gl.disable(gl.BLEND);
		}
		gl.bindFramebuffer(gl.FRAMEBUFFER, null);
		gl.useProgram(this.shows);
		gl.bindVertexArray(this.screen);
		gl.activeTexture(gl.TEXTURE0);
		gl.bindTexture(gl.TEXTURE_2D, this.picture);
		gl.uniform1i(this.picturedAt, 0);
		gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
		gl.bindVertexArray(null);
	}

	/** Frees what it holds on the GPU. */
	dispose(): void {
		const gl = this.gl;
		gl.deleteBuffer(this.quad);
		gl.deleteBuffer(this.which);
		gl.deleteTexture(this.data);
		gl.deleteTexture(this.picture);
		gl.deleteFramebuffer(this.target);
		gl.deleteVertexArray(this.splats);
		gl.deleteVertexArray(this.screen);
		gl.deleteProgram(this.draws);
		gl.deleteProgram(this.shows);
		this.count = 0;
		this.ordered = false;
	}

	private program(vertex: string, fragment: string): WebGLProgram {
		const gl = this.gl;
		const program = made(gl.createProgram(), 'program');
		for (const [type, source] of [
			[gl.VERTEX_SHADER, vertex],
			[gl.FRAGMENT_SHADER, fragment],
		] as const) {
			const shader = made(gl.createShader(type), 'shader');
			gl.shaderSource(shader, source);
			gl.compileShader(shader);
			if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS))
				throw new Error(gl.getShaderInfoLog(shader) ?? 'a shader did not compile');
			gl.attachShader(program, shader);
			// Kept by the program until that goes.
			gl.deleteShader(shader);
		}
		gl.linkProgram(program);
		if (!gl.getProgramParameter(program, gl.LINK_STATUS))
			throw new Error(gl.getProgramInfoLog(program) ?? 'the shaders did not link');
		return program;
	}
}
