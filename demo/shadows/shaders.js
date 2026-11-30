// demo/shadows — THE THREE.JS PORT (Task 228). The old rune shadow ladder
// (pcss, the 12-tap disks, the slope/normal-offset bias stack) is DELETED.
// Every shadow behavior below is a direct port of the three.js sources this
// library is measured against (r187, what threejs.org serves):
//   WebGLShadowMap        — the depth pass (native depth, MeshDepthMaterial,
//                           the shadowSide flip: FrontSide → cull FRONT for
//                           Basic/PCF/CSM, the material side → cull BACK for
//                           VSM); the map clear = depth 1.
//   shadowmap_pars        — getShadow: Basic = the single step compare;
//                           PCF = the 5-tap Vogel disk (radius 1 texel) with
//                           the IGN rotation and the HARDWARE-filtered
//                           compare (the depth texture's linear comparison =
//                           4 texel compares bilerped — reproduced by hand,
//                           the same math); VSM = the Chebyshev bound with
//                           the light-bleed remap (p−0.3)/0.65.
//   CSMShader             — the cascade pick by the linear view depth
//                           (linearDepth = viewDist/(shadowFar−cameraNear)),
//                           the sun applies ONLY inside [x,y) of the pick,
//                           the last cascade lights past its break unshadowed.
//   lights_phong/bsdfs    — RE_Direct_BlinnPhong: irradiance = dotNL·color;
//                           diffuse += irradiance·albedo/π; specular +=
//                           irradiance·F·(0.25·D), D = (shininess·0.5+1)/π·
//                           dotNH^shininess, F = Schlick(specular,1,dotVH);
//                           ambient → indirectDiffuse·albedo/π.
//   vsm.glsl              — the two-pass moment blur: vertical reads DEPTH,
//                           writes (mean, std); horizontal reads (mean, std)
//                           and folds std²+x²; 8 samples, stride 2/7, the
//                           offsets span ±radius pixels (radius 1).
//   The output transform  — three.js NoToneMapping + the sRGB OETF: the
//                           compose is plain linear→sRGB, no ACES, no
//                           exposure (the old chain's tonemap is gone).
// The shadow map itself is an rgba32float COLOR surface holding the NDC
// depth — the old rgba16float's 10-bit mantissa could not even represent
// the 1e-6 three.js bias; f32 gives the native depth-texture precision.

// ── THE DEPTH ENCODER (the WebGLShadowMap depth pass) ──────────────────
// One command per shadow map (the CSM tech renders four). The depth test
// keeps the nearest surface; the cull is the caller's (front — the
// shadowSide flip — or back for VSM).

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
  // the GL-style clip-z → the WG clip range [0,w]: the stored depth must
  // equal GL's gl_FragCoord.z for the compare math to be backend-agnostic
  p.z = (p.z + p.w) * 0.5;
  return p;
}
@fragment
fn fsMain(@builtin(position) pos: vec4<f32>) -> @location(0) vec4<f32> {
  let d = pos.z;
  return vec4<f32>(d, d, d, 1.0);
}`
}

// ── THE MESH (forward shading + the shadow tests) ──────────────────────

const RECIPROCAL_PI = 0.31830988618

const GL_PCF_COMMON = `
// Interleaved Gradient Noise — the per-pixel disk rotation (r187 exact)
float interleavedGradientNoise(vec2 position) {
  return fract(52.9829189 * fract(dot(position, vec2(0.06711056, 0.00583715))));
}
// Vogel disk sampling (r187 exact)
vec2 vogelDiskSample(int sampleIndex, int samplesCount, float phi) {
  const float goldenAngle = 2.399963229728653;
  float r = sqrt((float(sampleIndex) + 0.5) / float(samplesCount));
  float theta = float(sampleIndex) * goldenAngle + phi;
  return vec2(cos(theta), sin(theta)) * r;
}
`

// The GL shadow uv: the light NDC → the [0,1] map uv (the bias matrix's
// scale lives here — identical math to three.js's shadowMatrix·0.5).
// The WG twin flips y (the WG rasterizer mirrors the map at write).

export function meshShadersGL() {
  return {
    vertex: `#version 300 es
