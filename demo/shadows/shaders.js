// demo/shadows — the per-backend shader columns (Task 227, the forward shape).
//
//   shadowDepth: the fragment's NDC depth into the rgba16float color (the
//                shadow map; the depth test keeps the nearest surface)
//   mesh:        forward shading — sun diffuse × 3×3 PCF over the shadow
//                map + ambient; albedo × light → an HDR rgba16float target
//   compose:     ACES tonemap + gamma → the canvas

export function shadowDepthShadersGL() {
  return {
    vertex: `#version 300 es
layout(location=0) in vec3 position;
uniform mat4 u_mvp;
void main() { gl_Position = u_mvp * vec4(position, 1.0); }`,
    fragment: `#version 300 es
precision highp float;
out vec4 o;
void main() {
  float d = gl_FragCoord.z;
  o = vec4(d, d, d, 1.0);
}`,
  }
}

export function shadowDepthWGSL() {
  return `struct U {
  u_mvp: mat4x4<f32>,
}
@group(0) @binding(0) var<uniform> u: U;
@vertex
fn vsMain(@location(0) position: vec3<f32>) -> @builtin(position) vec4<f32> {
  var p = u.u_mvp * vec4<f32>(position, 1.0);
  p.z = (p.z + p.w) * 0.5;
  return p;
}
@fragment
fn fsMain(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
  let d = pos.z;
  return vec4<f32>(d, d, d, 1.0);
}`
}

export function meshShadersGL() {
  return {
    vertex: `#version 300 es
layout(location=0) in vec3 position;
layout(location=1) in vec3 normal;
layout(location=2) in vec3 acolor;
uniform mat4 u_mvp;
uniform mat4 u_shadowMat;
uniform vec4 u_mode; // x = the slope-bias factor
uniform vec4 u_mode2; // x = the normal-offset scale (world units, ~2 texels)
out vec3 v_normal;
out vec3 v_albedo;
out vec4 v_shadow;
void main() {
  v_normal = normal;
  v_albedo = acolor;
  // THE NORMAL OFFSET (the three.js normalBias mechanism): the light-space
  // position is computed from a point lifted off the surface along its
  // normal — the lookup slides sideways past the acne band AND the compared
  // depth moves toward the light. Safe since 227f: the 227d collapse was the
  // raw-NDC lookup bug, not this term.
  v_shadow = u_shadowMat * vec4(position + normal * u_mode2.x, 1.0);
  gl_Position = u_mvp * vec4(position, 1.0);
}`,
    fragment: `#version 300 es
precision highp float;
uniform vec4 u_lightDir;   // xyz = the direction TO the light
uniform vec4 u_lightCol;   // rgb = the sun color, a = the ambient share
uniform vec4 u_mode;       // x: the slope-bias factor, y: texel, z: bias, w: radius
uniform sampler2D u_shadowMap;
in vec3 v_normal;
in vec3 v_albedo;
in vec4 v_shadow;
out vec4 o;
void main() {
  vec3 s = v_shadow.xyz / v_shadow.w;
  // THE NDC->UV REMAP: s.xy is the raw NDC ([-1,1]) — the texture UV is
  // (ndc+1)/2. Sampling the raw NDC squeezed every shadow toward the map's
  // center and let the [0,1] guard pass only a quarter of the footprint.
  vec2 suv = s.xy * 0.5 + 0.5;
  float lit = 1.0;
  // GL NDC z ∈ [-1,1] → the window depth [0,1] the shadow map stored
  float sz = s.z * 0.5 + 0.5;
  // SLOPE-SCALED BIAS (the grazing-surface class): a surface nearly parallel
  // to the light ray steps several map texels of depth per texel of footprint
  // — a constant bias acnes (or z-fights) through exactly there. The screen-
  // space gradient of the light-space depth measures that slope per pixel;
  // u_mode.x scales it into the compare. Hoisted out of the branch: the
  // derivatives are quad-computed, garbage in non-uniform control flow.
  float slope = max(abs(dFdx(sz)), abs(dFdy(sz)));
  float b = u_mode.z + u_mode.x * slope;
  if (suv.x > 0.0 && suv.x < 1.0 && suv.y > 0.0 && suv.y < 1.0 && sz < 1.0) {
    float sum = 0.0;
    for (int dy = -1; dy <= 1; dy++) {
      for (int dx = -1; dx <= 1; dx++) {
        vec2 off = vec2(float(dx), float(dy)) * u_mode.y * u_mode.w;
        float d = texture(u_shadowMap, suv + off).r;
        sum += (sz - b > d) ? 0.0 : 1.0;
      }
    }
    lit = sum / 9.0;
  }
  vec3 n = normalize(v_normal);
  float nl = max(dot(n, normalize(u_lightDir.xyz)), 0.0);
  vec3 color = v_albedo * (u_lightCol.rgb * nl * lit + u_lightCol.a * vec3(0.9, 0.95, 1.0));
  o = vec4(color, 1.0);
}`,
  }
}

