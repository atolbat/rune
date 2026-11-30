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
uniform vec4 u_mode2;  // x = the normal-offset scale
uniform vec4 u_csmInfo; // x/y = the camera near/far (the linear depth), w = the y-flip flag
uniform mat4 u_csm0;
uniform mat4 u_csm1;
uniform mat4 u_csm2;
out vec3 v_normal;
out vec3 v_albedo;
out vec4 v_shadow;
out vec4 v_csm0;
out vec4 v_csm1;
out vec4 v_csm2;
out float v_depth;
void main() {
  vec3 lifted = position + normal * u_mode2.x;
  v_normal = normal;
  v_albedo = acolor;
  // THE NORMAL OFFSET (the three.js normalBias mechanism): the light-space
  // position is computed from a point lifted off the surface along its
  // normal — the lookup slides sideways past the acne band AND the compared
  // depth moves toward the light. Safe since 227f.
  v_shadow = u_shadowMat * vec4(lifted, 1.0);
  v_csm0 = u_csm0 * vec4(lifted, 1.0);
  v_csm1 = u_csm1 * vec4(lifted, 1.0);
  v_csm2 = u_csm2 * vec4(lifted, 1.0);
  vec4 clip = u_mvp * vec4(position, 1.0);
  float ndcZ = clip.z / clip.w;
  float n = u_csmInfo.x;
  float f = u_csmInfo.y;
  // THE LINEAR VIEW DEPTH → the HDR alpha: the CSM picks the cascade by it
  // and the TAA resolve unprojects the world position from it; the compose
  // ignores the alpha channel
  v_depth = 2.0 * n * f / (f + n - ndcZ * (f - n));
  gl_Position = clip;
}`,
    fragment: `#version 300 es
precision highp float;
uniform vec4 u_lightDir;   // xyz = the direction TO the light
uniform vec4 u_lightCol;   // rgb = the sun color, a = the ambient share
uniform vec4 u_mode;       // x: the slope-bias factor, y: texel, z: bias, w: pcf radius
uniform vec4 u_mode2;      // x: the normal-offset scale, y: the cascade debug tint
uniform vec4 u_tech;       // x: 0 pcf / 1 pcss / 2 vsm / 3 csm, y: the light world size,
                           // z: the vsm epsilon, w: the max penumbra texels
