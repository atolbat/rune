/**
 * DrawSpec → CompiledCommand compiler. Uniforms are spread across arena
 * slots (value-compare happens there); attributes and the program are lazy in the executor.
 * The specification is declarative: shader, pipeline, attributes, uniforms, textures.
 */

import type { UniformArena, UniformSlot } from '@rune/core'
import type { TapeWriter, ReadableSignal } from '@rune/core'
import { OpCode } from '@rune/core'
import { reflectGlsl } from './glslReflect.ts'
import type { GlslReflection, UniformInfo } from './glslReflect.ts'

/** Uniform upload strategy (restored version: per-call by name). */
export type UniformStrategy = 'auto' | 'per-call' | 'coalesced'

/** Uniform value: a scalar, an array of numbers, or a typed array. */
export type UniformValue = number | readonly number[] | Float32Array

/** Dynamic value: number | (props, ctx) => number | signal. */
export type Dynamic<T> = T | ((props: unknown, frameCtx: unknown) => T) | ReadableSignal<T>

/** Command binding: uniform name + arena slot (diagnostics/portability). */
export interface CommandBinding {
  readonly name: string
  readonly type: string
  /** Slot in the arena buffer (byte offsets). */
  readonly slot: { readonly offset: number; readonly size: number }
}

export interface TextureHandle {
  readonly textureId: number
}

/** Command attribute: data + size + optional feed interleaving (M5).
 *  stride/offset — record/field bytes for feed dual-bind (the vertex path);
 *  bufferId — the feed renderer's external GPU buffer (the executor does not create its own);
 *  instance (Task 75) — the attribute is read once per INSTANCE
 *  (star quads: one feed record = one instance, the quad corners come from
 *  gl_VertexID in the shader). */
export interface DrawAttribute {
  readonly data: Float32Array
  readonly size: number
  readonly stride?: number
  readonly offset?: number
  readonly bufferId?: number
  /** Instance step (Task 75): true — the record is read once per instance
   *  (star quads from the feed). Synonym: step='instance' (the binding format
   *  RendererFeed.attribute(field, step) — a single vocabulary shared with WebGPU). */
  readonly instance?: boolean
  readonly step?: 'vertex' | 'instance'
}