layout(location=0) in vec3 position;
layout(location=1) in vec3 normal;
layout(location=2) in vec3 acolor;
uniform mat4 u_mvp;
uniform mat4 u_view;
uniform mat4 u_s0;
uniform mat4 u_s1;
uniform mat4 u_s2;
uniform mat4 u_s3;
out vec3 v_normal;
out vec3 v_albedo;
out vec3 v_world;
out vec4 v_s0;
out vec4 v_s1;
out vec4 v_s2;
out vec4 v_s3;
out float v_dist;
void main() {
  v_normal = normal;
  v_albedo = acolor;
  vec4 w = vec4(position, 1.0);
  v_world = position;
  // vShadowCoord = shadowMatrix · worldPosition (r187, normalBias is 0 in
  // the reference example so the vertex offset is exactly nothing)
  v_s0 = u_s0 * w;
  v_s1 = u_s1 * w;
  v_s2 = u_s2 * w;
  v_s3 = u_s3 * w;
  vec4 mv = u_view * w;
  // the three.js vViewPosition.z = -(view z): the distance in front
  v_dist = -mv.z;
  gl_Position = u_mvp * w;
}`,
    fragment: `#version 300 es
precision highp float;
uniform vec4 u_lightDir;  // xyz = the to-light direction (the sun)
uniform vec4 u_sunCol;    // rgb = color·intensity, w = the shadow bias
uniform vec4 u_fillCol;   // rgb = the fill directional color·intensity
uniform vec4 u_fillDir;   // xyz = the fill to-light direction
uniform vec4 u_ambient;   // rgb = the ambient irradiance, w = shadowFar − cameraNear
uniform vec4 u_cascA;     // the cascade breaks: (x0,y0, x1,y1)
uniform vec4 u_cascB;     // (x2,y2, x3,y3)
uniform vec4 u_info;      // x = tech id, y = shadowRadius, z = shadowMapSize, w = the cascade debug tint
uniform vec4 u_specular;  // rgb = the Phong specular color (linear), w unused
uniform vec4 u_camPos;    // xyz = the camera world position, w = shininess
uniform mat4 u_s0;
uniform mat4 u_s1;
uniform mat4 u_s2;
uniform mat4 u_s3;
// Task 228c — THE TEXTURE ARRAY: the cascade maps are ONE array texture;
// the mesh binds it once and picks the layer in-shader (the plain techs
// ride layer 0). t_vsm — the VSM moment chain (a plain 2D texture: the
// blur passes read/write 2D surfaces).
precision highp sampler2DArray;
uniform sampler2DArray t_s0;
uniform sampler2DArray t_vsm;
in vec3 v_normal;
in vec3 v_albedo;
in vec3 v_world;
in vec4 v_s0;
in vec4 v_s1;
in vec4 v_s2;
in vec4 v_s3;
in float v_dist;
out vec4 o;
${GL_PCF_COMMON}
// THE HARDWARE COMPARE, BY HAND (the r187 PCF rides the depth texture's
// linear-filtered comparison: 4 texel compares, the verdicts bilerped by
// the fractional position — this is that math on the f32 color map).
float compareBilinear(sampler2DArray map, float layer, vec2 uv, float z, vec2 mapSize) {
  vec2 st = uv * mapSize - 0.5;
  vec2 base = floor(st);
  vec2 f = st - base;
  vec2 t = 1.0 / mapSize;
  float c00 = step(z, texture(map, vec3((base + vec2(0.5, 0.5)) * t, layer)).r);
  float c10 = step(z, texture(map, vec3((base + vec2(1.5, 0.5)) * t, layer)).r);
  float c01 = step(z, texture(map, vec3((base + vec2(0.5, 1.5)) * t, layer)).r);
  float c11 = step(z, texture(map, vec3((base + vec2(1.5, 1.5)) * t, layer)).r);
  return mix(mix(c00, c10, f.x), mix(c01, c11, f.x), f.y);
}
vec2 shadowUV(vec3 s) {
  return vec2((s.x + 1.0) * 0.5, (s.y + 1.0) * 0.5);
}
// THE PCF (r187 exact): 5 Vogel taps of radius 1 texel, the IGN rotation,
// each tap the filtered compare, the average.
float getShadowPCF(sampler2DArray map, float layer, vec4 shadowCoord, float bias, float radius, vec2 mapSize) {
  float shadow = 1.0;
  vec3 s = shadowCoord.xyz / shadowCoord.w;
  vec2 uv = shadowUV(s);
  float z = s.z * 0.5 + 0.5 + bias;
  bool inFrustum = uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0;
  bool frustumTest = inFrustum && z <= 1.0;
  if (frustumTest) {
    vec2 texelSize = vec2(1.0) / mapSize;
    vec2 r = vec2(radius) * texelSize;
    float phi = interleavedGradientNoise(gl_FragCoord.xy) * 6.283185307179586;
    float acc = 0.0;
    for (int i = 0; i < 5; i++) {
      acc += compareBilinear(map, layer, uv + vogelDiskSample(i, 5, phi) * r, z, mapSize);
    }
    shadow = acc * 0.2;
  }
  return shadow;
}
// THE BASIC (r187 exact): the single nearest compare.
float getShadowBasic(sampler2DArray map, float layer, vec4 shadowCoord, float bias) {
  float shadow = 1.0;
  vec3 s = shadowCoord.xyz / shadowCoord.w;
  vec2 uv = shadowUV(s);
  float z = s.z * 0.5 + 0.5 + bias;
  bool inFrustum = uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0;
  bool frustumTest = inFrustum && z <= 1.0;
  if (frustumTest) {
    shadow = step(z, texture(map, vec3(uv, layer)).r);
  }
  return shadow;
}
// THE VSM (r187 exact): the Chebyshev bound over the blurred moments with
// the light-bleed remap.
float getShadowVSM(sampler2DArray map, float layer, vec4 shadowCoord, float bias) {
  float shadow = 1.0;
  vec3 s = shadowCoord.xyz / shadowCoord.w;
  vec2 uv = shadowUV(s);
  float z = s.z * 0.5 + 0.5 + bias;
  bool inFrustum = uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0;
  bool frustumTest = inFrustum && z <= 1.0;
  if (frustumTest) {
    vec2 distribution = texture(map, vec3(uv, layer)).rg;
    float mean = distribution.x;
    float variance = distribution.y * distribution.y;
    float hard_shadow = step(z, mean);
    if (hard_shadow == 1.0) {
      shadow = 1.0;
    } else {
      variance = max(variance, 0.0000001);
      float d = z - mean;
      float p_max = variance / (variance + d * d);
      // the light-bleed reduction: [amount, 1] → [0, 1] (r187 exact)
      p_max = clamp((p_max - 0.3) / 0.65, 0.0, 1.0);
      shadow = max(hard_shadow, p_max);
    }
  }
  return shadow;
}
// RE_Direct_BlinnPhong (lights_phong_pars_fragment + bsdfs, r187 exact):
// shadow multiplies the light color BEFORE the irradiance — the diffuse and
// the specular share it, exactly three.js's directLight.color *= getShadow.
void reDirect(vec3 n, vec3 toLight, vec3 lightColor, vec3 viewDir, vec3 albedo, inout vec3 diffuse, inout vec3 specular) {
  float dotNL = clamp(dot(n, toLight), 0.0, 1.0);
  vec3 irradiance = dotNL * lightColor;
  diffuse += irradiance * albedo * ${RECIPROCAL_PI};
  vec3 halfDir = normalize(toLight + viewDir);
  float dotNH = clamp(dot(n, halfDir), 0.0, 1.0);
  float dotVH = clamp(dot(viewDir, halfDir), 0.0, 1.0);
  vec3 F = u_specular.rgb + (vec3(1.0) - u_specular.rgb) * pow(1.0 - dotVH, 5.0);
  float D = ${RECIPROCAL_PI} * (u_camPos.w * 0.5 + 1.0) * pow(dotNH, u_camPos.w);
  specular += irradiance * (F * (0.25 * D));
}
void main() {
  int techId = int(u_info.x + 0.5);
  vec3 n = normalize(v_normal);
  vec3 viewDir = normalize(u_camPos.xyz - v_world);
  vec3 albedo = v_albedo;
  // THE AMBIENT (RE_IndirectDiffuse): irradiance·albedo/π
  vec3 diffuse = u_ambient.rgb * albedo * ${RECIPROCAL_PI};
  vec3 specular = vec3(0.0);
  // THE FILL LIGHT (the example's additionalDirectionalLight, no shadow)
  reDirect(n, normalize(u_fillDir.xyz), u_fillCol.rgb, viewDir, albedo, diffuse, specular);
  // THE SUN + THE SHADOW TEST
  float sunShadow = 1.0;
  if (techId == 3) {
    // THE CASCADE PICK (CSMShader, no fade): linearDepth = viewDist/(far−near)
    float linearDepth = v_dist / u_ambient.w;
    int idx = 3;
    if (linearDepth < u_cascA.y) idx = 0;
    else if (linearDepth < u_cascA.w) idx = 1;
    else if (linearDepth < u_cascB.y) idx = 2;
    float cx = idx == 0 ? u_cascA.x : (idx == 1 ? u_cascA.z : u_cascB.x);
    float cy = idx == 0 ? u_cascA.y : (idx == 1 ? u_cascA.w : u_cascB.y);
    bool inRange = linearDepth >= cx && linearDepth < cy;
    vec4 sc = idx == 0 ? v_s0 : (idx == 1 ? v_s1 : (idx == 2 ? v_s2 : v_s3));
    if (inRange) {
      sunShadow = getShadowPCF(t_s0, float(idx), sc, u_sunCol.w, u_info.y, vec2(u_info.z));
    }
  } else if (techId == 2) {
    sunShadow = getShadowVSM(t_vsm, 0.0, v_s0, u_sunCol.w);
  } else if (techId == 0) {
    sunShadow = getShadowBasic(t_s0, 0.0, v_s0, u_sunCol.w);
  } else {
    sunShadow = getShadowPCF(t_s0, 0.0, v_s0, u_sunCol.w, u_info.y, vec2(u_info.z));
  }
  reDirect(n, normalize(u_lightDir.xyz), u_sunCol.rgb * sunShadow, viewDir, albedo, diffuse, specular);
  // THE CASCADE DEBUG TINT (?debug=cascade)
  if (techId == 3 && u_info.w > 0.5) {
    float ld = v_dist / u_ambient.w;
    float t = ld < u_cascA.y ? 0.0 : (ld < u_cascA.w ? 1.0 : (ld < u_cascB.y ? 2.0 : 3.0));
    diffuse += (t < 0.5) ? vec3(0.10, 0.0, 0.0)
             : ((t < 1.5) ? vec3(0.0, 0.10, 0.0)
             : ((t < 2.5) ? vec3(0.0, 0.0, 0.10) : vec3(0.10, 0.10, 0.0)));
  }
  o = vec4(diffuse + specular, v_dist);
}`,
  }
}

// THE WG TWIN — the same math; the differences are the WG dialect
// (textureSampleLevel over the unfilterable f32 map, the y-flip of the
// shadow uv — the WG rasterizer mirrors the map at write — and the clip-z
// remap in the vertex).
export function meshShadersWG() {
  return `struct U {
  u_mvp: mat4x4<f32>,
  u_view: mat4x4<f32>,
  u_s0: mat4x4<f32>,
  u_s1: mat4x4<f32>,
  u_s2: mat4x4<f32>,
  u_s3: mat4x4<f32>,
  u_lightDir: vec4<f32>,
  u_sunCol: vec4<f32>,
  u_fillCol: vec4<f32>,
  u_fillDir: vec4<f32>,
  u_ambient: vec4<f32>,
  u_cascA: vec4<f32>,
  u_cascB: vec4<f32>,
  u_info: vec4<f32>,
  u_specular: vec4<f32>,
  u_camPos: vec4<f32>,
}
@group(0) @binding(0) var<uniform> u: U;
// Task 228c — the cascade maps are ONE array texture (the layer picked
// in-shader; the plain techs ride layer 0); t_vsm — the blurred moment
// chain (a plain 2D texture).
@group(1) @binding(0) var s0samp: sampler;
@group(1) @binding(1) var t_s0: texture_2d_array<f32>;
@group(1) @binding(2) var t_vsm: texture_2d_array<f32>;