export function meshShadersWG() {
  return `struct U {
  u_mvp: mat4x4<f32>,
  u_shadowMat: mat4x4<f32>,
  u_lightDir: vec4<f32>,
  u_lightCol: vec4<f32>,
  u_mode: vec4<f32>,
  u_mode2: vec4<f32>,
}
@group(0) @binding(0) var<uniform> u: U;
@group(1) @binding(0) var u_shadowSamp: sampler;
@group(1) @binding(1) var u_shadowMap: texture_2d<f32>;

struct VSOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) normal: vec3<f32>,
  @location(1) albedo: vec3<f32>,
  @location(2) shadow: vec4<f32>,
}
@vertex
fn vsMain(@location(0) position: vec3<f32>, @location(1) normal: vec3<f32>, @location(2) acolor: vec3<f32>) -> VSOut {
  var out: VSOut;
  out.pos = u.u_mvp * vec4<f32>(position, 1.0);
  // the GL-style clip-z → the WG clip range [0,w]: otherwise WG clips the
  // front half of the frustum and the window depth diverges from GL's
  out.pos.z = (out.pos.z + out.pos.w) * 0.5;
  out.normal = normal;
  out.albedo = acolor;
  // THE NORMAL OFFSET (the GL twin): the lifted light-space position — the
  // lookup slides past the acne band, the compared depth moves toward the
  // light. u.u_mode2.x = the world-space scale (~2 shadow-map texels).
  out.shadow = u.u_shadowMat * vec4<f32>(position + normal * u.u_mode2.x, 1.0);
  return out;
}

@fragment
fn fsMain(vin: VSOut) -> @location(0) vec4<f32> {
  let s = vin.shadow.xyz / vin.shadow.w;
  // THE NDC->UV REMAP + THE WG Y CONVENTION: the WG rasterizer maps NDC
  // y +1 to the framebuffer's FIRST row (v=0) — the GL maps it to the last
  // row — so the WG lookup flips y: v = (1 - ndc.y)/2. The raw-NDC lookup
  // (the pre-fix bug, both backends) squeezed the shadows toward the map
  // center and gated a quarter of the footprint.
  let suv = vec2<f32>(s.x * 0.5 + 0.5, 0.5 - s.y * 0.5);
  var lit = 1.0;
  // both backends now share the GL depth convention (the WG vertex remaps
  // clip z): window depth = (NDC z + 1) / 2, matching the stored pos.z
  let sz = s.z * 0.5 + 0.5;
  // THE SLOPE-SCALED BIAS (the GL twin, the grazing-surface class): the
  // gradient of the light-space depth per screen pixel, hoisted out of the
  // branch (the derivatives are quad-computed).
  let slope = max(abs(dpdx(sz)), abs(dpdy(sz)));
  let b = u.u_mode.z + u.u_mode.x * slope;
  if (suv.x > 0.0 && suv.x < 1.0 && suv.y > 0.0 && suv.y < 1.0 && sz < 1.0) {
    var sum = 0.0;
    let r = u.u_mode.w;
    for (var dy = -1; dy <= 1; dy = dy + 1) {
      for (var dx = -1; dx <= 1; dx = dx + 1) {
        let off = vec2<f32>(f32(dx), f32(dy)) * u.u_mode.y * r;
        let d = textureSampleLevel(u_shadowMap, u_shadowSamp, suv + off, 0.0);
        sum = sum + select(1.0, 0.0, sz - b > d.r);
      }
    }
    lit = sum / 9.0;
  }
  let n = normalize(vin.normal);
  let nl = max(dot(n, normalize(u.u_lightDir.xyz)), 0.0);
  let color = vin.albedo * (u.u_lightCol.rgb * nl * lit + u.u_lightCol.a * vec3<f32>(0.9, 0.95, 1.0));
  return vec4<f32>(color, 1.0);
}`
}

export function composeFS_GLSL() {
  return `#version 300 es
precision highp float;
uniform sampler2D u_hdr;
uniform vec4 u_tone;
in vec2 v_uv;
out vec4 o;
vec3 aces(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}
void main() {
  // the pass quad's uv is top-left-origin (the WG texture convention); the
  // GL canvas is bottom-up — flip Y so the GL leg reads the FBO upright
  vec2 uv = vec2(v_uv.x, 1.0 - v_uv.y);
  vec3 hdr = texture(u_hdr, uv).rgb * u_tone.x;
  o = vec4(pow(aces(hdr), vec3(1.0 / 2.2)), 1.0);
}`
}

export function composeWGSL() {
  return `@group(1) @binding(0) var u_hdrSamp: sampler;
@group(1) @binding(1) var u_hdr: texture_2d<f32>;
struct U {
  u_tone: vec4<f32>,
}
@group(0) @binding(0) var<uniform> u: U;
@fragment
fn fsMain(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
  let hdr = textureSampleLevel(u_hdr, u_hdrSamp, uv, 0.0).rgb * u.u_tone.x;
  let x = clamp(hdr, vec3<f32>(0.0), vec3<f32>(1.0e5));
  let aces = clamp((x * (2.51 * x + vec3<f32>(0.03))) / (x * (2.43 * x + vec3<f32>(0.59)) + vec3<f32>(0.14)), vec3<f32>(0.0), vec3<f32>(1.0));
  return vec4<f32>(pow(aces, vec3<f32>(1.0 / 2.2)), 1.0);
}`
}
