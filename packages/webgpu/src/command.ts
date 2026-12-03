/**
 * Compiler WgpuDrawSpec → WgpuCommand. Uniforms are written into an arena
 * slice (256-aligned — dynamic offsets), value-compare marks the slice dirty.
 * The pipeline is lazy: the executor calls ensurePipeline on first draw.
 */

import type { TapeWriter, ReadableSignal } from '@rune/core'
import { OpCode } from '@rune/core'
import { reflectWgsl } from './wgslReflect.ts'
import type { WgslReflection, WgslAttributeInfo, WgslUniformInfo } from './wgslReflect.ts'
import type { SliceArena } from './sliceArena.ts'
import type { GpuPipelineDesc } from './pipeline/pipelineCache.ts'
import { createPipelineCache } from './pipeline/pipelineCache.ts'
import type { PipelineCache } from './pipeline/pipelineCache.ts'

export interface TextureHandle {
  readonly textureId: number
}

/** Dynamic value: number | (props, ctx) => number | signal. */
export type WgpuDynamic<T> = T | ((props: unknown, frameCtx: unknown) => T) | ReadableSignal<T>

/** Command binding: struct field name + std140 slot in the slice. */
export interface WgpuBinding {
  readonly name: string
  /** Value shape: m4 / f4 / f3 / f2 / f. */
  readonly shape: string
  /** Slot in the slice (byte offset within the struct). */
  readonly slot: { readonly offset: number; readonly size: number }
}

/** Command slice in the arena (dynamic-offset granularity). */
export interface WgpuSliceRef {
  readonly base: number
  readonly size: number
}

export interface WgpuDrawSpec {
  readonly shader: { readonly wgsl: string }
  readonly pipeline?: GpuPipelineDesc
  readonly uniforms?: Record<string, unknown>
  /** Task 228m — THE SETTLE CONTRACTS (the GL leg's 228l, WG-spelled):
   *  the named uniform fields promise their value is content-stable so the
   *  record loop can skip the slice walk. stableUniforms — "the content
   *  does not change while the returned reference repeats" (numbers
   *  compare by value): on a repeat the loop skips the lane walk, the
   *  write and the dirty mark (the compare is against the PREVIOUS
   *  reference of THIS ring slice, so A/B reference flips always differ
   *  and re-write). frozenUniforms — the stronger settle-once promise:
   *  after a ring slice's first record the value never changes — the
   *  resolver CALL itself drops out of the steady state (the slice
   *  uploads exactly once per slot; frozen implies stable). Violating the
   *  contract leaves the old content live — documented, tested. Default:
   *  absent — every command is byte-identical to the pre-228m stream. */
  readonly stableUniforms?: readonly string[]
  /** Task 228m — the frozen contract (see stableUniforms). */
  readonly frozenUniforms?: readonly string[]
  /** M5 (Task 73): feed attribute — stride/offset of record interleaving
   *  (the pipeline builds arrayStride = stride, attribute offset = offset).
   *  Task 75: step='instance' — the record is read once per instance
   *  (quad-stars from the feed). */
  readonly attributes?: Record<string, { readonly data: Float32Array; readonly size: number; readonly stride?: number; readonly offset?: number; readonly step?: 'vertex' | 'instance'; readonly bufferId?: number }>
  /** Task 180 — THE INDEX TIER: the static index array (Uint16Array or
   *  Uint32Array). When present, the command draws INDEXED — the facade
   *  creates the index buffer once (data-keyed, uploaded once — the array
   *  is the shared static pattern) and `count` in the Draw op IS THE INDEX
   *  COUNT (pass.drawIndexed). Absent — the classic non-indexed draw,
   *  byte-identical to the pre-180 stream (every existing command
   *  unchanged). The array's constructor decides the format: 'uint16' |
   *  'uint32'. */
  readonly indices?: { readonly data: Uint16Array | Uint32Array }
  /** Task 193 (theory A — THE BIT-DISCARD EXPERIMENT): the read-only
   *  storage binding. The shader MUST declare exactly one —
   *  `@group(2) @binding(0) var<storage, read> name: array<u32>` (the
   *  reflection finds it, the compile validates the slot loudly) — and the
   *  executor binds the external buffer at the draw prologue (memoized per
   *  pass). The canonical use: the @rune/scene visibility bitset — draw ALL
   *  n instances of a group segment, the VERTEX shader reads the member's
   *  bit and collapses the invisible ones to clip (GPU-driven instance
   *  filtering — the CPU collect pass disappears from the frame; the GPU
   *  pays n vertex invocations instead of k). The pipeline layout grows a
   *  group-2 read-only-storage entry (an EMPTY group 1 when the command has
   *  no textures — the slots must all be bound). Opt-in: absent — the
   *  command is byte-identical to the pre-193 stream. */
  readonly storage?: { readonly bufferId: number }
  readonly textures?: Record<string, TextureHandle>
  readonly count: WgpuDynamic<number>
  readonly instances?: WgpuDynamic<number>
}