export interface DrawSpec {
  readonly shader: { readonly glsl: { readonly vertex: string; readonly fragment: string } }
  readonly pipeline?: {
    /** Task 75: false — depth is disabled entirely (blended sprites).
     *  Parity with GpuPipelineDesc/PipelineDesc (stateProgram). */
    readonly depth?: { readonly test?: 'less' | 'lequal' | 'always'; readonly write?: boolean } | false
    /** Task 75: blending (facade BlendFactor strings). Premultiplied
     *  shader output: additive = {src:'one', dst:'one'}, transparency =
     *  {src:'one', dst:'one-minus-src-alpha'}. */
    readonly blend?: { readonly src: string; readonly dst: string; readonly equation?: string } | false
    /** Task 195 — THE RASTERIZATION-PARITY CONTRACT: an absent cull means
     *  'none' — IDENTICAL to WebGPU (realGPU maps an absent raster.cull to
     *  cullMode 'none', the spec default). The pre-195 GL side compiled
     *  `?? 'back'`: a spec without a pipeline silently back-culled on GL
     *  while rendering fine on WG — a CW-wound scene blanked on one backend
     *  and painted on the other (pinned by scripts/task195-parity.mjs leg A).
     *  frontFace ('ccw' default, the WG twin): the winding order — GL drops
     *  the field NO MORE, it rides the executor's state assertions. */
    readonly raster?: { readonly cull?: 'none' | 'back' | 'front'; readonly frontFace?: 'cw' | 'ccw' }
  }
  readonly attributes?: Record<string, DrawAttribute>
  /** Task 180 — THE INDEX TIER: the static index pattern (Uint16Array |
   *  Uint32Array — the constructor picks the element type). When present,
   *  the command draws INDEXED (drawElements / drawElementsInstanced over
   *  a lazily created element buffer) and `count` in the Draw op IS THE
   *  INDEX COUNT. Absent — the classic drawArrays stream, byte-identical
   *  to the pre-180 behavior (every existing command unchanged). */
  readonly indices?: { readonly data: Uint16Array | Uint32Array }
  readonly uniforms?: Record<string, unknown>
  /** Task 228l — THE STABLE-REF CONTRACT: the named uniform fields promise
   *  "the value's content does not change while the returned reference
   *  repeats" (numbers compare by value — immutable ✓). On a repeated
   *  reference the record loop skips the arena's lane walk, the write and
   *  the dirty mark — the executor sees a clean slot and skips the upload.
   *  A reference change re-scans and re-uploads (the compare is against
   *  the PREVIOUS reference of THIS slot, so A/B reference flips always
   *  differ and re-write). Violating the contract (mutating a declared
   *  static array in place, or mutating the content behind a repeated
   *  reference) leaves the old content live — the opt-in trades the
   *  per-frame scan for the promise. The WG leg keeps its Task-145 slice
   *  compare (the contract is a GL-leg knob for now). */
  readonly stableUniforms?: readonly string[]
  /** Task 228l — THE FROZEN CONTRACT (the stronger settle-once promise):
   *  the named fields' values NEVER change after a ring slot's first
   *  record — after that slot settles, the record loop skips the resolver
   *  call, the lane walk, the write and the dirty mark entirely (the
   *  uniform uploads exactly once per slot). The per-slot oracle is the
   *  same lastRefs array the stable contract uses — a ring slot settles
   *  independently (the Task-227 shape). A field listed in BOTH contracts
   *  follows the frozen one (frozen implies stable). Violating the
   *  contract (changing a frozen value after its first record) leaves the
   *  first value live forever — documented, tested, the app's promise. */
  readonly frozenUniforms?: readonly string[]
  readonly textures?: Record<string, TextureHandle>
  readonly count: Dynamic<number>
  readonly instances?: Dynamic<number>
}

export interface CompiledCommand {
  readonly id: number
  record(props: unknown, frameCtx: { time: number; dt: number; aspect: number }, writer: TapeWriter): void
  /** Uniform binding names + slots (portability: the layout is identical across worlds). */
  readonly bindings: readonly CommandBinding[]
  /** Lazy GL program: the id is assigned by the executor on the first draw. */
  programId?: number
  /** Lazy vertex buffers of attributes (per location). */
  bufferIds?: number[]
}

export interface GLCompileContext {
  readonly arena: UniformArena
  readonly commands: CompiledCommand[]
  readonly mode: 'interpret' | 'codegen'
  /** Reflection cache keyed by source (theory F: hundreds of commands sharing a shader — one parse). */
  readonly programs: Map<string, GlslReflection>
  /** Task 227 — THE ROLLING CURSOR (per-draw uniform slots): how many
   *  arena slots every uniform field rotates across. 1 = the legacy fixed
   *  slot (byte-identical frames). ≥ 2: a command recorded MORE THAN ONCE
   *  per frame (the shadow pass + the main pass, two captures) writes each
   *  record into its OWN slot — the second record no longer overwrites the
   *  first before the executor consumed it. The Draw op's spare payload
   *  word carries the ring index; the executor uploads/binds the slot it
   *  names. Ring depth must cover the maximum number of records of ONE
   *  command inside a frame (the device tier sizes it: desktop 8, mobile
   *  4 — the shadow pass + the main pass + the present compose need ≥ 3). */
  readonly drawRing: number
}

export function createCompileContext(arena: UniformArena, mode: 'interpret' | 'codegen' = 'codegen', drawRing = 1): GLCompileContext {
  return { arena, commands: [], mode, programs: new Map(), drawRing: Math.max(1, Math.floor(drawRing)) }
}