uniform vec4 u_csmInfo;    // x/y: the camera near/far, z: the light ortho extent, w: the y-flip flag
uniform mat4 u_csm0;
uniform mat4 u_csm1;
uniform mat4 u_csm2;
uniform sampler2D u_shadowMap;
in vec3 v_normal;
in vec3 v_albedo;
in vec4 v_shadow;
in vec4 v_csm0;
in vec4 v_csm1;
in vec4 v_csm2;
in float v_depth;
out vec4 o;
float hash12(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
// THE VOGEL DISK (L4): 12 taps on the golden-angle spiral with the per-pixel
// rotation — the map's quantization steps become per-pixel noise instead of
// the axis-aligned staircases, and the breathing masks itself
float vogelLit(vec2 suv, float sz, float b, float radiusTex, float rot) {
  float lit = 0.0;
  const float ga = 2.39996323;
  for (int i = 0; i < 12; i++) {
    float fi = float(i);
    float r = sqrt(fi / 12.0) * radiusTex * u_mode.y;
    float a = fi * ga + rot;
    vec2 off = vec2(cos(a), sin(a)) * r;
    float d = texture(u_shadowMap, suv + off).r;
    lit += (sz - b > d) ? 0.0 : 1.0;
  }
  return lit / 12.0;
}
void main() {
  float rot = hash12(gl_FragCoord.xy) * 6.2831853;
  float lit = 1.0;
  float casc = -1.0;
  int techId = int(u_tech.x + 0.5);
  if (techId == 3) {
    // THE CSM PATH (L5): the cascade is picked by the linear view depth
    // (the fixed demo splits [0.1..6..18..60]); the atlas quadrant uv is
    // rebuilt from the light NDC (the mat carries NO quadrant remap — the
    // WG rasterizer flips y, so the flip lives in u_csmInfo.w)
    float d = v_depth;
    int idx = d < 6.0 ? 0 : (d < 18.0 ? 1 : 2);
    vec4 vc = idx == 0 ? v_csm0 : (idx == 1 ? v_csm1 : v_csm2);
    vec3 s = vc.xyz / vc.w;
    // the mats arrive as Q·MVP (the quadrant baked in): the post-Q NDC maps
    // straight onto the atlas uv — (s+1)/2 per axis
    vec2 suv = (s.xy + 1.0) * 0.5;
    float sz = s.z * 0.5 + 0.5;
    float slope = max(abs(dFdx(sz)), abs(dFdy(sz)));
    // THE FAR CASCADE (227o): its depth gradient per texel (~0.0022) is 3x
    // the plain-map one — the disk taps straddle it and false-shadow the
    // lit far ground (the sector the field reads as "darker where no
    // shadow"). The bias triples and the disk widens to 2.5 texels so the
    // taps average across the gradient instead of straddling it.
    float farMul = idx == 2 ? 3.0 : 1.0;
    float farCap = idx == 2 ? 0.0025 : 0.0012;
    float b = min((u_mode.z + u_mode.x * slope) * farMul, farCap);
    if (s.x > -1.0 && s.x < 1.0 && s.y > -1.0 && s.y < 1.0 && sz < 1.0) {
      lit = vogelLit(suv, sz, b, idx == 2 ? 1.8 : 1.5, rot);
      casc = float(idx);
    }
  } else if (techId == 2) {
    // THE VSM PATH (L7): the Chebyshev inequality over the blurred
    // (mean, mean²) map — the probability of the shadow instead of the
    // binary compare; acne dies by construction, the linear filtering
    // allows the wide blur. d <= mean → lit (the front side of the edge)
    vec3 s = v_shadow.xyz / v_shadow.w;
    vec2 suv = s.xy * 0.5 + 0.5;
    float sz = s.z * 0.5 + 0.5;
    if (suv.x > 0.0 && suv.x < 1.0 && suv.y > 0.0 && suv.y < 1.0 && sz < 1.0) {
      vec2 m = texture(u_shadowMap, suv).rg;
      float d = sz - u_mode.z;
      float variance = max(m.g - m.r * m.r, u_tech.z);
      // THE VARIANCE CEILING (227q): the base-of-figure band came from the
      // blurred variance exploding where the wall depth meets the clear
      // map — clamped here; smooth penumbrae stay below the ceiling.
      variance = min(variance, 0.0015);
      lit = (d > m.r) ? pow(clamp(variance / (variance + d * d), 0.0, 1.0), 3.0) : 1.0;
    }
  } else {
    vec3 s = v_shadow.xyz / v_shadow.w;
    vec2 suv = s.xy * 0.5 + 0.5;
    float sz = s.z * 0.5 + 0.5;
    // THE SLOPE-SCALED BIAS hoisted out of the branch (the quad-computed
    // derivatives are garbage in non-uniform control flow)
    float slope = max(abs(dFdx(sz)), abs(dFdy(sz)));
    // THE PLAIN CAP IS 0.0004 (227p): the plain ortho spans ~60 world of
    // light-depth, so the old 0.0012 was a ~7 cm world bias — it carved a
    // ~10 cm lit root off every shadow (the base line) and half of the far
    // boxes' short shadows ("почти не видны сзади"). The ground reads clear
    // and wall receivers read the opposite wall (deeper) — nothing acnes;
    // the cap only covers the 16-bit quantization now.
    float b = min(u_mode.z + u_mode.x * slope, 0.0003);
    if (suv.x > 0.0 && suv.x < 1.0 && suv.y > 0.0 && suv.y < 1.0 && sz < 1.0) {
      if (techId == 1) {
        // THE PCSS PATH (L8): the blocker search over a 4-texel disk → the
        // average blocker depth → the penumbra by the similar-triangles
        // rule → the variable-radius Vogel sampling
        float blockSum = 0.0;
        float blockN = 0.0;
        const float ga = 2.39996323;
        for (int i = 0; i < 8; i++) {
          float fi = float(i);
          float r = sqrt(fi / 8.0) * 4.0 * u_mode.y;
          float a = fi * ga + rot;
          vec2 off = vec2(cos(a), sin(a)) * r;
          float dd = texture(u_shadowMap, suv + off).r;
          if (dd < sz - b) { blockSum += dd; blockN += 1.0; }
        }
        if (blockN > 0.5) {
          float avgB = blockSum / blockN;
          float penTex = clamp((u_tech.y / u_csmInfo.z) * ((sz - avgB) / max(avgB, 1e-4)) / u_mode.y,
                               1.0, u_tech.w);
          lit = vogelLit(suv, sz, b, penTex, rot);
        }
      } else {
        lit = vogelLit(suv, sz, b, 1.5, rot);
      }
    }
  }
  vec3 n = normalize(v_normal);
  float nl = max(dot(n, normalize(u_lightDir.xyz)), 0.0);
  vec3 color = v_albedo * (u_lightCol.rgb * nl * lit + u_lightCol.a * vec3(0.9, 0.95, 1.0));
  // THE CSM DEBUG TINT: the cascade index as the red/green/blue add
  if (casc >= 0.0 && u_mode2.y > 0.5) {
    color += (casc < 0.5) ? vec3(0.25, 0.0, 0.0)
           : ((casc < 1.5) ? vec3(0.0, 0.25, 0.0) : vec3(0.0, 0.0, 0.25));
  }
  o = vec4(color, v_depth);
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
  u_tech: vec4<f32>,
  u_csmInfo: vec4<f32>,
  u_csm0: mat4x4<f32>,
  u_csm1: mat4x4<f32>,
  u_csm2: mat4x4<f32>,
}
@group(0) @binding(0) var<uniform> u: U;
@group(1) @binding(0) var u_shadowSamp: sampler;
@group(1) @binding(1) var u_shadowMap: texture_2d<f32>;

struct VSOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) normal: vec3<f32>,
  @location(1) albedo: vec3<f32>,
  @location(2) shadow: vec4<f32>,
  @location(3) csm0: vec4<f32>,
  @location(4) csm1: vec4<f32>,
  @location(5) csm2: vec4<f32>,
  @location(6) depth: f32,
}
@vertex
fn vsMain(@location(0) position: vec3<f32>, @location(1) normal: vec3<f32>, @location(2) acolor: vec3<f32>) -> VSOut {
  var out: VSOut;
  let lifted = position + normal * u.u_mode2.x;
  let clip = u.u_mvp * vec4<f32>(position, 1.0);
  let ndcZ = clip.z / clip.w;
  let cn = u.u_csmInfo.x;
  let cf = u.u_csmInfo.y;
  out.depth = 2.0 * cn * cf / (cf + cn - ndcZ * (cf - cn));
  out.pos = clip;
  // the GL-style clip-z → the WG clip range [0,w]: otherwise WG clips the
  // front half of the frustum and the window depth diverges from GL's
  out.pos.z = (out.pos.z + out.pos.w) * 0.5;
  out.normal = normal;
  out.albedo = acolor;
  out.shadow = u.u_shadowMat * vec4<f32>(lifted, 1.0);
  out.csm0 = u.u_csm0 * vec4<f32>(lifted, 1.0);
  out.csm1 = u.u_csm1 * vec4<f32>(lifted, 1.0);
  out.csm2 = u.u_csm2 * vec4<f32>(lifted, 1.0);
  return out;
}