// the fragment's framebuffer coords — the IGN input (the gl_FragCoord.xy twin)
var<private> vinFrag: vec2<f32> = vec2<f32>(0.0);

struct VSOut {
  @builtin(position) pos: vec4<f32>,
  @location(0) normal: vec3<f32>,
  @location(1) albedo: vec3<f32>,
  @location(2) world: vec3<f32>,
  @location(3) s0: vec4<f32>,
  @location(4) s1: vec4<f32>,
  @location(5) s2: vec4<f32>,
  @location(6) s3: vec4<f32>,
  @location(7) dist: f32,
}
@vertex
fn vsMain(@location(0) position: vec3<f32>, @location(1) normal: vec3<f32>, @location(2) acolor: vec3<f32>) -> VSOut {
  var out: VSOut;
  out.normal = normal;
  out.albedo = acolor;
  out.world = position;
  let w = vec4<f32>(position, 1.0);
  out.s0 = u.u_s0 * w;
  out.s1 = u.u_s1 * w;
  out.s2 = u.u_s2 * w;
  out.s3 = u.u_s3 * w;
  let mv = u.u_view * w;
  out.dist = -mv.z;
  var clip = u.u_mvp * w;
  // the GL-style clip-z → the WG clip range [0,w]
  clip.z = (clip.z + clip.w) * 0.5;
  out.pos = clip;
  return out;
}