interface UniformField {
  readonly name: string
  readonly type: UniformInfo['type']
  /** Task 227 — the ROLLING CURSOR: one slot per ring position (length =
   *  ctx.drawRing; position 0 is the legacy slot — a drawRing of 1 keeps
   *  every shape byte-identical to the pre-227 frames). */
  readonly slots: UniformSlot[]
  /** Task 228k — the ring-0 slot, resolved at compile: the single-ring twin
   *  reads one property instead of an indexed access + non-null assert. */
  readonly slot0: UniformSlot
  /** Task 228j — the RESOLVER KIND, decided at compile (resolve()'s branch
   *  chain ran per field per record: K commands × F fields × 60fps of
   *  typeof tests + a spec.uniforms[name] hash lookup). The declared value
   *  is captured at compile — the spec is a declaration consumed by
   *  compileDrawSpec, not a mutable runtime surface. 'none' = no declared
   *  uniform (resolve() returned undefined → the write was skipped). */
  readonly declared: unknown
  readonly kind: 'fn' | 'signal' | 'static' | 'none'
  /** Task 228l — the kind as a small int (0=fn 1=signal 2=static 3=none):
   *  the twins' switch becomes a V8 jump table — a 4-case string switch is
   *  sequential/hash compare, never a jump table. The string kind stays
   *  for diagnostics and the tests. */
  readonly kindCode: 0 | 1 | 2 | 3
  /** Task 228l — the stable-ref contract (see DrawSpec.stableUniforms). */
  readonly stable: boolean
  /** Task 228l — the frozen contract (see DrawSpec.frozenUniforms). */
  readonly frozen: boolean
  /** The previous reference per ring slot — the skip's oracle. */
  readonly lastRefs: (unknown | undefined)[]
}

interface SamplerField {
  readonly name: string
  readonly unit: number
  readonly textureId: number
}

interface CompiledState {
  readonly depthTest: 'less' | 'lequal' | 'always'
  readonly depthWrite: boolean
  /** Task 195: 'none' default (the WG-parity contract — see DrawSpec.raster). */
  readonly cull: 'none' | 'back' | 'front'
  /** Task 195: the winding order ('ccw' default, the WG twin) — the
   *  executor asserts it with its own per-pass cache. */
  readonly frontFace: 'cw' | 'ccw'
  /** Task 75: pipeline blending (null — off). Task 122: the equation
   *  (absent = 'add' — the classic behavior). */
  readonly blend: { readonly src: string; readonly dst: string; readonly equation: string } | null
  /** Task 143: the state keys PRECOMPILED (the executor previously built
   *  TWO template-literal strings per DRAW CALL — 1000 commands = 2000
   *  string allocations per frame, pure cache-compare garbage). Immutable
   *  after compile — same keys, same compares, zero per-frame allocs. */
  readonly depthKey: string
  readonly blendKey: string
}