export interface WgpuCommand {
  readonly id: number
  record(props: unknown, frameCtx: { time: number; dt: number; aspect: number }, writer: TapeWriter): void
  /** Uniform field bindings: names + std140 slots (portability/diagnostics). */
  readonly bindings: readonly WgpuBinding[]
  /** Slice in the arena: base (dynamic-offset) + aligned size. */
  readonly slice: WgpuSliceRef
  /** Pipeline identifier (structural cache: identical specs — one id). */
  readonly pipelineId: number
}

/** Task 228m — the per-command uniform field: the wgsl reflection cache
 *  SHARES the uniform infos across every command compiled from one source,
 *  so the per-command resolver state (the declared value, the numeric
 *  kind, the settle contracts) rides a per-command clone — the record
 *  twins' per-field work collapses to one property read, an int switch
 *  and one instanceof fork (the GL leg's 228j/k/l shape). */
interface UniformField {
  readonly name: string
  readonly offset: number
  readonly size: number
  /** The field's original WGSL type (binding diagnostics). */
  readonly type?: string
  /** The declared spec value, captured at compile (the spec is a
   *  declaration consumed by compileWgslSpec, not a mutable surface). */
  readonly declared: unknown
  /** 0=fn 1=signal 2=static 3=none — the twins switch on the small int
   *  (a string switch never compiles to a V8 jump table). */
  readonly kindCode: 0 | 1 | 2 | 3
  /** The settle contracts (see WgpuDrawSpec.stableUniforms). */
  readonly stable: boolean
  readonly frozen: boolean
  /** The per-ring-slice settle oracle (stable = the previous reference;
   *  frozen = the settled-once marker). */
  readonly lastRefs: (unknown | undefined)[]
}

export interface WgpuCompileContext {
  readonly arena: SliceArena
  readonly commands: WgpuCommand[]
  /** Task 227 — THE ROLLING CURSOR (per-draw uniform slices): how many
   *  256-aligned slices every command rotates across. 1 = the legacy fixed
   *  slice (byte-identical frames). ≥ 2: a command recorded MORE THAN ONCE
   *  per frame (the shadow pass + the main pass, two captures) writes each
   *  record into its OWN slice — the second record no longer overwrites
   *  the first before the executor consumed it. The Draw op's spare
   *  payload word carries the ring index; the executor binds the slice it
   *  names through the dynamic offset. Ring depth must cover the maximum
   *  number of records of ONE command inside a frame (the device tier
   *  sizes it: desktop 8, mobile 4). */
  readonly drawRing: number
  /** Task 145: the pending-upload queue shared with the executor — the
   *  mark bus that replaces the executor's O(ops) tape walk with an
   *  O(dirty) drain. null until the executor attaches it via
   *  activateUploadQueue(); commands compiled before activation are caught
   *  by the seed, commands compiled after — pushed at compile (born-dirty)
   *  and on every false→true needsUpload transition (writeUniforms). */
  readonly pendingUploads: WgpuCommand[] | null
  /** Activates the queue (idempotent): the first call creates it and seeds
   *  every already-compiled command whose needsUpload is true. Returns the
   *  live queue — the executor drains it at every run(). */
  activateUploadQueue(): WgpuCommand[]
  /** Structural pipeline cache: (descriptor, shader, VERTEX LAYOUT) → a
   *  stable id. Task 132: the layout — the per-slot stride/offset/step —
   *  is part of the pipeline's identity on WebGPU (it is baked into the
   *  GPURenderPipeline); omitting it let a soup command and an instance
   *  command sharing one shader+desc collide on one pipeline (the Sword
   *  Slash crash). */
  pipelineOf(desc: GpuPipelineDesc | undefined, wgsl: string, layoutKey?: string): number
  nextPipelineId(): number
}