fn hash12(p: vec2<f32>) -> f32 {
  return fract(sin(dot(p, vec2<f32>(127.1, 311.7))) * 43758.5453);
}
// THE VOGEL DISK (the GL twin)
fn vogelLit(suv: vec2<f32>, sz: f32, b: f32, radiusTex: f32, rot: f32) -> f32 {
  var lit = 0.0;
  let ga = 2.39996323;
  for (var i = 0; i < 12; i = i + 1) {
    let fi = f32(i);
    let r = sqrt(fi / 12.0) * radiusTex * u.u_mode.y;
    let a = fi * ga + rot;
    let off = vec2<f32>(cos(a), sin(a)) * r;
    let d = textureSampleLevel(u_shadowMap, u_shadowSamp, suv + off, 0.0).r;
    lit = lit + select(1.0, 0.0, sz - b > d);
  }
  return lit / 12.0;
}

@fragment
fn fsMain(vin: VSOut) -> @location(0) vec4<f32> {
  let rot = hash12(vin.pos.xy) * 6.2831853;
  var lit = 1.0;
  var casc = -1.0;
  let techId = i32(u.u_tech.x + 0.5);
  if (techId == 3) {
    // THE CSM PATH (the GL twin): the cascade by the linear view depth
    var idx: i32 = 2;
    if (vin.depth < 18.0) { idx = 1; }
    if (vin.depth < 6.0) { idx = 0; }
    var vc = vin.csm0;
    if (idx == 1) { vc = vin.csm1; }
    if (idx == 2) { vc = vin.csm2; }
    let s = vc.xyz / vc.w;
    // the mats arrive as Q·MVP (the quadrant baked in); the WG rasterizer
    // flips y at write, so the read flips y back
    let suv = vec2<f32>((s.x + 1.0) * 0.5, (1.0 - s.y) * 0.5);
    let sz = s.z * 0.5 + 0.5;
    let slope = max(abs(dpdx(sz)), abs(dpdy(sz)));
    // THE FAR CASCADE (227o): see the GL twin — the far bias triples and
    // the disk widens to 2.5 texels (the taps average the depth gradient).
    let farMul: f32 = select(1.0, 3.0, idx == 2);
    let farCap: f32 = select(0.0012, 0.0025, idx == 2);
    let b = min((u.u_mode.z + u.u_mode.x * slope) * farMul, farCap);
    if (s.x > -1.0 && s.x < 1.0 && s.y > -1.0 && s.y < 1.0 && sz < 1.0) {
      lit = vogelLit(suv, sz, b, select(1.5, 1.8, idx == 2), rot);
      casc = f32(idx);
    }
  } else if (techId == 2) {
    // THE VSM PATH (the GL twin): the Chebyshev inequality
    let s = vin.shadow.xyz / vin.shadow.w;
    let suv = vec2<f32>(s.x * 0.5 + 0.5, 0.5 - s.y * 0.5);
    let sz = s.z * 0.5 + 0.5;
    if (suv.x > 0.0 && suv.x < 1.0 && suv.y > 0.0 && suv.y < 1.0 && sz < 1.0) {
      let m = textureSampleLevel(u_shadowMap, u_shadowSamp, suv, 0.0).rg;
      let d = sz - u.u_mode.z;
      var variance = max(m.g - m.r * m.r, u.u_tech.z);
      // THE VARIANCE CEILING (227q): see the GL twin — the base band died.
      variance = min(variance, 0.0015);
      lit = select(1.0, pow(clamp(variance / (variance + d * d), 0.0, 1.0), 3.0), d > m.r);
    }
  } else {
    let s = vin.shadow.xyz / vin.shadow.w;
    let suv = vec2<f32>(s.x * 0.5 + 0.5, 0.5 - s.y * 0.5);
    let sz = s.z * 0.5 + 0.5;
    let slope = max(abs(dpdx(sz)), abs(dpdy(sz)));
    // THE PLAIN CAP IS 0.0004 (227p): see the GL twin — the old 0.0012 was
    // a ~7 cm world bias at this ortho span: the base line + the washed-out
    // far shadows.
    let b = min(u.u_mode.z + u.u_mode.x * slope, 0.0003);
    if (suv.x > 0.0 && suv.x < 1.0 && suv.y > 0.0 && suv.y < 1.0 && sz < 1.0) {
      if (techId == 1) {
        // THE PCSS PATH (the GL twin)
        var blockSum = 0.0;
        var blockN = 0.0;
        let ga = 2.39996323;
        for (var i = 0; i < 8; i = i + 1) {
          let fi = f32(i);
          let r = sqrt(fi / 8.0) * 4.0 * u.u_mode.y;
          let a = fi * ga + rot;
          let off = vec2<f32>(cos(a), sin(a)) * r;
          let dd = textureSampleLevel(u_shadowMap, u_shadowSamp, suv + off, 0.0).r;
          if (dd < sz - b) { blockSum = blockSum + dd; blockN = blockN + 1.0; }
        }
        if (blockN > 0.5) {
          let avgB = blockSum / blockN;
          let penTex = clamp((u.u_tech.y / u.u_csmInfo.z) * ((sz - avgB) / max(avgB, 1e-4)) / u.u_mode.y,
                             1.0, u.u_tech.w);
          lit = vogelLit(suv, sz, b, penTex, rot);
        }
      } else {
        lit = vogelLit(suv, sz, b, 1.5, rot);
      }
    }
  }
  let n = normalize(vin.normal);
  let nl = max(dot(n, normalize(u.u_lightDir.xyz)), 0.0);
  var color = vin.albedo * (u.u_lightCol.rgb * nl * lit + u.u_lightCol.a * vec3<f32>(0.9, 0.95, 1.0));
  if (casc >= 0.0 && u.u_mode2.y > 0.5) {
    let tint = select(vec3<f32>(0.0, 0.0, 0.25),
                      select(vec3<f32>(0.0, 0.25, 0.0), vec3<f32>(0.25, 0.0, 0.0), casc < 0.5),
                      casc < 1.5);
    color = color + tint;
  }
  return vec4<f32>(color, vin.depth);
}`
}

// ── THE CSM DEPTH ENCODER: the scene ×3, one section per cascade; the mats
//    arrive ALREADY composed with the atlas quadrant remap (built in JS) ──

export function shadowDepthCsmShadersGL() {
  return {
    vertex: `#version 300 es
