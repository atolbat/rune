import {
  createEpoch,
  createLayoutGuard,
  createTapeWriter,
  createTransientPool,
  derive,
  pickSampleCount,
  signal,
  writerView,
  OpCode,
} from '@rune/core'
import type { ReadableSignal, TextureFormat, TransientPool, Journal, TransportClient, TransportFeedView, RendererStats } from '@rune/core'
import { createRealGPU } from '@rune/webgpu'
import { createStatsCollector } from '@rune/core'
import { compileWgslSpec, createGpuExecutor, createSliceArena, createWgpuContext } from '@rune/webgpu'
import { createUploadScheduler } from '@rune/core'
import type { UploadScheduler, UploadSchedulerOptions } from '@rune/core'
import type { GPUFacade, WgpuCommand, WgpuDrawSpec, GpuTapeExecutor, SliceArena, WgpuCompileContext, TextureHandle } from '@rune/webgpu'
import { createRendererFeedGPU } from './rendererFeed.ts'
import type { RendererFeed, RendererFeedOptions } from './rendererFeed.ts'
import {
  FULLSCREEN_QUAD,
  PASS_VERT_WGSL,
  applyBuiltins,
  createPassBuiltins,
  scanBuiltins,
  withTarget,
} from './surface.ts'
import type { PassOptions, Surface, SurfaceOptions } from './surface.ts'
import { canvasDpr, getCanvasCssSize, isOffscreenCanvas, resolveCanvasAny } from './canvasHelpers.ts'
import type { AnyCanvas } from './canvasHelpers.ts'
import { withJournalGpu } from './journalGpu.ts'
import { createResourceSessionGPU } from './resourceSessionGPU.ts'
import type { WebGL2RendererOptions } from './webgl2Renderer.ts'
import type { ResourceJournal, RestoreReport, WorkingSet, EvictionReport, ResidencyStats } from '@rune/core'

/** WebGPU renderer frame context (shape-compatible with the WebGL2 facade). */
export interface GpuFrameContext {
  time: number
  dt: number
  aspect: number
  size: readonly [number, number]
  /** Task 228e — the canvas backing store changed since the last PRESENT
   *  (a resize/DPR re-derive: the composited image does not survive the
   *  buffer re-creation). True on exactly the frame whose callbacks run
   *  after the change; an app that skips idle presents must redraw it. */
  resized: boolean
}

/** Records a WG command of the current frame (into the tape, as in WebGL2). */
export type GpuRecorder = (command: WgpuCommand, props?: unknown) => void

