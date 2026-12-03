// WebGPU facade contract: fat operations over device/queue.

import type { TextureFormat, GpuTimer } from '@rune/core'
import type { GpuPipelineDesc } from './pipeline/pipelineCache.ts'

/** Source for atomic texture upload (without streaming/chunking).
 *  WebGPU ExternalImageSource = ImageBitmap | HTMLCanvasElement | HTMLVideoElement |
 *  VideoFrame | OffscreenCanvas (with getContext('2d') | 'webgl' | 'webgl2' | 'webgpu'). */
export type GPUImageSource =
  | ImageBitmap
  | HTMLCanvasElement
  | HTMLVideoElement
  | OffscreenCanvas
  | VideoFrame

/** Source dimensions for copyExternalImageToTexture.
 *
 *  WebGPU requires copySize to match the size of the copied source
 *  region — otherwise "Copy rect is out of bounds of external image". We
 *  cannot pass the "destination texture size" as copySize (which the
 *  unified renderer did before): a smaller source → out of bounds.
 *
 *  We extract width/height from source:
 *   • ImageBitmap / OffscreenCanvas / HTMLCanvasElement: .width / .height
 *   • HTMLVideoElement: .videoWidth / .videoHeight (the video may not be
 *     fully loaded — then 0×0, which WebGPU will reject; that is the
 *     caller's responsibility)
 *   • VideoFrame: .displayWidth / .displayHeight (coded* may include padding)
 */
export function externalImageSize(source: GPUImageSource): readonly [number, number] {
  // ImageBitmap, HTMLCanvasElement, OffscreenCanvas — all have .width/.height
  // HTMLVideoElement — has .videoWidth/.videoHeight (while .width/.height is
  // the element's CSS size, useless for the GPU)
  if (typeof HTMLVideoElement !== 'undefined' && source instanceof HTMLVideoElement) {
    return [source.videoWidth || 0, source.videoHeight || 0]
  }
  // VideoFrame — displayWidth/displayHeight (preferred over coded*, which
  // may include codec alignment)
  const vf = source as { displayWidth?: number; displayHeight?: number; codedWidth?: number; codedHeight?: number }
  if (typeof vf.displayWidth === 'number' && typeof vf.displayHeight === 'number' && vf.displayWidth > 0) {
    return [vf.displayWidth, vf.displayHeight]
  }
  if (typeof vf.codedWidth === 'number' && typeof vf.codedHeight === 'number' && vf.codedWidth > 0) {
    return [vf.codedWidth, vf.codedHeight]
  }
  // ImageBitmap / HTMLCanvasElement / OffscreenCanvas — the simple path
  const s = source as { width?: number; height?: number }
  return [s.width ?? 0, s.height ?? 0]
}

// Type utility for ConditionalTypes (moved out to avoid spawning copies in types)
// (globalType was removed in Task 71: the only use — a conditional VideoFrame —
// was replaced with a direct VideoFrame reference from lib.dom; WebCodecs types
// exist in the environment.)

/** Task 196 (Hi-Z occlusion culling) — a TEXTURE binding of a compute
 *  family. The pre-196 family is buffer-only (the particles contract);
 *  the Hi-Z pyramid needs kernels that READ textures: the z-prepass tile
 *  (an r32float color target holding NDC depth) feeds mip 0, the cull
 *  kernel samples the pyramid through a texture view. Read-only roles
 *  only — storage-texture writes stay OUT of the family contract (the
 *  buffer-side pyramid fits it exactly; a storage-texture contract is a
 *  separate future step with its own validation).
 *
 *  kind:
 *   • 'sampled' — texture_2d<f32>, sampleType 'unfilterable-float'
 *     (textureLoad ONLY — legal for every float/unorm format, including
 *     r32float without 'float32-filterable'; textureSample would be a
 *     validation error, the facade does not guess);
 *   • 'depth'   — texture_depth_2d (depth32float / depth24plus; the
 *     textbook Hi-Z source — textureLoad returns the normalized depth).
 *
 *  The binding slots continue AFTER the family's buffer slots: buffers
 *  own 0..5, textures own 6..6+N-1 in ONE @group(0) bind group. The
 *  view is the texture's full mip-chain by default (textureLoad's level
 *  argument is dynamic — the cull kernel picks the mip per instance);
 *  baseMipLevel/mipLevelCount create a sub-range view instead.
 *
 *  Contract: the texture must exist at createCompute time (a loud
 *  onGpuError otherwise — same as a missing external buffer); a
 *  depth-kind binding needs a DEPTH-format texture (checked the same
 *  way). The WGSL must declare the slots itself
 *  (`@group(0) @binding(6) var z: texture_2d<f32>;`) — the layout is
 *  built from this descriptor, the shader must match it. */