layout(location=0) in vec3 position;
layout(location=1) in float cascade;
uniform mat4 u_csm0;
uniform mat4 u_csm1;
uniform mat4 u_csm2;
void main() {
  vec4 p = cascade < 0.5 ? (u_csm0 * vec4(position, 1.0))
        : (cascade < 1.5 ? (u_csm1 * vec4(position, 1.0))
                         : (u_csm2 * vec4(position, 1.0)));
  gl_Position = p;
}`,
    fragment: `#version 300 es
precision highp float;
out vec4 o;
void main() {
  float d = gl_FragCoord.z;
  o = vec4(d, d, d, 1.0);
}`,
  }
}

export function shadowDepthCsmWGSL() {
  return `struct U {
  u_csm0: mat4x4<f32>,
  u_csm1: mat4x4<f32>,
  u_csm2: mat4x4<f32>,
}
@group(0) @binding(0) var<uniform> u: U;
@vertex
fn vsMain(@location(0) position: vec3<f32>, @location(1) cascade: f32) -> @builtin(position) vec4<f32> {
  var p = u.u_csm0 * vec4<f32>(position, 1.0);
  if (cascade >= 0.5) { p = u.u_csm1 * vec4<f32>(position, 1.0); }
  if (cascade >= 1.5) { p = u.u_csm2 * vec4<f32>(position, 1.0); }
  p.z = (p.z + p.w) * 0.5;
  return p;
}
@fragment
fn fsMain(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
  let d = pos.z;
  return vec4<f32>(d, d, d, 1.0);
}`
}

// ── THE VSM BLUR (L7): the separable 9-tap Gaussian over (mean, mean²) —
//    one pass per axis, ping-pong between two rgba16float surfaces ──

export function blurShadersGL() {
  return `#version 300 es
