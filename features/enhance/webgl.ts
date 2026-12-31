import { FRAGMENT_SHADER, VERTEX_SHADER } from './shader';

// Web side of the enhance pass: a WebGL canvas laid over the <video> that
// redraws each new video frame through the shader in ./shader.ts at the
// canvas's real pixel size (device pixels times any pinch zoom).
//
// The <video> underneath keeps playing and keeps its native controls; the
// canvas never takes pointer events. While the pointer is over the player,
// or it is paused, the bottom of the canvas fades out so the browser's
// control bar shows through.

// Keep the canvas within what a phone GPU handles comfortably when zoomed.
const MAX_SIDE = 4096;

type VideoFrameVideo = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: () => void) => number;
  cancelVideoFrameCallback?: (id: number) => void;
};

function compile(gl: WebGLRenderingContext, type: number, src: string) {
  const s = gl.createShader(type);
  if (!s) throw new Error('createShader failed');
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(s);
    gl.deleteShader(s);
    throw new Error(`shader: ${log}`);
  }
  return s;
}

export class WebEnhancer {
  private gl: WebGLRenderingContext;
  private prog: WebGLProgram;
  private tex: WebGLTexture;
  private uSrc: WebGLUniformLocation | null;
  private uSharp: WebGLUniformLocation | null;
  private raf = 0;
  private vfc = 0;
  private dirty = true;
  private lastW = 0;
  private lastH = 0;
  private stopped = false;
  sharpness = 0.6;
  /** Called once if the pass can't run (WebGL lost, cross-origin video). */
  onFail?: (reason: string) => void;

  constructor(
    private canvas: HTMLCanvasElement,
    private video: VideoFrameVideo,
  ) {
    const gl = canvas.getContext('webgl', { alpha: false, antialias: false, premultipliedAlpha: false, preserveDrawingBuffer: false });
    if (!gl) throw new Error('WebGL is not available');
    this.gl = gl;

    const prog = gl.createProgram();
    if (!prog) throw new Error('createProgram failed');
    gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VERTEX_SHADER));
    gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(`link: ${gl.getProgramInfoLog(prog)}`);
    this.prog = prog;
    gl.useProgram(prog);

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const aPos = gl.getAttribLocation(prog, 'aPos');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

    const tex = gl.createTexture();
    if (!tex) throw new Error('createTexture failed');
    this.tex = tex;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    gl.uniform1i(gl.getUniformLocation(prog, 'uTex'), 0);
    this.uSrc = gl.getUniformLocation(prog, 'uSrc');
    this.uSharp = gl.getUniformLocation(prog, 'uSharp');

    canvas.addEventListener('webglcontextlost', this.onLost);
    this.watchFrames();
    this.raf = requestAnimationFrame(this.tick);
  }

  invalidate() {
    this.dirty = true;
  }

  destroy() {
    this.stopped = true;
    cancelAnimationFrame(this.raf);
    if (this.vfc && this.video.cancelVideoFrameCallback) this.video.cancelVideoFrameCallback(this.vfc);
    this.canvas.removeEventListener('webglcontextlost', this.onLost);
    const gl = this.gl;
    gl.deleteTexture(this.tex);
    gl.deleteProgram(this.prog);
  }

  private fail(reason: string) {
    if (this.stopped) return;
    this.stopped = true;
    cancelAnimationFrame(this.raf);
    this.onFail?.(reason);
  }

  private onLost = (e: Event) => {
    e.preventDefault();
    this.fail('The GPU context was lost');
  };

  // New decoded frames mark the canvas dirty. Browsers without
  // requestVideoFrameCallback redraw on every animation frame while playing.
  private watchFrames() {
    const v = this.video;
    if (!v.requestVideoFrameCallback) return;
    const onFrame = () => {
      this.dirty = true;
      if (!this.stopped) this.vfc = v.requestVideoFrameCallback!(onFrame);
    };
    this.vfc = v.requestVideoFrameCallback(onFrame);
  }

  private tick = () => {
    if (this.stopped) return;
    this.raf = requestAnimationFrame(this.tick);
    const v = this.video;
    if (!this.video.requestVideoFrameCallback && !v.paused) this.dirty = true;

    // Size the drawing buffer to the pixels the canvas really covers:
    // layout size, device pixel ratio, and the pinch zoom transform.
    const rect = this.canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const k = Math.min(1, MAX_SIDE / Math.max(1, rect.width * dpr, rect.height * dpr));
    const w = Math.max(1, Math.round(rect.width * dpr * k));
    const h = Math.max(1, Math.round(rect.height * dpr * k));
    if (w !== this.lastW || h !== this.lastH) {
      this.canvas.width = w;
      this.canvas.height = h;
      this.lastW = w;
      this.lastH = h;
      this.dirty = true;
    }
    if (!this.dirty) return;
    const vw = v.videoWidth;
    const vh = v.videoHeight;
    if (!vw || !vh || v.readyState < 2) return;
    this.dirty = false;
    this.draw(vw, vh, w, h);
  };

  private draw(vw: number, vh: number, w: number, h: number) {
    const gl = this.gl;
    // contentFit="contain": letterbox the picture inside the canvas.
    const s = Math.min(w / vw, h / vh);
    const dw = Math.round(vw * s);
    const dh = Math.round(vh * s);
    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.viewport(Math.floor((w - dw) / 2), Math.floor((h - dh) / 2), dw, dh);
    gl.bindTexture(gl.TEXTURE_2D, this.tex);
    try {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, this.video);
    } catch {
      // A cross-origin video without CORS (native HLS in Safari) can't be read.
      this.fail("The browser won't let the page read this video's pixels");
      return;
    }
    gl.uniform2f(this.uSrc, vw, vh);
    gl.uniform1f(this.uSharp, this.sharpness);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
}