export type GpuComputeTexture = {
  readonly kind: 'sampled' | 'depth'
  readonly textureId: number
  readonly baseMipLevel?: number
  readonly mipLevelCount?: number
}

/** Handle that GPUFacade invokes at the right moments for writeTimestamp.
 *  Created by createGpuGpuTimer together with GpuTimer (core). Installed
 *  into GPUFacade via installTimer(). realGPU calls handle.onBeginPass /
 *  onEndPass / onSubmit at the right moments of the command stream. */
export interface GpuTimerHandle {
  onBeginPass(pass: GPURenderPassEncoder): void
  onEndPass(pass: GPURenderPassEncoder): void
  onSubmit(encoder: GPUCommandEncoder): void
}

/** M5 (Task 73): pipeline vertex buffer slot.
 *  number — tight layout (arrayStride = size*4, offset 0);
 *  object — feed interleaving: stride (record bytes) + offset (field bytes).
 *  The pipeline builds GPUVertexBufferLayout: arrayStride=stride,
 *  attribute offset=offset, format by size.
 *  Task 75: step='instance' → stepMode 'instance' (a feed record is read
 *  once per instance — quad-stars; corners are expanded from
 *  @builtin(vertex_index) in the shader).
 *  Task 223 — THE QUANTIZED FEED: `format` overrides the size-derived
 *  float32 pick ('snorm16x4' 8 B · 'snorm8x4' 4 B · 'snorm16x2' 4 B —
 *  the shader receives normalized f32 components either way; the
 *  arrayStride follows the FORMAT when stride is not given). A hero mesh
 *  with an unshared triangle-cloud soup (a tree's 300k-leaf foliage) is
 *  vertex-BANDWIDTH-bound — quantized attributes halve the bytes and the
 *  mobile GPU's vertex fetch with them. */
export type GpuAttrSlot = number | {
  readonly size: number
  readonly stride?: number
  readonly offset?: number
  readonly step?: 'vertex' | 'instance'
  readonly format?: 'snorm16x4' | 'snorm8x4' | 'snorm16x2'
}