precision highp float;
uniform sampler2D u_src;
uniform vec4 u_dir; // x/y = the axis step (1,0)/(0,1), z = the radius texels
in vec2 v_uv;
out vec4 o;
void main() {
  vec2 px = u_dir.xy * u_dir.z / vec2(textureSize(u_src, 0));
  vec4 acc = texture(u_src, v_uv) * 0.227027;
  acc += (texture(u_src, v_uv + px) + texture(u_src, v_uv - px)) * 0.1945946;
  acc += (texture(u_src, v_uv + px * 2.0) + texture(u_src, v_uv - px * 2.0)) * 0.1216216;
  acc += (texture(u_src, v_uv + px * 3.0) + texture(u_src, v_uv - px * 3.0)) * 0.054054;
  acc += (texture(u_src, v_uv + px * 4.0) + texture(u_src, v_uv - px * 4.0)) * 0.016216;
  o = acc;
}`
}

export function blurWGSL() {
  return `@group(1) @binding(0) var srcSamp: sampler;
@group(1) @binding(1) var u_src: texture_2d<f32>;
struct U {
  u_dir: vec4<f32>,
}
@group(0) @binding(0) var<uniform> u: U;
@fragment
fn fsMain(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
  let px = u.u_dir.xy * u.u_dir.z / vec2<f32>(textureDimensions(u_src));
  var acc = textureSampleLevel(u_src, srcSamp, uv, 0.0) * 0.227027;
  acc = acc + (textureSampleLevel(u_src, srcSamp, uv + px, 0.0) + textureSampleLevel(u_src, srcSamp, uv - px, 0.0)) * 0.1945946;
  acc = acc + (textureSampleLevel(u_src, srcSamp, uv + px * 2.0, 0.0) + textureSampleLevel(u_src, srcSamp, uv - px * 2.0, 0.0)) * 0.1216216;
  acc = acc + (textureSampleLevel(u_src, srcSamp, uv + px * 3.0, 0.0) + textureSampleLevel(u_src, srcSamp, uv - px * 3.0, 0.0)) * 0.054054;
  acc = acc + (textureSampleLevel(u_src, srcSamp, uv + px * 4.0, 0.0) + textureSampleLevel(u_src, srcSamp, uv - px * 4.0, 0.0)) * 0.016216;
  return acc;
}`
}

// ── THE TAA RESOLVE (L9): the ping-pong history + the previous-VP
//    reprojection + the neighborhood clamp. The mesh writes the linear view
//    depth into the HDR alpha; the resolve unprojects the world position
//    from it, reprojects into the previous frame's clip space and clamps
//    the history to the current frame's 3×3 color envelope — the moving
//    shadow edges resolve immediately, the stationary Vogel noise keeps
//    averaging down ──

export function resolveShadersGL() {
  return `#version 300 es
