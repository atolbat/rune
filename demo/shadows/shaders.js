// demo/shadows — the per-backend shader columns (Task 227).
//
// ONE mesh shader per language, TWO modes driven by a uniform (the same
// command records twice per frame — the rolling cursor's own case):
//   mode 1: the shadow-depth encoding — the fragment's NDC depth into the
//           rgba16float color attachment (the shadow map)
//   mode 0: the G-BUFFER — albedo → attachment 0, the direct sun term
//           (unshadowed) → attachment 1, world position → attachment 2
// The compose pass owns the PCF (it reads the shadow map + all three MRT
// attachments in ONE pass and tonemaps to the canvas) — the mesh command
// declares NO textures, so no record ever samples a texture it renders
// into (the feedback-loop law).

const PCF_GLSL = `
float runeShadowSample(vec3 world) {
  if (u_sp.z < 0.001) return 1.0;
  vec4 sc = u_shadowMat * vec4(world, 1.0);
  vec3 s = sc.xyz / sc.w;
  if (s.x < 0.0 || s.x > 1.0 || s.y < 0.0 || s.y > 1.0 || s.z > 1.0) return 1.0;
  float lit = 0.0;
  float r = u_sp.w;
  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      vec2 off = vec2(float(dx), float(dy)) * u_sp.x * r;
      float d = texture(u_shadowMap, s.xy + off).r;
      lit += (s.z - u_sp.y > d) ? 0.0 : 1.0;
    }
  }
  return lit / 9.0;
}`

export function meshShadersGL() {
  return {
    vertex: `#version 300 es
layout(location=0) in vec3 position;
layout(location=1) in vec3 normal;
layout(location=2) in vec3 acolor;
uniform mat4 u_mvp;
out vec3 v_normal;
out vec3 v_albedo;
out vec3 v_world;
void main() {
  v_normal = normal;
  v_albedo = acolor;
  v_world = position;
  gl_Position = u_mvp * vec4(position, 1.0);
}`,
    fragment: `#version 300 es
precision highp float;
uniform vec4 u_lightDir;   // xyz = the direction TO the light
uniform vec4 u_lightCol;   // rgb = the sun color, a = the ambient share
uniform vec4 u_mode;       // x: 1 = the depth encoding
in vec3 v_normal;
in vec3 v_albedo;
in vec3 v_world;
layout(location=0) out vec4 o_albedo;
layout(location=1) out vec4 o_sun;
layout(location=2) out vec4 o_world;
void main() {
  if (u_mode.x > 0.5) {
    // the shadow map: the fragment's own NDC depth (gl_FragCoord.z = what
    // the depth attachment would store) into the rgba16float color
    float d = gl_FragCoord.z;
    o_albedo = vec4(d, d, d, 1.0);
    o_sun = vec4(d, d, d, 1.0);
    o_world = vec4(d, d, d, 1.0);
    return;
  }
  vec3 n = normalize(v_normal);
  float nl = max(dot(n, normalize(u_lightDir.xyz)), 0.0);
  o_albedo = vec4(v_albedo, 1.0);
  o_sun = vec4(u_lightCol.rgb * nl, nl);
  o_world = vec4(v_world, nl);
}`,
  }
}

export function meshShadersWG() {
  return {
    code: `struct U {
  u_mvp: mat4x4<f32>,
  u_lightDir: vec4<f32>,
  u_lightCol: vec4<f32>,
  u_mode: vec4<f32>,
}
@group(0) @binding(0) var<uniform> u: U;

struct VSOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) normal: vec3<f32>,
  @location(1) albedo: vec3<f32>,
  @location(2) world: vec3<f32>,
}
@vertex
fn vsMain(@location(0) position: vec3<f32>, @location(1) normal: vec3<f32>, @location(2) acolor: vec3<f32>) -> VSOut {
  var out: VSOut;
  out.pos = u.u_mvp * vec4<f32>(position, 1.0);
  out.normal = normal;
  out.albedo = acolor;
  out.world = position;
  return out;
}

struct FSOut {
  @location(0) albedo: vec4<f32>,
  @location(1) sun: vec4<f32>,
  @location(2) world: vec4<f32>,
}
@fragment
fn fsMain(vin: VSOut) -> FSOut {
  if (u.u_mode.x > 0.5) {
    let d = vin.pos.z;
    return FSOut(vec4<f32>(d, d, d, 1.0), vec4<f32>(d, d, d, 1.0), vec4<f32>(d, d, d, 1.0));
  }
  let n = normalize(vin.normal);
  let nl = max(dot(n, normalize(u.u_lightDir.xyz)), 0.0);
  return FSOut(vec4<f32>(vin.albedo, 1.0), vec4<f32>(u.u_lightCol.rgb * nl, nl), vec4<f32>(vin.world, nl));
}`,
  }
}