export function createWgpuContext(arena: SliceArena, drawRing = 1): WgpuCompileContext {
  const ring = Math.max(1, Math.floor(drawRing))
  let nextPipeline = 1
  const cache: PipelineCache = createPipelineCache()
  const shaderIds = new Map<string, number>()
  let nextShaderId = 1
  let pendingUploads: WgpuCommand[] | null = null
  const commands: WgpuCommand[] = []
  return {
    arena,
    commands,
    drawRing: ring,
    get pendingUploads() { return pendingUploads },
    activateUploadQueue(): WgpuCommand[] {
      if (pendingUploads === null) {
        pendingUploads = []
        // the seed: every already-compiled born-dirty command (the
        // compile-before-executor shape — the benches; the renderer creates
        // its executor before the first compile, so its seed is empty).
        for (const command of commands) {
          if ((command as RichCommand).needsUpload) pendingUploads.push(command)
        }
      }
      return pendingUploads
    },
    pipelineOf(desc: GpuPipelineDesc | undefined, wgsl: string, layoutKey?: string): number {
      let shaderId = shaderIds.get(wgsl)
      if (shaderId === undefined) {
        shaderId = nextShaderId++
        shaderIds.set(wgsl, shaderId)
      }
      return cache.idOf(desc ?? {}, shaderId, layoutKey)
    },
    nextPipelineId: () => nextPipeline++,
  }
}

interface RichCommand extends WgpuCommand {
  readonly wgsl: string
  readonly attrOrder: readonly { readonly data: Float32Array; readonly size: number; readonly stride?: number; readonly offset?: number; readonly step?: 'vertex' | 'instance'; readonly bufferId?: number }[]
  /** Task 180 — the static index array (undefined = the classic draw). */
  readonly indices?: { readonly data: Uint16Array | Uint32Array }
  /** Task 193 — the storage external buffer id (undefined = no group 2). */
  readonly storageId?: number
  readonly pipeline: GpuPipelineDesc
  readonly textureIds: readonly number[]
  readonly fields: readonly UniformField[]
  readonly sliceOffset: number
  readonly sliceBytes: number
  /** Task 227 — the ring: one 256-aligned base per ring position (length =
   *  the compile context's drawRing; position 0 IS sliceOffset — a ring of
   *  1 keeps the shape byte-identical). */
  readonly sliceOffsets: readonly number[]
  /** Actual uniform bytes (upload — without trailing padding). */
  readonly uniformBytes: number
  /** Task 227 — the per-slot dirty flags (the upload drain walks them;
   *  needsUpload = "any slot dirty" is the queue's membership proxy). */
  readonly dirtySlots: Uint8Array
  /** Task 227 — the "already in the pending queue" flag (needsUpload used
   *  to double as it; with per-slot dirt it can't). */
  uploadQueued: boolean
  needsUpload: boolean
  pipelineReady: boolean
}