fn interleavedGradientNoise(position: vec2<f32>) -> f32 {
  return fract(52.9829189 * fract(dot(position, vec2<f32>(0.06711056, 0.00583715))));
}
fn vogelDiskSample(sampleIndex: i32, samplesCount: i32, phi: f32) -> vec2<f32> {
  let goldenAngle = 2.399963229728653;
  let r = sqrt((f32(sampleIndex) + 0.5) / f32(samplesCount));
  let theta = f32(sampleIndex) * goldenAngle + phi;
  return vec2<f32>(cos(theta), sin(theta)) * r;
}
// the WG shadow uv: the WG map is y-mirrored vs GL (the raster flip) — read
// flipped; the compare math is otherwise backend-identical
fn shadowUV(s: vec3<f32>) -> vec2<f32> {
  return vec2<f32>((s.x + 1.0) * 0.5, (1.0 - s.y) * 0.5);
}
fn compareBilinear(map: texture_2d_array<f32>, samp: sampler, layer: i32, uv: vec2<f32>, z: f32, mapSize: vec2<f32>) -> f32 {
  let st = uv * mapSize - vec2<f32>(0.5);
  let base = floor(st);
  let f = st - base;
  let t = vec2<f32>(1.0) / mapSize;
  let c00 = step(z, textureSampleLevel(map, samp, (base + vec2<f32>(0.5, 0.5)) * t, layer, 0.0).r);
  let c10 = step(z, textureSampleLevel(map, samp, (base + vec2<f32>(1.5, 0.5)) * t, layer, 0.0).r);
  let c01 = step(z, textureSampleLevel(map, samp, (base + vec2<f32>(0.5, 1.5)) * t, layer, 0.0).r);
  let c11 = step(z, textureSampleLevel(map, samp, (base + vec2<f32>(1.5, 1.5)) * t, layer, 0.0).r);
  return mix(mix(c00, c10, f.x), mix(c01, c11, f.x), f.y);
}
fn getShadowPCF(map: texture_2d_array<f32>, samp: sampler, layer: i32, shadowCoord: vec4<f32>, bias: f32, radius: f32, mapSize: vec2<f32>) -> f32 {
  var shadow = 1.0;
  let s = shadowCoord.xyz / shadowCoord.w;
  let uv = shadowUV(s);
  let z = s.z * 0.5 + 0.5 + bias;
  let inFrustum = uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0;
  let frustumTest = inFrustum && z <= 1.0;
  if (frustumTest) {
    let texelSize = vec2<f32>(1.0) / mapSize;
    let r = vec2<f32>(radius) * texelSize;
    let phi = interleavedGradientNoise(vinFrag.xy) * 6.283185307179586;
    var acc = 0.0;
    for (var i = 0; i < 5; i = i + 1) {
      acc = acc + compareBilinear(map, samp, layer, uv + vogelDiskSample(i, 5, phi) * r, z, mapSize);
    }
    shadow = acc * 0.2;
  }
  return shadow;
}
fn getShadowBasic(map: texture_2d_array<f32>, samp: sampler, layer: i32, shadowCoord: vec4<f32>, bias: f32) -> f32 {
  var shadow = 1.0;
  let s = shadowCoord.xyz / shadowCoord.w;
  let uv = shadowUV(s);
  let z = s.z * 0.5 + 0.5 + bias;
  let inFrustum = uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0;
  let frustumTest = inFrustum && z <= 1.0;
  if (frustumTest) {
    shadow = step(z, textureSampleLevel(map, samp, uv, layer, 0.0).r);
  }
  return shadow;
}
fn getShadowVSM(map: texture_2d_array<f32>, samp: sampler, layer: i32, shadowCoord: vec4<f32>, bias: f32) -> f32 {
  var shadow = 1.0;
  let s = shadowCoord.xyz / shadowCoord.w;
  let uv = shadowUV(s);
  let z = s.z * 0.5 + 0.5 + bias;
  let inFrustum = uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0;
  let frustumTest = inFrustum && z <= 1.0;
  if (frustumTest) {
    let distribution = textureSampleLevel(map, samp, uv, layer, 0.0).rg;
    let mean = distribution.x;
    var variance = distribution.y * distribution.y;
    let hard_shadow = step(z, mean);
    if (hard_shadow == 1.0) {
      shadow = 1.0;
    } else {
      variance = max(variance, 0.0000001);
      let d = z - mean;
      var p_max = variance / (variance + d * d);
      p_max = clamp((p_max - 0.3) / 0.65, 0.0, 1.0);
      shadow = max(hard_shadow, p_max);
    }
  }
  return shadow;
}
fn reDirect(n: vec3<f32>, toLight: vec3<f32>, lightColor: vec3<f32>, viewDir: vec3<f32>, albedo: vec3<f32>, diffuse: ptr<function, vec3<f32>>, specular: ptr<function, vec3<f32>>) {
  let dotNL = clamp(dot(n, toLight), 0.0, 1.0);
  let irradiance = dotNL * lightColor;
  *diffuse = *diffuse + irradiance * albedo * ${RECIPROCAL_PI};
  let halfDir = normalize(toLight + viewDir);
  let dotNH = clamp(dot(n, halfDir), 0.0, 1.0);
  let dotVH = clamp(dot(viewDir, halfDir), 0.0, 1.0);
  let F = u.u_specular.rgb + (vec3<f32>(1.0) - u.u_specular.rgb) * pow(1.0 - dotVH, 5.0);
  let D = ${RECIPROCAL_PI} * (u.u_camPos.w * 0.5 + 1.0) * pow(dotNH, u.u_camPos.w);
  *specular = *specular + irradiance * (F * (0.25 * D));
}