export function compileDrawSpec(spec: DrawSpec, ctx: GLCompileContext): CompiledCommand {
  const reflection = reflectCached(spec, ctx)
  // Task 228f — the sampler2DArray twin rides the exclusion: 228c taught the
  // reflector (and bindSamplers) the array sampler, but THIS filter still
  // excluded only 'sampler2D' — an array sampler stayed in `fields` with
  // size 1, the executor's setByType fell into the float branch, and every
  // array-sampling program's first upload fired glUniform1f on a sampler
  // (GL_INVALID_OPERATION ×2 at boot on every tech — the uniforms that
  // never upload correctly again, plus the drained-error noise). Samplers
  // ride the samplers list + setUniform1i — both kinds excluded here.
  const fields = reflection.uniforms.filter(u => u.type !== 'sampler2D' && u.type !== 'sampler2DArray').map(toField)
  const samplers = bindSamplers(reflection, spec)
  const state = readState(spec)
  const attributes = reflection.attributes.map(attr => ({
    location: attr.location,
    size: spec.attributes?.[attr.name]?.size ?? attr.size,
    data: spec.attributes?.[attr.name]?.data ?? empty(attr.size),
    // M5 (Task 73): feed dual-bind — interleaving + the feed renderer's external buffer.
    stride: spec.attributes?.[attr.name]?.stride,
    offset: spec.attributes?.[attr.name]?.offset,
    bufferId: spec.attributes?.[attr.name]?.bufferId,
    // Task 75: the attribute's instance step (star quads from the feed) — both vocabularies:
    // instance:boolean (GL style) and step:'instance' (the feed/WebGPU vocabulary).
    instance: (spec.attributes?.[attr.name] as { instance?: boolean; step?: string } | undefined)?.instance
      ?? (spec.attributes?.[attr.name] as { step?: string } | undefined)?.step === 'instance',
  }))
  const id = ctx.commands.length
  const bindings = fields.map(field => ({
    name: field.name,
    type: field.type,
    // diagnostics expose ring position 0 (the legacy slot)
    slot: { offset: field.slots[0]!.base * 4, size: field.slots[0]!.size * 4 },
  }))

  function toField(info: UniformInfo): UniformField {
    // Task 227 — the ring: drawRing slots per field (1 = the legacy shape)
    const slots: UniformSlot[] = []
    for (let i = 0; i < ctx.drawRing; i++) slots.push(ctx.arena.alloc(info.size))
    // Task 228j — the resolver kind at compile (the exact resolve() shape)
    const declared = spec.uniforms?.[info.name]
    const kind: UniformField['kind'] = declared === undefined
      ? 'none'
      : typeof declared === 'function'
        ? 'fn'
        : typeof declared === 'object' && declared !== null && 'peek' in declared
          ? 'signal'
          : 'static'
    // Task 228l — the numeric kind code (see UniformField.kindCode) and the
    // stable-ref contract flag (compile-time only — includes() over the
    // spec's name list happens once per field per compile).
    const kindCode = kind === 'fn' ? 0 : kind === 'signal' ? 1 : kind === 'static' ? 2 : 3
    const stableNames = spec.stableUniforms
    const frozenNames = spec.frozenUniforms
    const stable = stableNames?.includes(info.name) === true
    const frozen = frozenNames?.includes(info.name) === true
    return { name: info.name, type: info.type, slots, slot0: slots[0]!, declared, kind, kindCode, stable, frozen, lastRefs: new Array(ctx.drawRing) }
  }

  // Task 227 — the command's own cursor: a monotonic count mod the ring
  // depth. Consecutive records rotate through the slots; the executor
  // reads the index back from the Draw op (the tape's spare payload word),
  // so every in-flight draw consumes the slot ITS record wrote. The last
  // drawRing records are simultaneously live — a frame that records a
  // command more often than the ring depth wraps onto its own values
  // (size the ring to the frame's worst case; the device tier default
  // covers the shadow+main+compose shape).
  let recordCursor = 0

  // Task 228k — the static-count hoist: resolveNumber ran resolve()'s branch
  // chain per record; a static number (every demo, every test but the
  // dynamic-count suite) folds to the compile-time constant. The fold fires
  // ONLY for typeof number — non-number dynamics keep the exact
  // resolveNumber semantics (a static non-number resolves to 0, never
  // reaching this fold).
  const countStatic = typeof spec.count === 'number' ? spec.count : null
  const instancesStatic = typeof spec.instances === 'number' ? spec.instances : null

  // Task 228k — the RING TWINS: drawRing is a compile-time constant of the
  // command. The default 1-ring shape (every demo, every test but the
  // Task-227 ring suite) has exactly ONE live slot per field — the
  // specialized twin drops the per-record cursor, the modulo and the
  // per-field indexed slot access; the generic twin keeps the Task-227
  // rolling-cursor semantics verbatim. The Draw op's payload word carries
  // ring 0 in both shapes — the executor reads the same value.
  function recordSingleRing(props: unknown, frameCtx: { time: number; dt: number; aspect: number }, writer: TapeWriter): void {
    const arena = ctx.arena
    for (let fi = 0; fi < fields.length; fi++) {
      const field = fields[fi]
      let value: unknown
      // Task 228l — the switch is on the small int (the jump table); the
      // string kind remains the diagnostics surface.
      switch (field.kindCode) {
        case 0: value = (field.declared as (p: unknown, c: unknown) => unknown)(props, frameCtx); break
        case 1: value = (field.declared as { peek(): unknown }).peek(); break
        case 2: value = field.declared; break
        default: continue
      }
      if (value !== undefined) {
        // Task 228l — the settle-oracle: stable compares the PREVIOUS
        // reference of THIS slot (a repeat → skip); frozen only needs the
        // slot to have settled once (the contract promises the value never
        // changes) — the resolver call's RESULT is ignored after that, so
        // the call itself drops out of the steady state.
        if (field.stable || field.frozen) {
          const last = field.lastRefs[0]
          if (field.frozen ? last !== undefined : last === value) continue
          // Task 228k — the fork at the field, the monomorphic write: one
          // instanceof per field, then the inlined f32 path — write()'s own
          // typeof + instanceof dispatch ran per call per field per record.
          if (value instanceof Float32Array) arena.writeF32(field.slot0, value)
          else arena.write(field.slot0, value as ArrayLike<number>)
          field.lastRefs[0] = value
        } else if (value instanceof Float32Array) arena.writeF32(field.slot0, value)
        else arena.write(field.slot0, value as ArrayLike<number>)
      }
    }
    const count = countStatic !== null ? countStatic : resolveNumber(spec.count, props, frameCtx)
    const instances = instancesStatic !== null ? instancesStatic : (spec.instances === undefined ? 1 : resolveNumber(spec.instances, props, frameCtx))
    writer.emit(OpCode.Draw, id, 0, count, instances)
  }

  function recordRing(props: unknown, frameCtx: { time: number; dt: number; aspect: number }, writer: TapeWriter): void {
    const arena = ctx.arena
    const ringIndex = recordCursor % ctx.drawRing
    recordCursor = recordCursor + 1 // a plain double — % stays exact past 2^31, no wrap hazards on the ring
    for (let fi = 0; fi < fields.length; fi++) {
      const field = fields[fi]
      let value: unknown
      switch (field.kindCode) {
        case 0: value = (field.declared as (p: unknown, c: unknown) => unknown)(props, frameCtx); break
        case 1: value = (field.declared as { peek(): unknown }).peek(); break
        case 2: value = field.declared; break
        default: continue
      }
      if (value !== undefined) {
        // Task 228l — the settle-oracle, per ring slot (see the twin)
        if (field.stable || field.frozen) {
          const last = field.lastRefs[ringIndex]
          if (field.frozen ? last !== undefined : last === value) continue
          if (value instanceof Float32Array) arena.writeF32(field.slots[ringIndex]!, value)
          else arena.write(field.slots[ringIndex]!, value as ArrayLike<number>)
          field.lastRefs[ringIndex] = value
        } else if (value instanceof Float32Array) arena.writeF32(field.slots[ringIndex]!, value)
        else arena.write(field.slots[ringIndex]!, value as ArrayLike<number>)
      }
    }
    const count = countStatic !== null ? countStatic : resolveNumber(spec.count, props, frameCtx)
    const instances = instancesStatic !== null ? instancesStatic : (spec.instances === undefined ? 1 : resolveNumber(spec.instances, props, frameCtx))
    // the ring index rides the Draw op's spare payload word (b) — the
    // executor uploads and binds the slot the record wrote
    writer.emit(OpCode.Draw, id, ringIndex, count, instances)
  }

  const command: CompiledCommand = {
    id,
    record: ctx.drawRing === 1 ? recordSingleRing : recordRing,
    bindings,
  } as never as CompiledCommand & { state: CompiledState; fields: UniformField[]; samplers: SamplerField[]; attributes: typeof attributes; glsl: DrawSpec['shader']['glsl'] }

  // The command's flat data is read by the executor (bypassing the tape — an MVP compromise
  // from the original: the tape carries the order, compiled data is looked up by id)
  const rich = command as never as {
    state: CompiledState; fields: UniformField[]; samplers: SamplerField[]
    attributes: typeof attributes; glsl: DrawSpec['shader']['glsl']
    indices?: { readonly data: Uint16Array | Uint32Array }
    elementId?: number
  }
  rich.state = state
  rich.fields = fields
  rich.samplers = samplers
  rich.attributes = attributes
  rich.glsl = spec.shader.glsl
  rich.indices = spec.indices

  ctx.commands.push(command)
  return command
}