export function composeFS_GLSL() {
  return `#version 300 es
precision highp float;
uniform sampler2D u_albedo;
uniform sampler2D u_sun;
uniform sampler2D u_world;
uniform sampler2D u_shadowMap;
uniform mat4 u_shadowMat;
uniform vec4 u_sp;      // x: texel, y: bias, z: strength, w: radius
uniform vec4 u_amb;     // x: the ambient share
uniform vec4 u_tone;    // x: exposure
in vec2 v_uv;
out vec4 o;
${PCF_GLSL}
vec3 aces(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}
void main() {
  vec3 albedo = texture(u_albedo, v_uv).rgb;
  vec3 sun = texture(u_sun, v_uv).rgb;
  vec3 world = texture(u_world, v_uv).rgb;
  float shadow = runeShadowSample(world);
  vec3 hdr = albedo * (sun * shadow + u_amb.x * vec3(0.9, 0.95, 1.0)) * u_tone.x;
  o = vec4(pow(aces(hdr), vec3(1.0 / 2.2)), 1.0);
}`
}

export function composeWGSL() {
  return `@group(1) @binding(0) var u_samp: sampler;
@group(1) @binding(1) var u_albedo: texture_2d<f32>;
@group(1) @binding(2) var u_sun: texture_2d<f32>;
@group(1) @binding(3) var u_world: texture_2d<f32>;
@group(1) @binding(4) var u_shadowMap: texture_2d<f32>;
struct U {
  u_shadowMat: mat4x4<f32>,
  u_sp: vec4<f32>,
  u_amb: vec4<f32>,
  u_tone: vec4<f32>,
}
@group(0) @binding(0) var<uniform> u: U;
struct FSOut {
  @location(0) color: vec4<f32>,
}
fn runeShadowSample(world: vec3<f32>) -> f32 {
  if (u.u_sp.z < 0.001) { return 1.0; }
  let sc = u.u_shadowMat * vec4<f32>(world, 1.0);
  let s = sc.xyz / sc.w;
  if (s.x < 0.0 || s.x > 1.0 || s.y < 0.0 || s.y > 1.0 || s.z > 1.0) { return 1.0; }
  var lit = 0.0;
  let r = u.u_sp.w;
  for (var dy = -1; dy <= 1; dy = dy + 1) {
    for (var dx = -1; dx <= 1; dx = dx + 1) {
      let off = vec2<f32>(f32(dx), f32(dy)) * u.u_sp.x * r;
      let d = textureSampleLevel(u_shadowMap, u_samp, s.xy + off, 0.0);
      lit = lit + select(1.0, 0.0, s.z - u.u_sp.y > d);
    }
  }
  return lit / 9.0;
}
@fragment
fn fsMain(@location(0) uv: vec2<f32>) -> FSOut {
  let albedo = textureSampleLevel(u_albedo, u_samp, uv, 0.0).rgb;
  let sun = textureSampleLevel(u_sun, u_samp, uv, 0.0).rgb;
  let world = textureSampleLevel(u_world, u_samp, uv, 0.0).rgb;
  let shadow = runeShadowSample(world);
  let hdr = albedo * (sun * shadow + u.u_amb.x * vec3<f32>(0.9, 0.95, 1.0)) * u.u_tone.x;
  let x = clamp(hdr, vec3<f32>(0.0), vec3<f32>(1.0e5));
  let aces = clamp((x * (2.51 * x + vec3<f32>(0.03))) / (x * (2.43 * x + vec3<f32>(0.59)) + vec3<f32>(0.14)), vec3<f32>(0.0), vec3<f32>(1.0));
  return FSOut(pow(aces, vec3<f32>(1.0 / 2.2)));
}`
}