export function compileWgslSpec(spec: WgpuDrawSpec, ctx: WgpuCompileContext): WgpuCommand {
  const reflection: WgslReflection = reflectWgsl(spec.shader.wgsl)
  const id = ctx.commands.length
  // Task 227 — the command's own ring cursor (a plain double — % stays
  // exact past 2^31, no wrap hazards on the ring)
  let recordCursor = 0
  const attrOrder = orderedAttributes(reflection, spec)
  const pipelineId = ctx.pipelineOf(spec.pipeline, spec.shader.wgsl, vertexLayoutKey(attrOrder))
  // Task 193 — the storage contract: exactly ONE read-only declaration, at
  // group 2 binding 0, matched by an explicit spec.storage. A declaration
  // without a spec (or vice versa) is a LOUD compile error — a silent
  // mismatch would draw with an unbound group (a validation storm).
  if (reflection.storages.length > 1) {
    throw new Error(`rune: a command's WGSL declares ${reflection.storages.length} read-only storage vars — the render path's contract is exactly one, at @group(2) @binding(0)`)
  }
  if (reflection.storages.length === 1) {
    const s = reflection.storages[0]
    if (s.group !== 2 || s.binding !== 0) {
      throw new Error(`rune: the storage "${s.name}" must be declared @group(2) @binding(0) (got group ${s.group}, binding ${s.binding}) — the render path's fixed slot`)
    }
    if (spec.storage === undefined) {
      throw new Error(`rune: the WGSL declares the storage "${s.name}" but the spec has no storage: { bufferId } — bind the source (e.g. the scene's visibility bitset) or drop the declaration`)
    }
  }
  if (reflection.storages.length === 0 && spec.storage !== undefined) {
    throw new Error('rune: spec.storage is set but the WGSL declares no @group(2) @binding(0) var<storage, read> — the binding would be dead')
  }
  const uniformBytes = Math.max(256, reflection.uniformBytes)
  // Task 227 — the ROLLING CURSOR allocation: drawRing contiguous
  // 256-aligned slices (one alloc per slice — each stays 256-aligned and
  // the stride is exact; a single alloc of the byte total would round the
  // WHOLE block and let the last slices overrun the allocation).
  const sliceOffsets: number[] = []
  for (let i = 0; i < ctx.drawRing; i++) sliceOffsets.push(ctx.arena.alloc(uniformBytes))
  const sliceOffset = sliceOffsets[0]!
  const sliceBytes = uniformBytes
  const dirtySlots = new Uint8Array(ctx.drawRing)
  const bindings = reflection.uniforms.map(field => ({
    name: field.name,
    shape: shapeOf(field.type ?? ''),
    slot: { offset: field.offset, size: field.size },
  }))
  // Actually used bytes (end of the last field): the upload does not
  // drag the struct's trailing padding up to alignment.
  const usedBytes = reflection.uniforms.length > 0
    ? reflection.uniforms[reflection.uniforms.length - 1].offset + reflection.uniforms[reflection.uniforms.length - 1].size
    : 0

  // Task 228m — the per-command fields (see UniformField) + the static
  // count/instances (the per-record resolveNumber calls — out-of-line, the
  // full resolve chain for a CONSTANT — drop to null checks).
  const fields: UniformField[] = reflection.uniforms.map(info => {
    const declared = spec.uniforms?.[info.name]
    const kindCode: UniformField['kindCode'] = declared === undefined
      ? 3
      : typeof declared === 'function'
        ? 0
        : typeof declared === 'object' && declared !== null && 'peek' in declared
          ? 1
          : 2
    return {
      name: info.name,
      offset: info.offset,
      size: info.size,
      type: info.type,
      declared,
      kindCode,
      stable: spec.stableUniforms?.includes(info.name) === true,
      frozen: spec.frozenUniforms?.includes(info.name) === true,
      lastRefs: new Array(ctx.drawRing),
    }
  })
  const countStatic = typeof spec.count === 'number' ? spec.count : null
  const instancesStatic = spec.instances !== undefined && typeof spec.instances === 'number' ? spec.instances : null

  // ── the record twins (the GL leg's 228j/k/l shape): the field walk is
  // INLINED in the closure — the per-record out-of-line writeUniforms call
  // (7 arguments, the JSC lesson's own warning) is gone; the resolver kind
  // is the compile-time int switch; the Float32Array fork drops the
  // per-lane ??/fround/row machinery (a Float32Array load is already
  // float32-rounded — the raw compare is exact, the arena's writeF32
  // discipline); the settle contracts skip the walk on a settled slot;
  // the drawRing=1 twin (the demo's shape) drops the ring modulo and the
  // indexed slice access. Semantics are writeUniforms' — bit-identical
  // for every spec that does not opt into the contracts (documented on
  // WgpuDrawSpec).
  const floats = ctx.arena.floats
  const laneSliceBase = sliceOffset >> 2

  function recordSingleRing(props: unknown, frameCtx: { time: number; dt: number; aspect: number }, writer: TapeWriter): void {
    const queue = ctx.pendingUploads // null until the executor activates the mark bus
    for (let f = 0; f < fields.length; f++) {
      const field = fields[f]
      let value: unknown
      switch (field.kindCode) {
        case 0: value = (field.declared as (p: unknown, c: unknown) => unknown)(props, frameCtx); break
        case 1: value = (field.declared as { peek(): unknown }).peek(); break
        case 2: value = field.declared; break
        default: continue
      }
      if (value === undefined) continue
      // the settle oracle: stable — the slot's previous reference; frozen —
      // the settled-once marker (the call's result is ignored after that)
      if (field.stable || field.frozen) {
        const last = field.lastRefs[0]
        if (field.frozen ? last !== undefined : last === value) continue
        field.lastRefs[0] = value
      }
      const base = laneSliceBase + (field.offset >> 2)
      let changed = false
      if (value instanceof Float32Array) {
        // the 228k fork port: the raw compare leads (fround is the
        // identity on a Float32Array load), the Task-179 NaN guard on the
        // slow path, unrolled ×4, the short-array tail keeps the legacy
        // ?? 0 rule (missing lanes read 0 — no stale lanes, no NaNs)
        const lanes = field.size >> 2
        const n = value.length < lanes ? value.length : lanes
        // Task 228p — the POINTER WALK: b increments instead of a base+at
        // address recompute per lane (the hottest function's innermost op —
        // the profile's 33% self-time lives here).
        let at = 0
        let b = base
        for (; at + 4 <= n; at += 4, b += 4) {
          let next = value[at], cur = floats[b]
          if (next !== cur && !(next !== next && cur !== cur)) { floats[b] = next; changed = true }
          next = value[at + 1]; cur = floats[b + 1]
          if (next !== cur && !(next !== next && cur !== cur)) { floats[b + 1] = next; changed = true }
          next = value[at + 2]; cur = floats[b + 2]
          if (next !== cur && !(next !== next && cur !== cur)) { floats[b + 2] = next; changed = true }
          next = value[at + 3]; cur = floats[b + 3]
          if (next !== cur && !(next !== next && cur !== cur)) { floats[b + 3] = next; changed = true }
        }
        for (; at < n; at++, b++) {
          const next = value[at], cur = floats[b]
          if (next !== cur && !(next !== next && cur !== cur)) { floats[b] = next; changed = true }
        }
        for (; at < lanes; at++, b++) {
          if (floats[b] !== 0) { floats[b] = 0; changed = true }
        }
      } else if (typeof value === 'number') {
        // the scalar: lane 0 = the value, the rest 0 — the fround compare
        // stays (a raw JS number is NOT float32-rounded)
        const lanes = field.size >> 2
        const f0 = Math.fround(value)
        for (let at = 0; at < lanes; at++) {
          const next = at === 0 ? f0 : 0
          const b = base + at
          const cur = floats[b]
          if (next !== next && cur !== cur) continue
          if (next !== cur) { floats[b] = next; changed = true }
        }
      } else {
        // the generic ArrayLike path — the ?? holes rule, the fround
        // compare, the Task-185 row contract (all byte-identical to the
        // writeUniforms walk)
        const numbers = value as ArrayLike<number>
        const first = numbers[0]
        if (first !== null && first !== undefined && typeof first === 'object'
          && (Array.isArray(first) || ArrayBuffer.isView(first))) {
          const rows = numbers as ArrayLike<unknown>
          const lanes = field.size >> 2
          let lane = 0
          for (let row = 0; row < rows.length && lane < lanes; row++) {
            const r = rows[row]
            if (r !== null && r !== undefined && typeof r === 'object'
              && (Array.isArray(r) || ArrayBuffer.isView(r))) {
              const entries = r as ArrayLike<number>
              for (let j = 0; j < entries.length && lane < lanes; j++) {
                const next = entries[j] ?? 0
                const b = base + lane
                const cur = floats[b]
                if (!(next !== next && cur !== cur) && Math.fround(next) !== cur) { floats[b] = next; changed = true }
                lane++
              }
            } else {
              const next = (typeof r === 'number' ? r : (r ?? 0)) as number
              const b = base + lane
              const cur = floats[b]
              if (!(next !== next && cur !== cur) && Math.fround(next) !== cur) { floats[b] = next; changed = true }
              lane++
            }
          }
          for (; lane < lanes; lane++) {
            const b = base + lane
            if (floats[b] !== 0) { floats[b] = 0; changed = true }
          }
        } else {
          const lanes = field.size >> 2
          for (let at = 0; at < lanes; at++) {
            const next = numbers[at] ?? 0
            const b = base + at
            const cur = floats[b]
            if (next !== next && cur !== cur) continue
            if (Math.fround(next) !== cur) { floats[b] = next; changed = true }
          }
        }
      }
      if (changed) markSlotDirty(command, 0, queue)
    }
    const count = countStatic !== null ? countStatic : resolveNumber(spec.count, props, frameCtx)
    const instances = instancesStatic !== null ? instancesStatic : (spec.instances === undefined ? 1 : resolveNumber(spec.instances, props, frameCtx))
    writer.emit(OpCode.Draw, id, 0, count, instances)
  }

  function recordRing(props: unknown, frameCtx: { time: number; dt: number; aspect: number }, writer: TapeWriter): void {
    const queue = ctx.pendingUploads
    // Task 227 — the ring cursor (a plain double — % stays exact past
    // 2^31); the Draw op's spare payload word (b) carries the index the
    // executor binds back
    const ringIndex = recordCursor % ctx.drawRing
    recordCursor = recordCursor + 1
    const sliceBase = sliceOffsets[ringIndex]!
    for (let f = 0; f < fields.length; f++) {
      const field = fields[f]
      let value: unknown
      switch (field.kindCode) {
        case 0: value = (field.declared as (p: unknown, c: unknown) => unknown)(props, frameCtx); break
        case 1: value = (field.declared as { peek(): unknown }).peek(); break
        case 2: value = field.declared; break
        default: continue
      }
      if (value === undefined) continue
      if (field.stable || field.frozen) {
        const last = field.lastRefs[ringIndex]
        if (field.frozen ? last !== undefined : last === value) continue
        field.lastRefs[ringIndex] = value
      }
      const base = (sliceBase + field.offset) >> 2
      let changed = false
      if (value instanceof Float32Array) {
        const lanes = field.size >> 2
        const n = value.length < lanes ? value.length : lanes
        let at = 0
        for (; at + 4 <= n; at += 4) {
          const b = base + at
          let next = value[at], cur = floats[b]
          if (next !== cur && !(next !== next && cur !== cur)) { floats[b] = next; changed = true }
          next = value[at + 1]; cur = floats[b + 1]
          if (next !== cur && !(next !== next && cur !== cur)) { floats[b + 1] = next; changed = true }
          next = value[at + 2]; cur = floats[b + 2]
          if (next !== cur && !(next !== next && cur !== cur)) { floats[b + 2] = next; changed = true }
          next = value[at + 3]; cur = floats[b + 3]
          if (next !== cur && !(next !== next && cur !== cur)) { floats[b + 3] = next; changed = true }
        }
        for (; at < n; at++) {
          const b = base + at
          const next = value[at], cur = floats[b]
          if (next !== cur && !(next !== next && cur !== cur)) { floats[b] = next; changed = true }
        }
        for (; at < lanes; at++) {
          const b = base + at
          if (floats[b] !== 0) { floats[b] = 0; changed = true }
        }
      } else if (typeof value === 'number') {
        const lanes = field.size >> 2
        for (let at = 0; at < lanes; at++) {
          const next = at === 0 ? value : 0
          const b = base + at
          const cur = floats[b]
          if (next !== next && cur !== cur) continue
          if (Math.fround(next) !== cur) { floats[b] = next; changed = true }
        }
      } else {
        const numbers = value as ArrayLike<number>
        const first = numbers[0]
        if (first !== null && first !== undefined && typeof first === 'object'
          && (Array.isArray(first) || ArrayBuffer.isView(first))) {
          const rows = numbers as ArrayLike<unknown>
          const lanes = field.size >> 2
          let lane = 0
          for (let row = 0; row < rows.length && lane < lanes; row++) {
            const r = rows[row]
            if (r !== null && r !== undefined && typeof r === 'object'
              && (Array.isArray(r) || ArrayBuffer.isView(r))) {
              const entries = r as ArrayLike<number>
              for (let j = 0; j < entries.length && lane < lanes; j++) {
                const next = entries[j] ?? 0
                const b = base + lane
                const cur = floats[b]
                if (!(next !== next && cur !== cur) && Math.fround(next) !== cur) { floats[b] = next; changed = true }
                lane++
              }
            } else {
              const next = (typeof r === 'number' ? r : (r ?? 0)) as number
              const b = base + lane
              const cur = floats[b]
              if (!(next !== next && cur !== cur) && Math.fround(next) !== cur) { floats[b] = next; changed = true }
              lane++
            }
          }
          for (; lane < lanes; lane++) {
            const b = base + lane
            if (floats[b] !== 0) { floats[b] = 0; changed = true }
          }
        } else {
          const lanes = field.size >> 2
          for (let at = 0; at < lanes; at++) {
            const next = numbers[at] ?? 0
            const b = base + at
            const cur = floats[b]
            if (next !== next && cur !== cur) continue
            if (Math.fround(next) !== cur) { floats[b] = next; changed = true }
          }
        }
      }
      if (changed) markSlotDirty(command, ringIndex, queue)
    }
    const count = countStatic !== null ? countStatic : resolveNumber(spec.count, props, frameCtx)
    const instances = instancesStatic !== null ? instancesStatic : (spec.instances === undefined ? 1 : resolveNumber(spec.instances, props, frameCtx))
    writer.emit(OpCode.Draw, id, ringIndex, count, instances)
  }

  const command = {
    id,
    pipelineId,
    wgsl: spec.shader.wgsl,
    attrOrder,
    indices: spec.indices,
    storageId: spec.storage?.bufferId,
    pipeline: spec.pipeline ?? {},
    textureIds: boundTextures(reflection, spec),
    fields,
    bindings,
    slice: { base: sliceOffset, size: sliceBytes },
    sliceOffset,
    sliceBytes,
    sliceOffsets,
    uniformBytes: usedBytes,
    dirtySlots,
    uploadQueued: false,
    needsUpload: true,
    pipelineReady: false,
    record: ctx.drawRing === 1 ? recordSingleRing : recordRing,
  } as RichCommand

  ctx.commands.push(command)
  // Task 145: born-dirty registration on the queue (it exists only after the
  // executor activated it — the renderer compiles lazily, after activation).
  const queue = ctx.pendingUploads
  if (queue !== null) {
    ;(command as RichCommand).uploadQueued = true
    queue.push(command)
  }
  return command
}