function bindSamplers(reflection: GlslReflection, spec: DrawSpec): SamplerField[] {
  const bound: SamplerField[] = []
  let unit = 0
  for (const name of reflection.samplers) {
    const handle = spec.textures?.[name]
    if (handle === undefined) continue
    bound.push({ name, unit: unit++, textureId: handle.textureId })
  }
  return bound
}

function readState(spec: DrawSpec): CompiledState {
  const depth = spec.pipeline?.depth
  const raster = spec.pipeline?.raster
  const blend = spec.pipeline?.blend
  // Task 75: depth === false → test disabled + write forbidden
  // (setDepthMode('always', false) → gl.disable(DEPTH_TEST)).
  const depthOff = depth === false
  // Task 143: `b` narrows the false|undefined away — no non-null assertions.
  const b = blend === undefined || blend === false ? null : blend
  return {
    depthTest: depthOff ? 'always' : (depth?.test ?? 'less'),
    depthWrite: depthOff ? false : (depth?.write ?? true),
    // Task 195: 'none' (the WG-parity default; the pre-195 'back' made an
    // unspecified pipeline back-cull on GL only — the cross-backend blank).
    cull: raster?.cull ?? 'none',
    frontFace: raster?.frontFace === 'cw' ? 'cw' : 'ccw',
    blend: b === null ? null : { src: b.src, dst: b.dst, equation: b.equation ?? 'add' },
    // Task 143: the executor's per-draw cache keys, built ONCE here (they
    // are compile-time constants of the command).
    depthKey: `${depthOff ? 'always' : (depth?.test ?? 'less')}/${depthOff ? false : (depth?.write ?? true)}`,
    blendKey: b === null ? 'off' : `${b.src}/${b.dst}/${b.equation ?? 'add'}`,
  }
}