export interface GPUFacade {
  configure(width: number, height: number): void
  resize(width: number, height: number): void
  /** format 'canvas' — the canvas format (targets need it so that
   *  pipelines fit both the canvas and the surface).
   *  Task 67 HDR: 'rgba16float' (8 B/pixel, filterable+renderable core)
   *  and 'rgba32float' (16 B/pixel, renderable core; linear filtering
   *  requires feature 'float32-filterable' — without it the facade's
   *  sampler degrades to nearest). Parity with WebGL2 createTexture({format}).
   *
   *  options.mipLevels (default 1): the number of mip levels in the chain.
   *  If >1 — mipLevelCount in the descriptor, a sampler with
   *  mipmapFilter='linear' (minification picks the mip by distance, the
   *  analogue of LINEAR_MIPMAP_LINEAR in WebGL2).
   *  copyExternalImageToTexture writes into mip 0; for other mips —
   *  copyExternalImageToTextureMip.
   *
   *  Contract: WebGPU automatically uses the mip-chain when sampling if
   *  mipLevelCount>1. Unloaded mips return zeros. For progressive
   *  streaming (MipStreamer) it is recommended to keep lodMaxClamp at the
   *  highest loaded mip — but that is the responsibility of the texture
   *  wrapper, not the facade. */
  createTexture(
    width: number,
    height: number,
    format?: TextureFormat,
    options?: { mipLevels?: number; maxAnisotropy?: number; wrap?: 'clamp' | 'repeat'; layers?: number },
  ): number
  /** Task 228c — the texture's shape for the layer-surface validation:
   *  { width, height, format (the GPU storage string), layers }. The
   *  facade resolves its canonical id before comparing. */
  textureInfo(textureId: number): { width: number; height: number; format: string; layers: number }
  texSubImage2D(textureId: number, x: number, y: number, width: number, height: number, bytes: Uint8Array): void
  /** Atomic upload from bitmap/canvas/video into mip 0 — a single
   *  copyExternalImageToTexture call.
   *
   *  Semantics (fix for the "Copy rect is out of bounds of external image" bug):
   *   • dstX, dstY — origin in the destination texture (where to write)
   *   • copyWidth, copyHeight — size of the copied region (= source size,
   *     NOT the texture size). Must be ≤ source.width/height and ≤
   *     (texture.width - dstX) / (texture.height - dstY), otherwise WebGPU
   *     will throw a validation error.
   *   • flipY (default false) — if true, the source is flipped along Y
   *     BEFORE copying. WebGPU supports this option natively via
   *     GPUCopyExternalImageSourceInfo.flipY. Parity with WebGL2:
   *     UNPACK_FLIP_Y_WEBGL does the same — flipY=true on both backends
   *     gives an identical result.
   *
   *  For a full-texture upload: dstX=0, dstY=0, copyWidth=texture.width,
   *  copyHeight=texture.height (when the source size matches).
   *
   *  For a sub-region upload (atlas packing): dstX=slot.x, dstY=slot.y,
   *  copyWidth=source.width, copyHeight=source.height. */
  copyExternalImageToTexture(
    textureId: number,
    source: GPUImageSource,
    dstX: number,
    dstY: number,
    copyWidth: number,
    copyHeight: number,
    flipY?: boolean,
  ): void
  /** Upload of a specific mip level. copyExternalImageToTexture with
   *  destination.mipLevel=level. The source must have size N/(2^level).
   *  Used by MipStreamer for progressive mip upload.
   *
   *  Semantics: dstX/dstY — origin in the mip level, copyWidth/copyHeight —
   *  size of the copied region (usually = mip size = N/(2^level)).
   *  flipY (default false) — analogue of copyExternalImageToTexture (see above).
   *
   *  WebGPU parity with WebGL2 texImage2DLevel. */
  copyExternalImageToTextureMip(
    textureId: number,
    mipLevel: number,
    source: GPUImageSource,
    dstX: number,
    dstY: number,
    copyWidth: number,
    copyHeight: number,
    flipY?: boolean,
  ): void
  /** Task 178 — THE MERGED UPLOAD: bindingWindow is the executor's MAX
   *  per-slice window for a coalesced run of adjacent dirty slices (the
   *  range check needs the largest single block, not the merged length).
   *  Omitted — the call's own length (the pre-178 contract). */
  uploadUniforms(offset: number, data: Uint8Array, bindingWindow?: number): void
  /** M5 (Task 73): vertex buffer slot — a number (tight: size×4 bytes,
   *  offset 0 — backward compatibility) OR a feed interleaving descriptor
   *  (size components, stride record bytes, offset field bytes).
   *  Task 75: desc — rasterization state (blend/depth/cull/
   *  primitive) from GpuPipelineDesc; previously the pipeline hardcoded
   *  less+write without blending. */
  ensurePipeline(pipelineId: number, wgsl: string, attrs: readonly GpuAttrSlot[], hasTextures: boolean, desc?: GpuPipelineDesc): void
  usePipeline(pipelineId: number): void
  bindUniforms(dynamicOffset: number): void
  /** Task 223 — data widens to the quantized feeds (Int16Array/Int8Array
 *  ride the same keyed cache; the byte length is the array's own). */
  bindVertexBuffer(slot: number, data: Float32Array | Int16Array | Int8Array, size: number): void
  /** M5 (Task 73): the feed's dynamic vertex buffer — writeBuffer in a
   *  single call per frame. The key is the Float32Array itself (stable in
   *  the feed renderer). Binding is done by the executor via
   *  bindVertexBuffer (the same keyed cache). Task 178 — THE UPLOAD WIRE:
   *  byteOffset (default 0) is the dirty window's base — the append-only
   *  feeds upload [byteOffset, byteOffset+byteLength) instead of the full
   *  prefix [0, byteLength) (O(append) per frame, the GL twin's contract). */
  syncVertexBuffer(data: Float32Array, byteLength: number, byteOffset?: number): void
  /** Task 131 (the GPGPU tier) — EXTERNAL BUFFERS: caller-owned GPU
   *  storage (usage flags are the caller's: STORAGE | COPY_DST |
   *  VERTEX | COPY_SRC...; the facade stays usage-agnostic). The ids are
   *  the facade-scoped handles (like textureId). writeExternalBuffer
   *  takes a byte offset into the buffer (the emit-block staging writes
   *  at [slot × stride]); readExternalBuffer maps a copy (the probe
   *  parity gates); bindExternalVertexBuffer binds one as a vertex
   *  source (the PACK output — the instance records the render draws
   *  directly, zero per-frame CPU upload). */
  createExternalBuffer(byteLength: number, usage: number): number
  writeExternalBuffer(bufferId: number, data: Float32Array | Uint32Array, byteOffset?: number, byteLength?: number): void
  readExternalBuffer(bufferId: number, byteLength: number): Promise<Float32Array>
  deleteExternalBuffer(bufferId: number): void
  /** The GPUBuffer of an external id (the orchestrator's diagnostics). */
  externalBufferOf(bufferId: number): unknown
  bindExternalVertexBuffer(slot: number, bufferId: number): void
  /** Task 193 (theory A — the bit-discard experiment): bind ONE read-only
   *  storage buffer at @group(2) @binding(0) for the CURRENT render pass.
   *  The command's shader must declare the slot (`@group(2) @binding(0)
   *  var<storage, read> …` — compileWgslSpec validates it; ensurePipeline
   *  detects the declaration and appends the group-2 layout, with an EMPTY
   *  group 1 when the command has no textures — WebGPU requires every
   *  layout slot bound). The bind group is cached per bufferId; the bind
   *  itself is pass-scoped memoized (the Task-165 discipline — an identical
   *  re-bind within one pass is skipped, a texture flush of group 1 in
   *  between re-arms it). The canonical use: the @rune/scene visibility
   *  bitset — the VERTEX shader filters instances on the GPU (draw n,
   *  collapse the invisible to clip) instead of a CPU collect pass. */
  bindStorageBuffer(bufferId: number): void
  /** Task 131 — COMPUTE: a pipeline FAMILY over one WGSL module with a
   *  FIXED binding layout (0 uniform, 1 rw storage, 2 ro storage, 3 rw
   *  storage, 4 ro storage, 5 rw storage — Task 179: the last slot is the
   *  sort family's NETWORK CLOCK; the layout is sized by the bufferIds
   *  handed over, so the four-buffer families keep their exact pre-179
   *  five-slot layout). createCompute(wgsl, uniformBytes, [stateId,
   *  swapsId, recordsId, rampId]) binds the external buffers ONCE;
   *  runCompute(id, entry, uniformData, workgroups) dispatches one entry.
   *  The dispatch is enqueued on the frame's encoder BEFORE the render
   *  pass opens (the step() → record() tape order); a runCompute inside
   *  an open render pass is a loud onGpuError, never a silent no-op.
   *
   *  Task 196 — TEXTURE SLOTS: the optional fourth argument appends
   *  read-only texture bindings at slots 6..6+N-1 of the SAME group
   *  (GpuComputeTexture — 'sampled' texture_2d<f32> / 'depth'
   *  texture_depth_2d). The pre-196 call shape is untouched (an omitted
   *  argument = the exact old layout). The family UNIFORM is frame-static
   *  (one staging writeBuffer per changed frame block — all dispatches of
   *  a frame read the SAME bytes: the queue orders writeBuffer BEFORE the
   *  submit that carries the dispatches, so a per-dispatch uniform is
   *  impossible by design — per-dispatch state rides the storage buffers,
   *  or becomes an ENTRY POINT with baked constants, the Hi-Z pyramid's
   *  reduceL1..reduceLmax pattern). */
  createCompute(wgsl: string, uniformBytes: number, bufferIds: readonly number[], textures?: readonly GpuComputeTexture[]): number
  runCompute(computeId: number, entry: string, uniformData: Float32Array, workgroups: number): void
  /** Task 133 — deletes a compute family: the staging uniform buffer is
   *  destroyed (the family's only explicitly-destroyable resource — the
   *  module/layout/bind group/pipelines are GC'd with the entry), the
   *  registry entry dropped. Idempotent. The GPGPU tier controller
   *  (@rune/core gpgpu.ts) tracks every kernel and calls this on dispose
   *  — before Task 133 the families (staging buffers included) leaked on
   *  every orchestrator re-attach. */
  deleteCompute(computeId: number): void
  bindTexture(textureId: number): void
  /** Task 228p — the per-command texture bind: the executor passes the
   *  command's OWN static ids array (the compiler's array) — ONE call per
   *  draw; the bind loop lives inside, the flush's ring memo still gates
   *  the driver calls. */
  bindCommandTextures(textureIds: readonly number[]): void
  beginPass(clearIndex: number): void
  draw(count: number, instances: number): void
  /** Task 180 — THE INDEX TIER: binds the index source for the pass's
   *  indexed draws. Data-keyed by the typed array (the same discipline as
   *  bindVertexBuffer): the first bind creates the GPUBuffer (usage INDEX |
   *  COPY_DST) and uploads the array ONCE (the pattern is static); a
   *  pass-scoped memo skips identical re-binds within one pass. Uint16Array
   *  → 'uint16', Uint32Array → 'uint32' (the format is the array's own). */
  bindIndexBuffer(data: Uint16Array | Uint32Array): void
  /** Task 180 — the indexed draw: pass.drawIndexed(indexCount,
   *  instances) over the index buffer bound by bindIndexBuffer. The tape's
   *  Draw op count semantic for an indexed command IS the index count. */
  drawIndexed(indexCount: number, instances: number): void
  /** Task 174 — THE MULTI-DRAW TIER (the WG dialect): PRESENCE ==
   *  CAPABILITY. The facade exposes this method IFF the device's
   *  GPURenderPassEncoder has drawIndirectCount (probed once at device
   *  creation — the method was dropped from the WebGPU spec and shipped
   *  nowhere in Chrome through 151; @webgpu/types does not even declare
   *  it. The runtime probe decides: a browser that keeps the method
   *  arms the tier, everything else rides the fast-path floor).
   *  Emits one batched run: `args` holds drawCount × 4 uints —
   *  [vertexCount, instanceCount, firstVertex, firstInstance] per member
   *  (firstVertex/firstInstance are always 0 here — the tape's draws
   *  carry only count/instances). The facade packs the run into its
   *  persistent INDIRECT ring buffers (disjoint slots per flush —
   *  queue.writeBuffer ops are ordered before the frame's single
   *  submit, so every flush's args land exactly where its own
   *  drawIndirectCount reads them) and issues ONE pass.drawIndirectCount.
   *  Returns false when the ring is exhausted (the 512-draw-per-submit
   *  budget) — the caller replays the classic per-draw path. The
   *  kill-switch lives in the executor (multiDraw: false); a facade
   *  without the method makes the executor ride the fast-path floor
   *  (prologue-once, bare pass.draw per member — byte-identical GPU
   *  call stream to the classic path). */
  multiDraw?(args: Uint32Array, drawCount: number): boolean
  /** Task 187 — THE INDEXED TWIN of multiDraw: PRESENCE == CAPABILITY, probed
   *  on drawIndexedIndirectCount (separately from drawIndirectCount — a build
   *  could ship either). `args` holds drawCount × 5 uints — [indexCount,
   *  instanceCount, firstIndex, baseVertex, firstInstance] per member
   *  (firstIndex/baseVertex/firstInstance are always 0 here — a same-command
   *  run shares ONE index buffer, every member starts at index 0). The facade
   *  packs the run into its persistent INDIRECT rings (the indexed ring is
   *  20 bytes per member; the COUNT ring is SHARED with the arrays tier —
   *  one member cursor allocates disjoint count slots across both kinds) and
   *  issues ONE pass.drawIndexedIndirectCount over the bound index buffer.
   *  Returns false on ring exhaustion — the caller replays the classic
   *  per-draw drawIndexed path (the prologue already ran; each member is a
   *  bare draw — byte-identical GPU call stream). */
  multiDrawIndexed?(args: Uint32Array, drawCount: number): boolean
  /** Task 196 — THE GPU-DRIVEN DRAW (the Hi-Z tier's consumer): ONE
   *  core-WebGPU indirect draw over the bound index buffer. `bufferId` is
   *  an EXTERNAL buffer whose first 5 uints (at byteOffset) are the
   *  GPU-written draw args [indexCount, instanceCount, firstIndex,
   *  baseVertex, firstInstance] — the cull kernel compacts the visible
   *  set and emits the count ON THE GPU, the CPU never reads it back
   *  before the draw. The buffer needs INDIRECT usage (loud validation,
   *  the external-buffer contract is caller-owned flags). The draw
   *  happens in the CURRENT pass (after the classic prologue: pipeline,
   *  uniforms, storage, vertex and index buffers — the executor order).
   *  Core WebGPU: no feature, no probe — unlike the multiDraw tier's
   *  spec-dropped drawIndirectCount. */
  drawIndexedIndirect(bufferId: number, byteOffset?: number): void
  /** Task 196 — the non-indexed twin: [vertexCount, instanceCount,
   *  firstVertex, firstInstance] × 4 uints at byteOffset. Same contract
   *  as drawIndexedIndirect (external buffer, INDIRECT usage, current
   *  pass). */
  drawIndirect(bufferId: number, byteOffset?: number): void
  endPass(): void
  submit(): void
  /** Task 80 (readback): read the pixels of the TARGET (surface) — Promise<Uint8Array>.
   *
   *  Parity contract with the GL facade (readTargetPixels → Uint8Array):
   *   - RGBA8, tight layout (rowBytes = width*4, without WebGPU's 256-byte
   *     alignment — the facade compacts rows);
   *   - rows TOP-DOWN: data[0..3] = top-left pixel (texture
   *     row 0; the GL facade flips readPixels for this same contract);
   *   - RGBA channels: canvas bgra8unorm formats are swizzled (B↔R).
   *
   *  Asynchrony: copyTextureToBuffer → submit → mapAsync (the WebGPU path
   *  reads only via buffer mapping). An open render-pass is closed by the
   *  facade; the copy is appended to the same command buffer (order preserved).
   *  targetId 0 (canvas) is not read — honest reject (a presented texture
   *  lives one frame); read the surface (renderer.surface().read()). */
  readTargetPixels(targetId: number): Promise<Uint8Array>
  /** Render target: the pass writes into a texture (view + optional depth).
   *  Task 215 (A6 — the depth-reuse harvest): `depthTextureId` binds a
   *  CALLER-OWNED samplable depth texture (createTexture(w, h,
   *  'depth32float') — RENDER_ATTACHMENT|TEXTURE_BINDING) as the target's
   *  depth attachment instead of the facade's internal depth24plus. The
   *  color pass then writes its depth into a texture the compute lane can
   *  textureLoad — the "late downsample" source (the canvas attachment is
   *  not samplable portably; a dedicated depth texture is the recipe's own
   *  answer). Refused loudly when the texture is not a depth format. */
  createTarget(
    textureId: number,
    width: number,
    height: number,
    depth: boolean,
    color: readonly [number, number, number, number],
    depthTextureId?: number,
    /** Task 220 — THE MSAA SURFACE: the target's sample count (4 = the
     *  multisampled render target). The pass renders into internal 4x
     *  color+depth twins and RESOLVES into the CALLER's own texture (the
     *  resolveTarget — the one spec shape; the resolve lands when the pass
     *  ends). Refuses depthTextureId together with samples > 1 (the spec
     *  has no depth resolve — the A6 harvest cannot ride a multisampled
     *  target). Default 1. */
    samples?: number,
    /** Task 227 — MRT: the EXTRA color attachments (attachment 1..N-1) —
     *  texture ids created by createTexture, all the same size as the
     *  attachment-0 texture. The pass writes ALL of them; the pipeline's
     *  fragment stage keys on the per-attachment format list. The caller's
     *  attachment-0 texture stays the first argument (the compatibility
     *  path — undefined = the classic single-target). */
    extraColorTextureIds?: readonly number[],
    /** Task 228c — THE LAYER TARGET: attach the color attachment to ONE
     *  layer of an array texture (a per-layer '2d' view). Refused loudly
     *  with MSAA and with MRT extras. */
    layer?: number,
  ): number
  /** Task 227 — the SAMPLE-COUNT HONESTY: the sample counts this backend's
   *  spec vocabulary admits for render targets. WebGPU is a spec law, not
   *  a probe: [1, 4] — createTexture({ sampleCount: 2 }) is a validation
   *  error on EVERY adapter ("The sample count (2) of the texture is not
   *  supported", the forest phone log). Callers clamp through
   *  pickSampleCount(requested, supportedSampleCounts()) before creating
   *  MSAA resources. */
  supportedSampleCounts(): readonly number[]
  /** Sets the CANVAS clear color + depth value (target 0) — what a
   *  bindTarget(0, clear=true) pass writes before drawing. Renderer-level
   *  init state (like configure), not a tape op: the unified renderer calls
   *  it once with the user's `clear` option. Before the first call the
   *  legacy default {0.07, 0.08, 0.11, 1} / depth 1 applies (parity with
   *  the GL facade's DEFAULT_CLEAR — the backends' defaults match).
   *
   *  Why a setter and not a beginPass argument: on WebGPU the clear is baked
   *  into the render-pass descriptor (loadOp:'clear' + clearValue) when the
   *  pass OPENS — there is no separate gl.clear() moment, so the value has
   *  to live as facade state. Surfaces (targetId > 0) carry their own clear
   *  color in createTarget — this method is only for the canvas.
   *
   *  depth: the depthClearValue (default 1). The WebGPU canvas pass always
   *  clears depth (GL distinguishes null = "leave depth"; the GPU backend
   *  has no load-only canvas depth path — documented asymmetry). */
  setCanvasClearColor(color: readonly [number, number, number, number], depth?: number): void
  /** Switch the target: 0 = canvas (closes the current pass, opens a new one). */
  bindTarget(targetId: number, clear: boolean): void