/** Value shape from the WGSL type (binding diagnostics). */
function shapeOf(type: string): string {
  if (type.startsWith('mat4x4')) return 'm4'
  if (type.startsWith('mat3x3')) return 'm3'
  if (type.startsWith('mat2x2')) return 'm2'
  if (type.startsWith('vec4')) return 'f4'
  if (type.startsWith('vec3')) return 'f3'
  if (type.startsWith('vec2')) return 'f2'
  return 'f'
}

/** Value: function (props, ctx) | signal (peek) | array | number. */
function resolve(declared: unknown, props: unknown, frameCtx: unknown): unknown {
  if (declared === undefined) return undefined
  if (typeof declared === 'function') return (declared as (p: unknown, c: unknown) => unknown)(props, frameCtx)
  if (typeof declared === 'object' && declared !== null && 'peek' in declared) {
    return (declared as ReadableSignal<unknown>).peek()
  }
  return declared
}

/** Numeric field: static number, function, or signal. */
function resolveNumber(declared: WgpuDynamic<number>, props: unknown, frameCtx: unknown): number {
  const value = resolve(declared, props, frameCtx)
  return typeof value === 'number' ? value : 0
}

/** Attributes in ascending @location order (pipeline buffer order).
 *  M5: the feed's stride/offset are passed through to the pipeline (interleaving).
 *  Task 75: step='instance' → pipeline stepMode (instancing). */
