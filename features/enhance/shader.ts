// The enhance pass, shared in spirit by web and Android (the Android copy
// lives in the expo-video patch, in Kotlin). One draw per frame:
//
// 1. Upscale: Catmull-Rom (bicubic) resampling from the video's own size
//    to the pixels it covers on screen, instead of the bilinear scaling
//    the browser or compositor would do. Edges stay crisper when a 480p
//    or 720p rendition fills a 1080p+ screen, and when you pinch in.
// 2. Sharpen: contrast-adaptive sharpening (after AMD's FidelityFX CAS).
//    It sharpens less where local contrast is already high, so it doesn't
//    halo edges or blow up noise as much as a plain unsharp mask.
//
// Neither step adds detail the encoder threw away. It makes soft video
// easier to look at, which is why it is off by default in a debugger.

export const VERTEX_SHADER = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

export const FRAGMENT_SHADER = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying vec2 vUv;
uniform sampler2D uTex;
uniform vec2 uSrc;     // video size in pixels
uniform float uSharp;  // 0..1

vec3 tap(vec2 p) { return texture2D(uTex, p).rgb; }

// Catmull-Rom in 9 bilinear taps.
vec3 bicubic(vec2 uv) {
  vec2 pos = uv * uSrc;
  vec2 t1 = floor(pos - 0.5) + 0.5;
  vec2 f = pos - t1;
  vec2 w0 = f * (-0.5 + f * (1.0 - 0.5 * f));
  vec2 w1 = 1.0 + f * f * (-2.5 + 1.5 * f);
  vec2 w2 = f * (0.5 + f * (2.0 - 1.5 * f));
  vec2 w3 = f * f * (-0.5 + 0.5 * f);
  vec2 w12 = w1 + w2;
  vec2 t0 = (t1 - 1.0) / uSrc;
  vec2 t3 = (t1 + 2.0) / uSrc;
  vec2 t12 = (t1 + w2 / w12) / uSrc;
  vec3 c = vec3(0.0);
  c += tap(vec2(t0.x, t0.y)) * w0.x * w0.y;
  c += tap(vec2(t12.x, t0.y)) * w12.x * w0.y;
  c += tap(vec2(t3.x, t0.y)) * w3.x * w0.y;
  c += tap(vec2(t0.x, t12.y)) * w0.x * w12.y;
  c += tap(vec2(t12.x, t12.y)) * w12.x * w12.y;
  c += tap(vec2(t3.x, t12.y)) * w3.x * w12.y;
  c += tap(vec2(t0.x, t3.y)) * w0.x * w3.y;
  c += tap(vec2(t12.x, t3.y)) * w12.x * w3.y;
  c += tap(vec2(t3.x, t3.y)) * w3.x * w3.y;
  return clamp(c, 0.0, 1.0);
}

void main() {
  vec2 px = 1.0 / uSrc;
  vec3 e = bicubic(vUv);
  if (uSharp <= 0.0) {
    gl_FragColor = vec4(e, 1.0);
    return;
  }
  vec3 b = tap(vUv - vec2(0.0, px.y));
  vec3 d = tap(vUv - vec2(px.x, 0.0));
  vec3 f = tap(vUv + vec2(px.x, 0.0));
  vec3 h = tap(vUv + vec2(0.0, px.y));
  vec3 mn = min(e, min(min(b, d), min(f, h)));
  vec3 mx = max(e, max(max(b, d), max(f, h)));
  vec3 amp = sqrt(clamp(min(mn, 1.0 - mx) / max(mx, vec3(1e-4)), 0.0, 1.0));
  vec3 w = amp * (-1.0 / mix(8.0, 5.0, uSharp));
  vec3 c = (e + (b + d + f + h) * w) / (1.0 + 4.0 * w);
  gl_FragColor = vec4(clamp(c, 0.0, 1.0), 1.0);
}
`;