@fragment
fn fsMain(vin: VSOut) -> @location(0) vec4<f32> {
  vinFrag = vin.pos.xy;
  let techId = i32(u.u_info.x + 0.5);
  let n = normalize(vin.normal);
  let viewDir = normalize(u.u_camPos.xyz - vin.world);
  let albedo = vin.albedo;
  var diffuse = u.u_ambient.rgb * albedo * ${RECIPROCAL_PI};
  var specular = vec3<f32>(0.0);
  reDirect(n, normalize(u.u_fillDir.xyz), u.u_fillCol.rgb, viewDir, albedo, &diffuse, &specular);
  var sunShadow = 1.0;
  if (techId == 3) {
    let linearDepth = vin.dist / u.u_ambient.w;
    var idx = 3;
    if (linearDepth < u.u_cascA.y) { idx = 0; }
    else if (linearDepth < u.u_cascA.w) { idx = 1; }
    else if (linearDepth < u.u_cascB.y) { idx = 2; }
    var cx = u.u_cascB.x;
    var cy = u.u_cascB.y;
    if (idx == 0) { cx = u.u_cascA.x; cy = u.u_cascA.y; }
    if (idx == 1) { cx = u.u_cascA.z; cy = u.u_cascA.w; }
    let inRange = linearDepth >= cx && linearDepth < cy;
    var sc = vin.s3;
    if (idx == 0) { sc = vin.s0; }
    if (idx == 1) { sc = vin.s1; }
    if (idx == 2) { sc = vin.s2; }
    if (inRange) {
      let ms = vec2<f32>(u.u_info.z);
      sunShadow = getShadowPCF(t_s0, s0samp, i32(idx), sc, u.u_sunCol.w, u.u_info.y, ms);
    }
  } else if (techId == 2) {
    sunShadow = getShadowVSM(t_vsm, s0samp, 0, vin.s0, u.u_sunCol.w);
  } else if (techId == 0) {
    sunShadow = getShadowBasic(t_s0, s0samp, 0, vin.s0, u.u_sunCol.w);
  } else {
    sunShadow = getShadowPCF(t_s0, s0samp, 0, vin.s0, u.u_sunCol.w, u.u_info.y, vec2<f32>(u.u_info.z));
  }
  reDirect(n, normalize(u.u_lightDir.xyz), u.u_sunCol.rgb * sunShadow, viewDir, albedo, &diffuse, &specular);
  if (techId == 3 && u.u_info.w > 0.5) {
    let ld = vin.dist / u.u_ambient.w;
    let t = select(3.0, select(2.0, select(1.0, 0.0, ld < u.u_cascA.y), ld < u.u_cascA.w), ld < u.u_cascB.y);
    let tint = select(vec3<f32>(0.10, 0.10, 0.0),
                      select(vec3<f32>(0.0, 0.0, 0.10),
                      select(vec3<f32>(0.0, 0.10, 0.0), vec3<f32>(0.10, 0.0, 0.0), t < 0.5), t < 1.5), t < 2.5);
    diffuse = diffuse + tint;
  }
  return vec4<f32>(diffuse + specular, vin.dist);
}`
}

// ── THE VSM MOMENT BLUR (vsm.glsl, r187 exact): the vertical pass reads
//    DEPTH (.r) and writes (mean, std); the horizontal pass reads (mean,
//    std) and folds std²+x² back into the second moment; 8 samples, the
//    offsets span ±radius pixels (radius = shadowRadius = 1) along the
//    pass's own axis (vertical = Y, horizontal = X, three.js exact). ──

const VSM_TAP = (horizontal) => horizontal ? 'vec2(uvOffset, 0.0)' : 'vec2(0.0, uvOffset)'

// Task 228c — the VSM chain rides TEXTURE ARRAYS end to end (the encoder
// writes the shadow array; the blur reads arrays and writes 1-layer
// arrays) — u_src is a sampler2DArray, the fetch layer is the constant 0.
const VSM_BODY_GL = (horizontal) => horizontal
  ? `    vec2 distribution = texture(u_src, vec3(uvTap, 0.0)).rg;
    mean += distribution.x;
    squared_mean += distribution.y * distribution.y + distribution.x * distribution.x;`
  : `    float depth = texture(u_src, vec3(uvTap, 0.0)).r;
    mean += depth;
    squared_mean += depth * depth;`

const VSM_BODY_WG = (horizontal) => horizontal
  ? `    let distribution = textureSampleLevel(u_src, srcSamp, uvTap, 0, 0.0).rg;
    mean = mean + distribution.x;
    squared_mean = squared_mean + distribution.y * distribution.y + distribution.x * distribution.x;`
  : `    let depth = textureSampleLevel(u_src, srcSamp, uvTap, 0, 0.0).r;
    mean = mean + depth;
    squared_mean = squared_mean + depth * depth;`

export function blurShadersGL() {
  return (horizontal) => `#version 300 es