function orderedAttributes(reflection: WgslReflection, spec: WgpuDrawSpec): { data: Float32Array; size: number; stride?: number; offset?: number; step?: 'vertex' | 'instance'; bufferId?: number }[] {
  return reflection.attributes.map((attr: WgslAttributeInfo) => ({
    data: spec.attributes?.[attr.name]?.data ?? new Float32Array(attr.size),
    size: spec.attributes?.[attr.name]?.size ?? attr.size,
    stride: spec.attributes?.[attr.name]?.stride,
    offset: spec.attributes?.[attr.name]?.offset,
    step: spec.attributes?.[attr.name]?.step,
    bufferId: spec.attributes?.[attr.name]?.bufferId,
  }))
}

/** Task 132 — the VERTEX BUFFER LAYOUT signature: one `size:stride:offset:
 *  step` token per pipeline slot, in @location order. This is exactly the
 *  part of a command that WebGPU bakes into the GPURenderPipeline — the
 *  pipeline cache key must include it or the first command to draw with a
 *  given (shader, desc) dictates the vertex layout for EVERY command
 *  sharing them (the Sword Slash crash: an instance-record command and a
 *  soup command both used the bbSprite shader + the additive pipeline;
 *  whichever drew first baked a 64-byte instance layout, and the other's
 *  draw then validated — or misread — against it). The bufferId is
 *  deliberately NOT part of the signature: it names a buffer, not a
 *  layout. */