precision highp float;
uniform sampler2D u_hdr;
uniform sampler2D u_hist;
uniform vec4 u_ta;      // x = the blend, y/z = the camera near/far, w = the y-flip flag
uniform mat4 u_invVP;
uniform mat4 u_prevVP;
in vec2 v_uv;
out vec4 o;
void main() {
  // THE GL2 SURFACE-FLIP (227n): the kit's GL2 surface pass rasterizes the
  // fullscreen quad mirrored vs the canvas pass (the flip metric:
  // corr(taa, flipY(plain)) = 0.954). The VSM blur self-cancels over its
  // two passes; the single resolve pass does not — read hdr/hist flipped,
  // keep the reproject math in the true pixel uv, and the flipped write
  // lands upright.
  vec2 suv = vec2(v_uv.x, 1.0 - v_uv.y);
  vec4 cur = texture(u_hdr, suv);
  float dv = max(cur.a, 1e-4);
  float ndcY = mix(v_uv.y * 2.0 - 1.0, 1.0 - v_uv.y * 2.0, u_ta.w);
  vec4 world = u_invVP * vec4(v_uv.x * 2.0 - 1.0, ndcY, ((u_ta.y + u_ta.z) - 2.0 * u_ta.y * u_ta.z / dv) / (u_ta.z - u_ta.y), 1.0);
  world /= world.w;
  vec4 prev = u_prevVP * world;
  vec2 puv = prev.xy / prev.w * 0.5 + 0.5;
  puv.y = mix(puv.y, 1.0 - puv.y, u_ta.w);
  vec3 hist = texture(u_hist, vec2(puv.x, 1.0 - puv.y)).rgb;
  vec3 mn = cur.rgb;
  vec3 mx = cur.rgb;
  vec2 ts = 1.0 / vec2(textureSize(u_hdr, 0));
  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      vec3 sc = texture(u_hdr, suv + vec2(float(dx), float(dy)) * ts).rgb;
      mn = min(mn, sc);
      mx = max(mx, sc);
    }
  }
  hist = clamp(hist, mn, mx);
  o = vec4(mix(cur.rgb, hist, u_ta.x), cur.a);
}`
}

export function resolveWGSL() {
  return `@group(1) @binding(0) var samp: sampler;
@group(1) @binding(1) var u_hdr: texture_2d<f32>;
@group(1) @binding(2) var u_hist: texture_2d<f32>;
struct U {
  u_ta: vec4<f32>,
  u_invVP: mat4x4<f32>,
  u_prevVP: mat4x4<f32>,
}
@group(0) @binding(0) var<uniform> u: U;
@fragment
fn fsMain(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
  let cur = textureSampleLevel(u_hdr, samp, uv, 0.0);
  let dv = max(cur.a, 1e-4);
  let ndcY = mix(uv.y * 2.0 - 1.0, 1.0 - uv.y * 2.0, u.u_ta.w);
  var world = u.u_invVP * vec4<f32>(uv.x * 2.0 - 1.0, ndcY, ((u.u_ta.y + u.u_ta.z) - 2.0 * u.u_ta.y * u.u_ta.z / dv) / (u.u_ta.z - u.u_ta.y), 1.0);
  world = world / world.w;
  let prev = u.u_prevVP * world;
  var puv = prev.xy / prev.w * 0.5 + 0.5;
  puv.y = mix(puv.y, 1.0 - puv.y, u.u_ta.w);
  let hist = textureSampleLevel(u_hist, samp, puv, 0.0).rgb;
  var mn = cur.rgb;
  var mx = cur.rgb;
  let ts = 1.0 / vec2<f32>(textureDimensions(u_hdr));
  for (var dy = -1; dy <= 1; dy = dy + 1) {
    for (var dx = -1; dx <= 1; dx = dx + 1) {
      let sc = textureSampleLevel(u_hdr, samp, uv + vec2<f32>(f32(dx), f32(dy)) * ts, 0.0).rgb;
      mn = min(mn, sc);
      mx = max(mx, sc);
    }
  }
  let clamped = clamp(hist, mn, mx);
  return vec4<f32>(mix(cur.rgb, clamped, u.u_ta.x), cur.a);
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