/** Frame callback: context + recording commands into the tape. */
export type GpuFrameCallback = (ctx: GpuFrameContext, record: GpuRecorder) => void
/** WebGPU renderer: device, auto loop, resize/DPR, sim-time. */
export interface WebGpuRenderer {
  readonly gpu: GPUFacade
  /** Task 174 — THE MULTI-DRAW TIER's live verdict on this path: true when
   *  the option is on (default). The tier has two levels: the fast-path
   *  floor (prologue-once for same-command runs — works on every browser)
   *  and the indirect shape (drawIndirectCount — only where the browser's
   *  encoder kept the spec-dropped method; the facade's PRESENCE ==
   *  CAPABILITY probe decides). multiDraw: false restores the classic
   *  per-draw path exactly. */
  readonly multiDraw: boolean
  /** Task 62: replay ResourceJournal v2 on a FRESH facade of this session —
   *  device-loss recovery. Present only with the resources option.
   *  Task 65: options.workingSet — soft reset (restore only the scene;
   *  the rest lazily via ensureResident). */
  restoreResources?(options?: { workingSet?: WorkingSet }): RestoreReport
  /** Task 65: lazily bring back ONE deferred resource after a soft reset
   *  (texture/view/target id). null — already resident / no session. */
  ensureResident?(resourceId: number): RestoreReport | null
  /** Task 66: LRU eviction of resident textures down to a GPU memory budget
   *  (parity with the WebGL2 renderer; memory pressure between losses). */
  evictLRU?(options?: { budgetBytes?: number; pinned?: WorkingSet }): EvictionReport
  /** Task 66: resident GPU memory estimate + LRU order (diagnostics). */
  residencyStats?(): ResidencyStats
  readonly size: ReadableSignal<readonly [number, number]>
  readonly aspect: ReadableSignal<number>
  readonly time: ReadableSignal<number>
  /** Streaming scheduler: tasks in each frame's idle slot. */
  readonly uploads: UploadScheduler
  /** Per-frame scratch array pool (idea #2): parity with the WebGL2 renderer. */
  readonly transients: TransientPool
  /** M5 (Task 73): reader transport client — mode diagnostics
   *  (renderer.transport.mode, dossier §7.2). null — no transport. */
  readonly transport: TransportClient | null
  /** M5 (Task 73): renderer feed (dual-bind: vertex attributes + storage;
   *  sync — one writeBuffer call at the frame boundary). */
  feed(options: RendererFeedOptions | TransportFeedView): RendererFeed
  /** Compiles a WG spec into a command (tapes, slice arena, lazy pipeline). */
  command(spec: WgpuDrawSpec): WgpuCommand
  /** Fullscreen pass to the canvas: inputs → fragment → screen. */
  pass(fragment: string, options?: PassOptions): WgpuCommand
  /** Target surface: texture + fullscreen passes into it. */
  surface(options?: SurfaceOptions): Surface<WgpuCommand>
  /** Task 228c — THE RENDERER.INFO: the live per-frame stats (the GL twin's
   *  contract; drawCalls counts the frame's records). */
  readonly info: RendererStats
  frame(callback: GpuFrameCallback): { cancel(): void }
  resize(cssWidth: number, cssHeight: number): void
  /** Task 216 — THE ADAPTIVE RENDER-SCALE HOOK: rewrite the boot dpr and
   *  re-derive the backing store (the mobile-first ladder's engine side). */
  setDpr(dpr: number): void
  step(nowMs: number): void
  start(): void
  stop(): void
  /** Clears the error-storm pause and resumes the loop. */
  restart(): void
  /** Full teardown: stop rAF + disconnect ResizeObserver + GPUFacade.dispose()
   *  (destroying all textures/buffers/pipelines + device.destroy()).
   *  Unlike WebGL2, a WebGPU device deterministically frees
   *  all GPU memory via device.destroy() — this is critical with frequent
   *  switch backend in kit-demo: without destroy() GPU memory leaks.
   *  For releasing WebGL2 textures one by one use
   *  Texture.dispose() / Surface.dispose() — that is gpu.deleteTexture.
   *  Idempotent: a repeated dispose is a no-op. */
  dispose(): void
}

export interface WebGpuRendererOptions {
  readonly canvas: AnyCanvas | string
  readonly dpr?: number
  /** Task 228m — the slice arena's byte capacity (the WG twin of the GL
   *  leg's arenaFloats): K commands × drawRing × 256-aligned slices must
   *  fit; the default 64KB covers the demo-scale scenes, a load bench
   *  (kit-load-wg-228m) raises it. */
  readonly sliceArenaBytes?: number
  readonly uploads?: UploadSchedulerOptions
  /** Task 116: the CANVAS clear (color + depth) — forwarded to
   *  gpu.setCanvasClearColor and applied by every canvas pass with
   * loadOp:'clear' (the frame's beginPass). Parity with the WebGL2 path:
   *  before this option existed the WebGPU canvas cleared to a hardcoded
   *  {0.07, 0.08, 0.11} — the same demo rendered a noticeably lighter
   *  background on WebGPU than on WebGL2. Default: DEFAULT_CLEAR. */
  readonly clear?: WebGL2RendererOptions['clear']
  /** GPU facade injection for headless tests. The optional fourth argument
   *  (Task 198) carries the renderer's antialias hint — an injected facade
   *  may honor it the same way createRealGPU does. */
  readonly createGPU?: (canvas: AnyCanvas, onError?: (message: string) => void, onDeviceLost?: (reason: string) => void, hints?: { antialias?: boolean }) => Promise<GPUFacade>
  /** Sink for silent WebGPU validation errors (they throw no exceptions). */
  readonly onGpuError?: (message: string) => void
  /** Task 198 — THE CANVAS MSAA: WebGPU has no sampleCount on the canvas
   *  context's configure(); the antialiased shape is a persistent 4x color
   *  texture + 4x depth attachment with a resolveTarget into the canvas
   *  texture (see realGPU's bindTarget). Pipelines gain a sample-count
   *  variant axis. WebGL2's twin is the context's `antialias: true` (the
   *  default cascade rung) — the two backends agree by default, WG needs
   *  the option ON. Default: false (the historical 1x canvas). */
  readonly antialias?: boolean
  readonly requestFrame?: (callback: (timestamp: number) => void) => () => void
  readonly observeResize?: boolean
  readonly now?: () => number
  /** Journal — a registry of long-lived declarations for device-loss recovery
   *  (= switchBackend = worker migration). Task 57: WebGPU parity with WebGL2.
   *  If passed, the GPUFacade is wrapped with the withJournalGpu decorator:
   *  create/destroy ops (createTexture, createTarget, createTextureView,
   *  copyExternalImageToTexture as a full-texture upload) are written automatically.
   *  Replay — via replayJournalOnGpu(journal, newGpu, sourceFor).
   *
   *  Frame ops (usePipeline, bindUniforms, bindTexture, draw, submit etc.)
   *  are NOT journaled — those are per-frame, they go to the Tape, not the Journal.
   *  The WGSL source of pipelines is stored in WgpuCommand (compiled), so for
   *  device-loss recovery it is enough to replay only textures/targets/views —
   *  pipelines are recreated automatically on the first draw on the new device. */
  readonly journal?: Journal
  /** Task 62: ResourceJournal v2 — stable ids + content in the journal.
   *  Parity with the WebGL2 path (webgl2Renderer.ts): the GPUFacade is wrapped
   *  with the resourceSession decorator, restoreResources() restores
   *  textures/targets/views AND THEIR CONTENT on a fresh device.
   *  Takes priority over journal (v1). */
  readonly resources?: ResourceJournal
  /** M5 (Task 73): reader transport client (renderer.transport). */
  readonly transport?: TransportClient
  /** Task 174 — THE MULTI-DRAW TIER's kill-switch (the WG dialect; default
   *  true). false restores the classic per-draw path exactly — the
   *  batched and unbatched tapes are pixel-identical by construction (the
   *  batch semantics are the verbatim expansion of the per-draw calls;
   *  see the executor's run block for the two levels). */
  readonly multiDraw?: boolean
  /** Task 227 — THE ROLLING CURSOR: per-draw uniform slices per command
   *  (1 = the legacy fixed slice, byte-identical frames). ≥ 2 lets one
   *  command record several times per frame (the shadow pass + the main
   *  pass) without the records overwriting each other's uniforms. The
   *  device tier sizes it (desktop 8 / mobile 4 / fallback 2 — the
   *  createDevice default); a direct renderer boot opts in explicitly. */
  readonly drawRing?: number
}