precision highp float;
precision highp sampler2DArray;
uniform sampler2DArray u_src;
uniform vec4 u_dir; // x/y = the resolution (pixels), z = the radius (pixels)
in vec2 v_uv;
out vec4 o;
void main() {
  const float samples = 8.0;
  float mean = 0.0;
  float squared_mean = 0.0;
  float uvStride = samples <= 1.0 ? 0.0 : 2.0 / (samples - 1.0);
  float uvStart = samples <= 1.0 ? 0.0 : -1.0;
  for (float i = 0.0; i < samples; i++) {
    float uvOffset = uvStart + i * uvStride;
    vec2 uvTap = v_uv + ${VSM_TAP(horizontal)} * u_dir.z / u_dir.xy;
${VSM_BODY_GL(horizontal)}
  }
  mean = mean / samples;
  squared_mean = squared_mean / samples;
  float std_dev = sqrt(max(0.0, squared_mean - mean * mean));
  o = vec4(mean, std_dev, 0.0, 1.0);
}`
}

export function blurWGSL() {
  return (horizontal) => `@group(1) @binding(0) var srcSamp: sampler;
@group(1) @binding(1) var u_src: texture_2d_array<f32>;
struct U {
  u_dir: vec4<f32>,
}
@group(0) @binding(0) var<uniform> u: U;
@fragment
fn fsMain(@location(0) v_uv: vec2<f32>) -> @location(0) vec4<f32> {
  let samples = 8.0;
  var mean = 0.0;
  var squared_mean = 0.0;
  let uvStride = select(0.0, 2.0 / (samples - 1.0), samples > 1.0);
  let uvStart = select(0.0, -1.0, samples > 1.0);
  for (var i = 0.0; i < samples; i = i + 1.0) {
    let uvOffset = uvStart + i * uvStride;
    let uvTap = v_uv + vec2<f32>(0.0, uvOffset) * u.u_dir.z / u.u_dir.xy;
${VSM_BODY_WG(horizontal)}
  }
  mean = mean / samples;
  squared_mean = squared_mean / samples;
  let std_dev = sqrt(max(0.0, squared_mean - mean * mean));
  return vec4<f32>(mean, std_dev, 0.0, 1.0);
}`
}

// ── THE TAA RESOLVE (L9, unchanged from the fixed GL flip round): the
//    ping-pong history + the previous-VP reprojection + the clamp ──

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

// ── THE COMPOSE: three.js's output transform — NoToneMapping + the sRGB
//    OETF. No ACES, no exposure: the HDR color goes straight to sRGB. ──

export function composeFS_GLSL() {
  return `#version 300 es