export function vertexLayoutKey(attrOrder: readonly { readonly size: number; readonly stride?: number; readonly offset?: number; readonly step?: 'vertex' | 'instance' }[]): string {
  return attrOrder.map(a => `${a.size}:${a.stride ?? a.size * 4}:${a.offset ?? 0}:${a.step === 'instance' ? 'i' : 'v'}`).join(',')
}

/** Textures: texture_2d names from reflection → textureId from the spec. */
function boundTextures(reflection: WgslReflection, spec: WgpuDrawSpec): number[] {
  const ids: number[] = []
  for (const texture of reflection.textures) {
    if (texture.kind !== 'texture_2d') continue
    const handle = spec.textures?.[texture.name]
    if (handle !== undefined) ids.push(handle.textureId)
  }
  return ids
}

/** Task 227 — the per-slot dirty mark: the ring position's flag rides up
 *  (needsUpload stays the "any slot dirty" summary), and the command
 *  enters the pending queue once (uploadQueued — the executor's drain
 *  clears it after walking the slots). */
function markSlotDirty(command: RichCommand, ringIndex: number, queue: WgpuCommand[] | null): void {
  command.dirtySlots[ringIndex] = 1
  command.needsUpload = true
  if (queue !== null && !command.uploadQueued) {
    command.uploadQueued = true
    queue.push(command)
  }
}