/** Storm threshold: after this many GPU errors the renderer is paused. */
const ERROR_STORM_LIMIT = 3

/** Task 116: the default canvas clear — the SAME values as the GL facade's
 *  DEFAULT_CLEAR (webgl2Renderer.ts), so the two backends agree before the
 *  user's `clear` option is applied. */
const DEFAULT_CLEAR = { color: [0.07, 0.08, 0.11, 1] as const, depth: 1 }

/** Creates a WebGPU renderer: frame = beginPass → callbacks → endPass → submit.
 * Storm protection: after ERROR_STORM_LIMIT GPU errors the loop stops. */
export async function createWebGpuRenderer(options: WebGpuRendererOptions): Promise<WebGpuRenderer> {
  const canvas = resolveCanvasAny(options.canvas)
  const storm = createErrorStorm(options.onGpuError)
  // Task 175 — THE DEVICE-LOSS WIRE: a lost WebGPU device is FATAL, not a
  // three-error flake — the moment device.lost fires (the browser took the
  // device away: GPU process crash, adapter removal, driver reset, or the
  // poisoned external-image copy the task traced on SwiftShader+Vulkan),
  // the storm pauses the loop IMMEDIATELY with one honest report. The
  // message names the recovery path explicitly: re-boot the renderer (auto
  // mode falls back to WebGL2; a strict webgpu renderer stays paused —
  // resuming a dead device would only "render" frozen no-op frames).
  const onDeviceLost = (reason: string): void => {
    storm.fatal(`WebGPU device lost (${reason}) — rendering stopped (device-loss pause); the device is gone and every later submit would silently no-op. Re-boot the renderer (auto mode: a WebGL2 re-boot) to continue.`)
  }
  const rawGpu = options.createGPU !== undefined
    ? await options.createGPU(canvas, storm.handle, onDeviceLost, { antialias: options.antialias === true })
    : await createRealGPU(canvas, storm.handle, onDeviceLost, { antialias: options.antialias === true })
  // Task 62: resourceSession (v2) — priority over journal (v1).
  // Stable ids above the facade + content in the journal + restoreResources().
  const session = options.resources !== undefined ? createResourceSessionGPU(rawGpu, options.resources) : null
  // Task 57 (v1): Journal decorator for WebGPU (parity with WebGL2).
  const gpu: GPUFacade = session !== null
    ? session.facade
    : (options.journal !== undefined ? withJournalGpu(rawGpu, options.journal) : rawGpu)

  const epoch = createEpoch()
  const layoutGuard = createLayoutGuard()
  const uploads = createUploadScheduler(options.uploads ?? {})
  const transients = createTransientPool() // idea #2: scratch without GC
  const feeds = new Set<RendererFeed>() // M5: sync at the frame boundary
  const builtinValues = createPassBuiltins() // u_time/u_resolution/u_texel of passes
  const writer = createTapeWriter(64)
  const arena: SliceArena = createSliceArena(options.sliceArenaBytes ?? (1 << 16))
  const wgslCtx: WgpuCompileContext = createWgpuContext(arena, options.drawRing ?? 1)
  // the executor holds THE SAME reference to the command array: compileWgslSpec appends to it.
  // Task 145: context wiring — the O(dirty) pending-upload queue (the
  // writeUniforms mark bus replaces the per-frame O(ops) tape walk).
  const executor: GpuTapeExecutor = createGpuExecutor({ gpu, arena, commands: wgslCtx.commands, clears: [], context: wgslCtx, multiDraw: options.multiDraw })
  const [initW, initH] = getCanvasCssSize(canvas)
  const size = signal<readonly [number, number]>([initW, initH])
  const aspect = derive(() => size.value[0] / size.value[1])
  const time = signal(0)
  const frameCtx: GpuFrameContext = { time: 0, dt: 0, aspect: 1, size: [1, 1], resized: false }
  // Task 228e — set by resize(), read by the frame callbacks as ctx.resized,
  // cleared after the frame's callbacks ran.
  let pendingPresentRefresh = false
  const callbacks: GpuFrameCallback[] = []
  // Task 145: the version-guarded callbacks snapshot — step() used to
  // allocate a fresh [...callbacks] EVERY frame (the mutation-during-
  // iteration guard); frame()/cancel() bump the version and the snapshot
  // is rebuilt only when the callback SET actually changed (init/teardown —
  // rare). Mid-iteration frame()/cancel() keep the old V0 semantics: the
  // current frame iterates the snapshot it started with, the change lands
  // next frame.
  let callbacksVersion = 0
  let snapshotVersion = -1
  let callbacksSnapshot: GpuFrameCallback[] = []
  const startedAt = (options.now ?? defaultNow)()
  // Task 228c — THE RENDERER.INFO stats (the GL twin collects them already;
  // the WG leg gains the same counters — the skip's visibility on WG too).
  const statsCollector = createStatsCollector(options.now ?? defaultNow)
  let lastNow = startedAt
  let running = false
  let cancelScheduled: (() => void) | null = null
  /** Task 228e — did the frame callbacks record ANY command? A frame that
   *  recorded nothing is presented by NOTHING: the executor does not run,
   *  the canvas keeps its last composited image (the render-on-demand
   *  contract — the skipped present would have been bit-identical). */
  let frameRecorded = false
  let lastCssWidth = -1
  let lastCssHeight = -1
  // Task 129 parity: the live-DPR guard (a browser zoom change moves
  // devicePixelRatio mid-session; the boot snapshot would mis-size buffers).
  // Task 216: dprOpt is the MUTABLE override channel — setDpr() (the
  // adaptive render-scale hook) rewrites it and re-derives the backing
  // store through the same resize path a css change rides.
  let dprOpt = options.dpr
  let lastDpr = canvasDpr(canvas, dprOpt)

  await gpu.configure(canvas.width, canvas.height)
  // Task 116: the canvas clear from the `clear` option — the facade state
  // that bindTarget(0) bakes into every canvas pass descriptor. Applied
  // AFTER configure (init order: context, then the clear policy).
  const clear = options.clear ?? DEFAULT_CLEAR
  gpu.setCanvasClearColor(clear.color, clear.depth ?? 1)
  const [startW, startH] = getCanvasCssSize(canvas)
  resize(startW, startH)
  const resizeObserver = observeSize(canvas, options)
  let disposed = false

  function frame(callback: GpuFrameCallback): { cancel(): void } {
    callbacks.push(callback)
    callbacksVersion++
    return {
      cancel: () => {
        removeItem(callbacks, callback)
        callbacksVersion++
      },
    }
  }

  function command(spec: WgpuDrawSpec): WgpuCommand {
    return compileWgslSpec(spec, wgslCtx)
  }

  function surface(surfaceOptions: SurfaceOptions = {}): Surface<WgpuCommand> {
    const width = surfaceOptions.width ?? 512
    const height = surfaceOptions.height ?? 512
    const depth = surfaceOptions.depth ?? false
    const color = surfaceOptions.color ?? DEFAULT_SURFACE_COLOR
    // Task 227 — THE SURFACE FORMAT: the caller's canonical id (default
    // 'canvas' — the historical shape) rides straight into createTexture;
    // the target follows the texture's record format (Task 196's axis
    // reads it back at every bindTarget).
    const format = surfaceOptions.format ?? 'canvas'
    // Task 228c — THE LAYER SURFACE: layerTexture + layer attach the
    // surface to ONE layer of an EXISTING array texture (createTexture
    // with layers). The surface owns its FBO-equivalent target and depth
    // but NOT the array texture — dispose skips it (the owner deletes it
    // once). The exposed texture handle is the ARRAY texture (the mesh
    // binds it once; the layer is picked in-shader).
    const isLayerSurface = surfaceOptions.layerTexture !== undefined
    if (isLayerSurface) {
      if (surfaceOptions.layer === undefined) {
        throw new Error('rune: surface — layerTexture requires layer (which array layer to attach)')
      }
      if ((surfaceOptions.colors?.length ?? 0) > 0) {
        throw new Error('rune: surface — a layer surface cannot carry MRT extras (the layer axis is attachment-0 only)')
      }
      if (surfaceOptions.samples !== undefined && surfaceOptions.samples > 1) {
        throw new Error('rune: surface — a layer surface cannot be multisampled (the MSAA resolve path is 2D-only)')
      }
      if (format === 'canvas') {
        throw new Error('rune: surface — a layer surface cannot use the canvas format (arrays store explicit formats)')
      }
      const info = gpu.textureInfo(surfaceOptions.layerTexture)
      if (info.layers < 1) {
        throw new Error('rune: surface — layerTexture must be an array texture (created with layers)')
      }
      if (surfaceOptions.layer < 0 || surfaceOptions.layer >= info.layers) {
        throw new Error(`rune: surface — layer ${surfaceOptions.layer} out of bounds for ${info.layers} layers`)
      }
      if (info.format !== format) {
        throw new Error(`rune: surface — the layer surface's format '${format}' must match the array texture's storage ('${info.format}')`)
      }
    }
    // Canvas format: pipelines (targets: [format]) fit both the canvas
    // and the surface — no second pipeline-creation branch
    const textureId = isLayerSurface ? surfaceOptions.layerTexture! : gpu.createTexture(width, height, format)
    // Task 227 — MRT: the extra color attachments (same size, their own
    // formats — typically rgba16float twins of attachment 0).
    const extraColors = surfaceOptions.colors ?? []
    if (extraColors.length > 3) {
      gpu.deleteTexture(textureId)
      throw new Error(`rune: surface — ${extraColors.length} extra color attachments exceeds the 4-target MRT contract (attachment 0 + 3)`)
    }
    const extraTextureIds = extraColors.map(extraFormat => gpu.createTexture(width, height, extraFormat))
    // Task 220 — THE MSAA SURFACE: >1 samples renders into 4x twins and
    // resolves into the texture above (the pass descriptor's
    // resolveTarget — automatic). The spec has no DEPTH resolve: the
    // harvest texture cannot ride a multisampled surface — refused at the
    // door (the honest error beats a silently unresolvable attachment).
    // Task 227 — THE SAMPLE-COUNT HONESTY: the request clamps to the
    // backend's supported ladder (WebGPU's spec vocabulary is exactly
    // {1, 4} — a `samples: 2` surface used to create an invalid texture
    // and storm-pause the frame: the forest phone log).
    const requestedSamples = surfaceOptions.samples !== undefined && surfaceOptions.samples > 1 ? surfaceOptions.samples : 1
    const samples = pickSampleCount(requestedSamples, gpu.supportedSampleCounts())
    if (samples > 1 && surfaceOptions.depthTexture === true) {
      gpu.deleteTexture(textureId)
      for (const extraTextureId of extraTextureIds) gpu.deleteTexture(extraTextureId)
      throw new Error(
        'rune: surface — samples > 1 cannot carry depthTexture on WebGPU (the spec has no depth resolve; ' +
        'depth24plus is not a valid resolveTarget). The still-camera A6 harvest needs samples: 1 — ' +
        'or drop depthTexture and let the reuse decline to the feedback fill.',
      )
    }
    // Task 215 (A6 — the depth-reuse harvest): the surface's depth as a
    // SAMPLEABLE depth32float texture — the color pass's depth survives
    // the pass for the late downsample (needs depth: true; the internal
    // depth24plus stays the default otherwise)
    const depthTextureId = surfaceOptions.depthTexture === true && depth
      ? gpu.createTexture(width, height, 'depth32float')
      : undefined
    const targetId = gpu.createTarget(textureId, width, height, depth, color, depthTextureId, samples, extraTextureIds, surfaceOptions.layer)
    let surfaceDisposed = false
    const textures = [
      { textureId, width, height },
      ...extraTextureIds.map(extraTextureId => ({ textureId: extraTextureId, width, height })),
    ]
    const formats: readonly TextureFormat[] = [format === 'canvas' ? 'canvas' : format, ...extraColors]
    return {
      targetId,
      texture: { textureId, width, height },
      ...(textures.length > 1 ? { textures } : {}),
      ...(surfaceOptions.format !== undefined || extraColors.length > 0 ? { formats } : {}),
      ...(depthTextureId !== undefined ? { depthTextureId } : {}),
      ...(samples !== requestedSamples || samples > 1 ? { samples } : {}),
      width,
      height,
      pass: (fragment: string, passOptions: PassOptions = {}) =>
        createPassCommand(fragment, passOptions, targetId, () => [width, height]),
      capture: (command: WgpuCommand, captureOptions: { clear?: boolean } = {}) =>
        withTarget(command, targetId, captureOptions.clear !== false),
      // Task 80: readback — asynchronous (copyTextureToBuffer → submit →
      // mapAsync); the facade returns already tight RGBA top-down — like GL.
      // Task 227: a float target converts to the same RGBA8 shape.
      read: () => {
        if (surfaceDisposed) {
          return Promise.reject(new Error('rune: surface.read() after dispose — surface already released'))
        }
        return gpu.readTargetPixels(targetId).then(data => ({ width, height, data }))
      },
      dispose: () => {
        if (surfaceDisposed) return
        surfaceDisposed = true
        gpu.deleteTarget(targetId)
        // Task 228c — a layer surface does NOT own the array texture (the
        // owner deletes it once — a double delete kills the other layers).
        if (!isLayerSurface) gpu.deleteTexture(textureId)
        for (const extraTextureId of extraTextureIds) gpu.deleteTexture(extraTextureId)
        if (depthTextureId !== undefined) gpu.deleteTexture(depthTextureId)
      },
    }
  }

  function pass(fragment: string, passOptions: PassOptions = {}): WgpuCommand {
    return createPassCommand(fragment, passOptions, 0, () => {
      const [w, h] = size.peek()
      // Task 129 parity: the live DPR read (see the GL twin).
      const dprNow = canvasDpr(canvas, dprOpt)
      return [Math.max(1, Math.round(w * dprNow)), Math.max(1, Math.round(h * dprNow))]
    })
  }

  function createPassCommand(
    fragment: string,
    passOptions: PassOptions,
    targetId: number,
    resolutionSource: () => readonly [number, number],
  ): WgpuCommand {
    const inputs = Object.entries(passOptions.inputs ?? {})
    // Task 227 — MULTIPLE PASS INPUTS: the v1 one-input restriction is
    // lifted — the facade's group-1 bind group carries sampler@0 +
    // tex@1..N (the executor accumulates bindTexture calls in DECLARATION
    // order), so a pass may read as many textures as its WGSL declares at
    // distinct @binding numbers (the compose pass of an MRT chain reads
    // every attachment in ONE pass — sequential single-input passes would
    // add a full pass boundary per tap). The honest check: every
    // texture_2d the fragment declares must be fed — a missing input
    // silently shifts the id→binding alignment (the bind group would
    // attach the wrong texture, the loud compile error beats it).
    const declaredNames = new Set<string>()
    for (const m of fragment.matchAll(/var\s+(\w+)\s*:\s*texture_2d(?:_array)?<f32>/g)) declaredNames.add(m[1]!)
    const fedNames = new Set(inputs.map(([name]) => name))
    const missing: string[] = []
    for (const name of declaredNames) {
      if (!fedNames.has(name)) missing.push(name)
    }
    if (missing.length > 0) {
      throw new Error(`rune: pass — the WGSL declares texture inputs (${[...declaredNames].join(', ')}) but these were not fed: ${missing.join(', ')}; the bind group's id→binding alignment would silently shift`)
    }
    const builtins = scanBuiltins(fragment)
    const uniforms: Record<string, unknown> = { ...passOptions.uniforms }
    applyBuiltins(uniforms, builtins, builtinValues, resolutionSource)
    const textures: Record<string, TextureHandle> = {}
    for (const [name, ref] of inputs) {
      textures[name] = { textureId: ref.textureId }
    }
    const compiled = compileWgslSpec({
      shader: { wgsl: PASS_VERT_WGSL + fragment },
      uniforms,
      attributes: {
        position: { data: FULLSCREEN_QUAD.positions, size: 2 },
        uv: { data: FULLSCREEN_QUAD.uvs, size: 2 },
      },
      textures,
      count: FULLSCREEN_QUAD.vertexCount,
    }, wgslCtx)
    return withTarget(compiled, targetId, passOptions.clear === true)
  }

  /** Records a WG command into the frame tape (called from frame callbacks). */
  function recordIntoWriter(command: WgpuCommand, props: unknown = {}): void {
    command.record(props, frameCtx, writer)
    statsCollector.addDrawCall()
    frameRecorded = true // Task 228e: the frame has work — the present is due
  }

  /** Task 216 — THE ADAPTIVE RENDER-SCALE HOOK: overrides the boot dpr
   *  (the canvas's backing store shrinks/grows under the same css size;
   *  the browser upscales — mobile-first adaptive resolution) and
   *  re-derives the backing store through resize()'s own path. Clamped
   *  to (0, 8] — an honest refusal of junk. */
  function setDpr(dpr: number): void {
    if (!(dpr > 0) || !Number.isFinite(dpr)) return
    const next = Math.min(8, dpr)
    if (next === dprOpt) return
    dprOpt = next
    resize(lastCssWidth, lastCssHeight)
  }

  function resize(cssWidth: number, cssHeight: number): void {
    // Task 129 parity: the DPR is RE-READ live (see the GL twin) — a mid-session
    // zoom change must re-derive the backing store with the new DPR.
    const dprNow = canvasDpr(canvas, dprOpt)
    if (cssWidth === lastCssWidth && cssHeight === lastCssHeight && dprNow === lastDpr) return
    lastCssWidth = cssWidth
    lastCssHeight = cssHeight
    lastDpr = dprNow
    const bufferWidth = Math.max(1, Math.round(cssWidth * dprNow))
    const bufferHeight = Math.max(1, Math.round(cssHeight * dprNow))
    if (canvas.width !== bufferWidth) canvas.width = bufferWidth
    if (canvas.height !== bufferHeight) canvas.height = bufferHeight
    size.value = [cssWidth, cssHeight]
    pendingPresentRefresh = true // Task 228e: the buffer was reset — the app must redraw
    gpu.resize(bufferWidth, bufferHeight)
  }

  function step(nowMs: number): void {
    if (storm.paused) return // error storm: rendering paused
    updateFrameContext(nowMs)
    transients.beginFrame() // last frame's scratch starts aging
    statsCollector.beginFrame()
    try {
      epoch.frame(() => {
        // M5 (Task 73): transport — snapshot of slots at the frame boundary (epoch),
        // then feeds — one writeBuffer call for the dirty range.
        options.transport?.sampleAll()
        for (const feed of feeds) feed.sync()
        time.value = frameCtx.time
        writer.reset()
        writer.emit(OpCode.BeginPass, 0, 0, 0, 0)
        if (snapshotVersion !== callbacksVersion) {
          callbacksSnapshot = [...callbacks]
          snapshotVersion = callbacksVersion
        }
        for (const callback of callbacksSnapshot) callback(frameCtx, recordIntoWriter)
        if (frameRecorded) {
          writer.emit(OpCode.EndPass, 0, 0, 0, 0)
          executor.run(writerView(writer)) // tapes: the same path as WebGL2
        } else {
          // Task 228e — the idle total skip: the tape stays empty, no clear,
          // no present — the compositor persists the last presented frame.
          writer.reset()
        }
        pendingPresentRefresh = false // ctx.resized was visible to this frame's callbacks
        frameRecorded = false
        uploads.drain() // idle slot: streaming after the frame
        statsCollector.endFrame()
      })
    } catch (error) {
      // ONE bad frame must not kill the rAF loop forever (scheduleNext is
      // outside this try): the exception is reported through the storm —
      // three consecutive failures pause the loop with an honest reason
      // instead of a silently frozen canvas.
      storm.handle(`frame error: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  function updateFrameContext(nowMs: number): void {
    frameCtx.time = (nowMs - startedAt) / 1000
    frameCtx.dt = (nowMs - lastNow) / 1000
    frameCtx.aspect = aspect.peek()
    frameCtx.size = size.peek()
    frameCtx.resized = pendingPresentRefresh // Task 228e: cleared after the callbacks ran
    lastNow = nowMs
  }

  function start(): void {
    if (running) return
    if (storm.paused) return // after a storm, start manually via restart()
    running = true
    scheduleNext()
  }

  function scheduleNext(): void {
    const request = options.requestFrame ?? defaultRequestFrame
    cancelScheduled = request(timestamp => {
      if (!running) return
      step(timestamp)
      scheduleNext()
    })
  }

  function stop(): void {
    running = false
    cancelScheduled?.()
    cancelScheduled = null
  }

  function restart(): void {
    storm.resume()
    start()
  }

  function observeSize(canvas: AnyCanvas, options: WebGpuRendererOptions): ResizeObserver | null {
    if (options.observeResize === false) return null
    if (isOffscreenCanvas(canvas)) return null
    if (typeof ResizeObserver === 'undefined') return null
    const observer = new ResizeObserver(() => {
      // Task 129 parity: skip hidden-canvas firings (clientWidth 0 — the
      // buffer-size fallback must not be read as CSS).
      if (canvas.clientWidth <= 0 || canvas.clientHeight <= 0) return
      const [cssW, cssH] = getCanvasCssSize(canvas)
      const verdict = layoutGuard.classify(cssW, cssH)
      if (verdict.verdict !== 'apply') return
      resize(verdict.cssWidth, verdict.cssHeight)
    })
    observer.observe(canvas)
    return observer
  }

  /** M5 (Task 73): renderer feed — keyed buffer by stable view,
   *  one writeBuffer call at the frame boundary. */
  function feed(feedOptions: RendererFeedOptions | TransportFeedView): RendererFeed {
    const rendererFeed = createRendererFeedGPU(gpu, feedOptions)
    feeds.add(rendererFeed)
    return rendererFeed
  }

  function dispose(): void {
    if (disposed) return
    disposed = true
    stop()
    resizeObserver?.disconnect()
    // M5: feeds (facade keyed buffers — device.destroy() in gpu.dispose()
    // frees them deterministically).
    for (const rendererFeed of feeds) rendererFeed.dispose()
    feeds.clear()
    // Full GPU facade teardown: device.destroy() deterministically frees all
    // of the device's GPU memory (textures/buffers/
    // pipelines/samplers, including ones not explicitly destroyed). This is
    // critical with frequent switch backend in kit-demo: without destroy()
    // each switch would create a new GPUDevice while the old ones
    // stayed alive until page unload → GPU memory leak.
    gpu.dispose()
  }

  return { gpu, multiDraw: options.multiDraw ?? true, size, aspect, time, uploads, transients, transport: options.transport ?? null, feed, get info() { return statsCollector.snapshot() }, restoreResources: session !== null ? (options?: { workingSet?: WorkingSet }) => session.restore(options?.workingSet) : undefined, ensureResident: session !== null ? (resourceId: number) => session.ensureResident(resourceId) : undefined, evictLRU: session !== null ? (options?: { budgetBytes?: number; pinned?: WorkingSet }) => session.evictLRU(options) : undefined, residencyStats: session !== null ? () => session.residencyStats() : undefined, command, pass, surface, frame, resize, setDpr, step, start, stop, restart, dispose }
}

/** Default surface clear color — the renderer background. */
const DEFAULT_SURFACE_COLOR: readonly [number, number, number, number] = [0.07, 0.08, 0.11, 1]

/** Storm guard: counts GPU errors; past the limit it stops the loop.
 * Task 175: fatal() — a device loss pauses IMMEDIATELY (one report, no
 * counting): a lost device is a fact, not a flake, and every submit after
 * it is a silent no-op (the frozen-canvas failure mode the task opened
 * with). */
interface ErrorStorm {
  readonly paused: boolean
  readonly handle: (message: string) => void
  readonly fatal: (message: string) => void
  resume(): void
}

function createErrorStorm(report?: (message: string) => void): ErrorStorm {
  let count = 0
  let paused = false
  return {
    get paused() { return paused },
    handle: (message: string): void => {
      if (paused) return // silence after the pause: no spam
      count++
      report?.(message)
      if (count >= ERROR_STORM_LIMIT) {
        paused = true
        report?.(`detected ${count} GPU errors — rendering stopped (storm pause)`)
      }
    },
    fatal: (message: string): void => {
      if (paused) return // already paused — the first report stands
      count = ERROR_STORM_LIMIT
      paused = true
      report?.(message)
    },
    resume(): void {
      count = 0
      paused = false
    },
  }
}

function defaultRequestFrame(callback: (timestamp: number) => void): () => void {
  // requestAnimationFrame is a property of window, not of the prototype: a bare call is legal
  const id = requestAnimationFrame(callback)
  return () => cancelAnimationFrame(id)
}

function defaultNow(): number {
  return performance.now() // called from its owner: a native method torn
  // out of its object throws "Illegal invocation" in Chrome
}

function removeItem<T>(list: T[], item: T): void {
  const at = list.indexOf(item)
  if (at >= 0) list.splice(at, 1)
}