precision highp float;
uniform sampler2D u_hdr;
in vec2 v_uv;
out vec4 o;
vec3 linearToSRGB(vec3 c) {
  return mix(1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055, 12.92 * c, vec3(lessThanEqual(c, vec3(0.0031308))));
}
void main() {
  // the pass quad's uv is top-left-origin (the WG texture convention); the
  // GL canvas is bottom-up — flip Y so the GL leg reads the FBO upright
  vec2 uv = vec2(v_uv.x, 1.0 - v_uv.y);
  vec3 hdr = texture(u_hdr, uv).rgb;
  o = vec4(linearToSRGB(hdr), 1.0);
}`
}

export function composeWGSL() {
  return `@group(1) @binding(0) var u_hdrSamp: sampler;
@group(1) @binding(1) var u_hdr: texture_2d<f32>;
@fragment
fn fsMain(@location(0) uv: vec2<f32>) -> @location(0) vec4<f32> {
  let hdr = textureSampleLevel(u_hdr, u_hdrSamp, uv, 0.0).rgb;
  let c = max(hdr, vec3<f32>(0.0));
  let hi = 1.055 * pow(c, vec3<f32>(1.0 / 2.4)) - vec3<f32>(0.055);
  let lo = 12.92 * c;
  let srgb = select(hi, lo, vec3<bool>(c.x <= 0.0031308, c.y <= 0.0031308, c.z <= 0.0031308));
  return vec4<f32>(srgb, 1.0);
}`
}