  /** Adapter — for caps probing (probeGPUCaps via exposeGPUCaps).
   *  null if caps probing is not needed (headless/mock). */
  readonly adapter: GPUAdapter | null
  /** Device — for caps probing (device.limits.maxAnisotropy etc.).
   *  null in the recording facade (no device). In some browsers
   *  adapter.limits does NOT contain maxAnisotropy, but device.limits does
   *  (after requestDevice()). Therefore probeGPUCaps uses the device
   *  as a fallback to adapter.limits. */
  readonly device: GPUDevice | null
  /** Preferred canvas format — needed by capsProbe for the bgra8unorm baseline. */
  readonly preferredFormat: GPUTextureFormat

  // ─── Disposal (M1 §9.9 disposal discipline) ───────────────────────────
  // WebGPU resources: texture (GPUTexture) and target (color view + optional
  // depth). Pipelines/bindGroupLayouts/shaderModule/device — NOT freed manually
  // before the full dispose(), because they are created once per spec
  // compilation and live until the end of the renderer session (internal
  // cache).
  // VertexBuffers — a special case: they are keyed by Float32Array and freed
  // automatically via FinalizationRegistry (see realGPU.ts).

  /** Delete a texture: GPUTexture.destroy + removal from the cache.
   *  Its BindGroup is invalidated and will be recreated on the next bindTexture. */
  deleteTexture(textureId: number): void
  /** Delete a target: destroys the target's depth texture (if any). The
   *  color texture is NOT touched (it is a separate resource, see deleteTexture). */
  deleteTarget(targetId: number): void
  /** Create a GPUTextureView with a sub-mip-range. By default createTexture()
   *  creates a default view over the whole mip-chain. This method allows
   *  creating additional views with a limited mip range — for deep-zoom
   *  paging (the sampler samples only a specific mip, no avg between levels).
   *
   *  WebGPU: GPUTextureViewDescriptor with baseMipLevel/mipLevelCount.
   *  WebGL2: emulated via TEXTURE_BASE_LEVEL / TEXTURE_MAX_LEVEL at
   *  bindTexture (per-texture state, rewritten on every bind to prevent
   *  state leaking between views). Implemented in Task 56
   *  (GLFacade.createTextureView + deleteTextureView, disjoint id namespace
   *  with textureId across the 1M boundary). LOD-clamp parity on both
   *  backends.
   *
   *  Contract: createTextureView does not require mipLevels>1 in createTexture.
   *  If textureId points to a texture with mipLevels=1 while options pass
   *  baseMipLevel=2 — WebGPU will throw a validation error (asynchronously
   *  via onGpuError). It is recommended to check texture.mipLevels before
   *  creating a view.
   *
   *  @returns viewId — an integer handle. Used in bindTexture(viewId).
   *  On facade dispose() the view is destroyed automatically (the
   *  GPUTextureView is freed implicitly via device.destroy(), like the
   *  original texture).
   *  For per-item freeing — deleteTextureView(viewId). */
  createTextureView(
    textureId: number,
    options?: { baseMipLevel?: number; mipLevelCount?: number; baseArrayLayer?: number; arrayLayerCount?: number },
  ): number
  /** Delete a GPUTextureView (if created via createTextureView).
   *  A default view (created in createTexture) cannot be deleted by this
   *  method — it is managed together with the texture (deleteTexture).
   *  Idempotent: deleting the same id again — no-op. */
  deleteTextureView(viewId: number): void
  /** Full teardown of the facade: destroys ALL GPUTexture (textures map),
   *  UBO, vertex buffers, the depth texture (canvas attachment), target
   *  depth textures, and finally — device.destroy(). Idempotent:
   *  a repeated dispose — no-op.
   *
   *  WebGPU specifics: device.destroy() deterministically frees all
   *  GPU memory allocated by the device, including all textures/buffers/
   *  pipelines/samplers, even if they were not destroyed explicitly. This
   *  is critical with frequent backend switching (kit-demo): each switch
   *  creates a new device. Without destroy() old devices stay alive until
   *  page unload → GPU memory leak.
   *
   *  After dispose the renderer must recreate the facade via createRealGPU —
   *  the old GPUFacade must not be used (all resources and the device are dead). */
  dispose(): void
  /** Install a GPU-timer handle for writeTimestamp hooks. handle != null
   *  enables begin/endPass + onSubmit hooks for timestamp-query. handle=null
   *  removes the hooks (for dispose or on a timer error).
   *
   *  realGPU calls handle.onBeginPass(pass) right after beginRenderPass,
   *  handle.onEndPass(pass) before pass.end(), handle.onSubmit(encoder)
   *  before encoder.finish() — this closes timestamps in the correct order.
   *
   *  Returns the previous handle (or null) — for chain/uninstall. */
  installTimer(handle: GpuTimerHandle | null): GpuTimerHandle | null
  /** GpuTimer (core) if the device has the 'timestamp-query' feature. null —
   *  if the feature is unavailable or the timer is deactivated (device lost,
   *  mapAsync failed). Wired to StatsCollector.setGpuTimer() in renderer.ts.
   *
   *  Important: the timer is initialized inside realGPU (querySet +
   *  resolveBuffer + readBuffer are created on the device). The handle is
   *  already wired to this timer via installTimer inside createRealGPU —
   *  the GPUFacade user must not call installTimer manually (unless
   *  replacing the timer for tests). */
  readonly timer: GpuTimer | null
}