/** Uniform value: function (props, ctx) | signal (peek) | array | number. */
function resolve(declared: unknown, props: unknown, frameCtx: { time: number; dt: number; aspect: number }): unknown {
  if (declared === undefined) return undefined
  if (typeof declared === 'function') return (declared as (p: unknown, c: unknown) => unknown)(props, frameCtx)
  if (typeof declared === 'object' && declared !== null && 'peek' in declared) {
    return (declared as ReadableSignal<unknown>).peek()
  }
  return declared
}

/** Numeric field: a static number, a function, or a signal. */
function resolveNumber(declared: Dynamic<number>, props: unknown, frameCtx: unknown): number {
  const value = resolve(declared, props, frameCtx as { time: number; dt: number; aspect: number })
  return typeof value === 'number' ? value : 0
}

/** Reflection with a context cache: one source — one parse (theory F). */
function reflectCached(spec: DrawSpec, ctx: GLCompileContext): GlslReflection {
  const key = `${spec.shader.glsl.vertex}\u0000${spec.shader.glsl.fragment}`
  const known = ctx.programs.get(key)
  if (known !== undefined) return known
  const reflection = reflectGlsl(spec.shader.glsl.vertex, spec.shader.glsl.fragment)
  ctx.programs.set(key, reflection)
  return reflection
}

function empty(size: number): Float32Array {
  return new Float32Array(size)
}
