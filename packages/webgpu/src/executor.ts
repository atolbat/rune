/**
 * Executor of WG tapes: slice uploads BEFORE the pass (ordered with submit —
 * the GPU does not read what the CPU writes), then the pass with dynamic offsets.
 * Frame order: uploadUniforms → beginPass → draw → endPass → submit.
 */

import type { TapeView } from '@rune/core'
import type { WgpuCommand } from './command.ts'
import type { WgpuCompileContext } from './command.ts'
import type { SliceArena } from './sliceArena.ts'
import type { GPUFacade } from './facade.ts'
import type { GpuPipelineDesc } from './pipeline/pipelineCache.ts'

export interface GpuExecutorOptions {
  readonly gpu: GPUFacade
  readonly arena: SliceArena
  readonly commands: readonly WgpuCommand[]
  readonly clears: ReadonlyArray<{ readonly color: readonly [number, number, number, number]; readonly depth: number | null }>
  /** Task 145: the compile context — activating it switches the upload pass
   *  from the legacy O(ops) tape walk to the O(dirty) pending-upload queue
   *  (the mark bus shared with writeUniforms). Absent — the legacy walk
   *  (backward compatible: every executor built before Task 145). */
  readonly context?: WgpuCompileContext
  /** Task 174 — THE MULTI-DRAW TIER (the WG dialect): two levels over the
   *  same run detection as the GL tier (Task 169):
   *  • THE FAST-PATH FLOOR (works on every browser): consecutive Draw ops
   *    of the SAME command run the prologue ONCE — every per-draw
   *    assertion below (usePipeline, bindUniforms, the attribute and
   *    texture binds) is a memo no-op for a same-command repeat, so
   *    members 2..N skip the JS call sequence entirely and issue bare
   *    pass.draw calls.
   *  • THE INDIRECT SHAPE (drawIndirectCount — capability-gated at the
   *    facade: the method exists IFF the device's pass encoder has it):
   *    a run of length ≥ 2 collapses into ONE drawIndirectCount call over
   *    ring buffers the facade owns. Chrome 151 (this container, probed)
   *    still lacks the spec method — the tier rides the floor there;
   *    browsers with the method get N→1.
   *  Runs of length 1 ride the classic path verbatim (the GL tier's
   *  discipline); degenerates (count 0 / instances 0) end runs; the cap
   *  is 512 members; multiDraw: false restores the per-draw classic path
   *  exactly. */
  readonly multiDraw?: boolean
  /** Task 187 — the INDEXED twin rides the same flag: indexed runs join
   *  the tier (their own run state — never mixed with arrays runs).
   *  multiDraw: false disables BOTH tiers. */
}

export interface GpuTapeExecutor {
  run(view: TapeView): void
}

export function createGpuExecutor(options: GpuExecutorOptions): GpuTapeExecutor {
  const gpu = options.gpu
  const arena = options.arena
  const commands = options.commands
  // Task 145: the O(dirty) upload queue — activated by passing the compile
  // context; commands mark themselves onto it (writeUniforms false→true
  // transitions + born-dirty pushes at compile).
  const queue = options.context !== undefined ? options.context.activateUploadQueue() : null

  // ── Task 174 — THE MULTI-DRAW TIER (the WG dialect) ──
  // A RUN is a maximal sequence of consecutive Draw ops referencing the
  // SAME command with count > 0 and instances > 0 — the exact GL-tier
  // (Task 169) discipline, translated to the WG executor's shape. Within
  // a run every per-draw assertion of the prologue is a no-op by
  // construction: usePipeline/bindUniforms/attribute binds/texture binds
  // are the facade's memos (Task 164/165 — they skip re-asserts for the
  // same command), and the uniform slices are uploaded BEFORE the pass
  // opens (the Task-145 discipline: the record-then-execute tape means
  // all arena writes are final before run() starts). The multi shape
  // (drawIndirectCount present) keeps member 0 PENDING — flushRun emits
  // it (len 1 → classic verbatim, len ≥ 2 → one indirect call); the
  // fast-path floor draws every member directly (byte-identical call
  // stream to the classic path — the tier's floor can only SKIP memo
  // checks, never change a GPU call).
  // Degenerate members (count 0 / instances 0) END the run instead of
  // joining it (their classic behavior is pass.draw(count, 0) — a legal
  // no-op — kept verbatim). The run is flushed on: any non-Draw op (a
  // pending draw must not cross a pass/target boundary), a different
  // command, a degenerate, the 512 cap, the tape's end.
  const tierOn = options.multiDraw ?? true
  const multiFn = gpu.multiDraw // presence == capability (the facade's contract)
  // Task 187 — the indexed twin: presence == capability, probed separately
  // (drawIndexedIndirectCount). On a browser without it (Chrome ≤ 151 —
  // both spec-dropped) indexed runs still ride the fast-path floor.
  const multiIndexedFn = gpu.multiDrawIndexed
  const MAX_BATCH = 512
  const runArgs = new Uint32Array(MAX_BATCH * 4) // [vertexCount, instanceCount, firstVertex, firstInstance] × members
  // Task 228m — the upload drain's reusable scratch (see uploadDirtySlices)
  const dirtyScratch: RichWgpuCommand[] = []
  let runCommand: RichWgpuCommand | undefined
  let runLen = 0
  // Task 227 — the run's ring index (same command + same slice = one
  // uniform state; a different slice flushes the run)
  let runRing = 0
  // Task 187 — THE INDEXED RUN: the 5-word record twin
  // ([indexCount, instanceCount, firstIndex, baseVertex, firstInstance] ×
  // members — the last three always 0: one shared index buffer, every
  // member starts at index 0).
  const runIndexedArgs = new Uint32Array(MAX_BATCH * 5)
  let runIndexedCommand: RichWgpuCommand | undefined
  let runIndexedLen = 0
  // Task 227 — the indexed run's ring index (the arrays twin)
  let runIndexedRing = 0

  function flushRun(): void {
    if (runLen === 0) { runCommand = undefined; return }
    if (runLen === 1 || multiFn === undefined) {
      // a lone member rides the classic path — the pre-174 call, verbatim
      // (the fast-path floor never keeps members pending — this is the
      // multi shape's run of one)
      gpu.draw(runArgs[0], runArgs[1])
    } else {
      const emitted = multiFn(runArgs, runLen)
      if (!emitted) {
        // the facade's ring is full — the classic expansion. The prologue
        // ran for the run (the memos hold); each member is a bare draw.
        for (let m = 0; m < runLen; m++) {
          const b = m * 4
          gpu.draw(runArgs[b], runArgs[b + 1])
        }
      }
    }
    runLen = 0
    runCommand = undefined
  }

  function flushRunIndexed(): void {
    if (runIndexedLen === 0) { runIndexedCommand = undefined; return }
    // No re-bind of the index buffer: the run's member-0 prologue bound it,
    // and within a run only same-command appends happened (they return
    // before any bind) — the buffer is still bound at flush time. On a real
    // facade the re-bind was an indexMemo no-op; dropping it keeps the mock
    // stream honest (the tier only REMOVES calls — the Task-169/174 rule).
    if (runIndexedLen === 1 || multiIndexedFn === undefined) {
      // a lone member rides the classic draw verbatim — the pre-187 call
      // (the multi shape's run of one; the floor never keeps members)
      gpu.drawIndexed(runIndexedArgs[0], runIndexedArgs[1])
    } else {
      const emitted = multiIndexedFn(runIndexedArgs, runIndexedLen)
      if (!emitted) {
        // the facade's ring is full — the classic expansion (the index
        // buffer still bound from the run's prologue; bare draws)
        for (let m = 0; m < runIndexedLen; m++) {
          const b = m * 5
          gpu.drawIndexed(runIndexedArgs[b], runIndexedArgs[b + 1])
        }
      }
    }
    runIndexedLen = 0
    runIndexedCommand = undefined
  }

  function run(view: TapeView): void {
    uploadDirtySlices(view)
    for (let at = 0; at < view.count; at++) {
      const op = view.op[at]
      if (op === 1) { flushRunIndexed(); flushRun(); beginPass() }
      // Task 227 — the ROLLING CURSOR: the Draw op's spare payload word
      // (b) carries the ring index — the executor binds the slice the
      // record wrote through the dynamic offset (0 = the legacy slice).
      else if (op === 2) drawCommand(commands[view.a[at]] as RichWgpuCommand, view.b[at], view.c[at], view.d[at])
      else if (op === 3) { flushRunIndexed(); flushRun(); gpu.endPass() }
      else if (op === 4) { flushRunIndexed(); flushRun(); gpu.bindTarget(view.a[at], view.b[at] === 1) }
    }
    flushRunIndexed() // the tape's end — no draw may leak past the frame
    flushRun() // the tape's end — no draw may leak past the frame
    gpu.submit()
  }

  /** First pass: dirty slices into the UBO before the pass opens.
   *  Task 145: with the queue attached — an O(dirty) drain in mark order
   *  (each command's slice is DISJOINT, so inter-command order cannot
   *  change what lands on the GPU; for well-formed frame flows mark order
   *  === tape order — pinned by the task145 parity test). Without the
   *  queue — the legacy O(ops) walk.
   *  Task 178 — THE MERGED UPLOAD: both drains collect the same dirty
   *  command list, SORT it by slice offset (mark order ≠ allocation
   *  order — and the sorted form makes the queue/legacy merge identical
   *  even for the divergent aborted-frame flows), then coalesce the
   *  disjoint 256-aligned slice windows into ONE writeBuffer per run of
   *  adjacent slices (gap < 256 — the SliceArena's own dirtyRanges rule;
   *  the bytes BETWEEN the slices ride along: the arena is the source of
   *  truth and the shader reads only its declared struct, so the extra
   *  bytes are inert). The binding window passed for a merged run is the
   *  MAX per-slice window — NOT ceil(merged length/256): the bind group's
   *  dynamic-offset range check needs only the largest single block, and
   *  a merged-length window would over-provision (a tail slice + window
   *  could exceed the buffer). A single dirty command rides the pre-178
   *  call verbatim (no window argument — the facade's own default). */
  function uploadDirtySlices(view: TapeView): void {
    // Task 228m — the drain's scratch list is REUSED between frames (a
    // fresh array per frame was one GC allocation per frame for nothing)
    const dirty = dirtyScratch
    dirty.length = 0
    if (queue !== null) {
      for (let at = 0; at < queue.length; at++) {
        const command = queue[at] as RichWgpuCommand | undefined
        if (command !== undefined && command.needsUpload) dirty.push(command)
      }
      queue.length = 0
    } else {
      for (let at = 0; at < view.count; at++) {
        if (view.op[at] !== 2) continue
        const command = commands[view.a[at]] as RichWgpuCommand | undefined
        if (command !== undefined && command.needsUpload) dirty.push(command)
      }
    }
    if (dirty.length === 0) return
    // Task 228p — the mark order is usually ALREADY the offset order (the
    // tape's record order follows the compile order — the arena's slices
    // ascend with command id): one O(n) verify replaces the O(n log n)
    // sort in the steady state (an animated scene re-marks the same
    // ascending sequence every frame).
    if (dirty.length > 1) {
      let sorted = true
      let last = dirty[0]!.sliceOffset
      for (let di = 1; di < dirty.length; di++) {
        const off = dirty[di]!.sliceOffset
        if (off < last) { sorted = false; break }
        last = off
      }
      if (!sorted) dirty.sort(bySliceOffset)
    }
    // the merge walk: a run's window [from, to), the max per-slice binding
    // window, the run's member count (1 member → the classic call verbatim)
    let from = 0
    let to = 0
    let window = 0
    let members = 0
    // the run's FIRST member's cached view — set when a run starts, read
    // by flushRun when the run stayed a lone slice (the classic call form)
    let loneView: Uint8Array | undefined
    const flushRun = (): void => {
      if (members === 1 && loneView !== undefined) {
        // the lone slice: the CACHED view, no window arg (the pre-178
        // call, byte-identical call stream)
        gpu.uploadUniforms(from, loneView)
      } else if (members > 1) {
        gpu.uploadUniforms(from, arena.bytes.subarray(from, to), window)
      }
      members = 0
      loneView = undefined
    }
    // Task 227 — the ROLLING CURSOR drain: a command may carry SEVERAL
    // dirty slots (the shadow record + the main record of one frame). The
    // walk flattens (command, slot) pairs into the SAME merge discipline
    // (adjacent 256-aligned windows coalesce — the ring's slices are
    // contiguous by construction, so one command's dirty ring usually
    // lands as ONE merged upload).
    for (let di = 0; di < dirty.length; di++) {
      const command = dirty[di]!
      const slots = command.dirtySlots
      const offsets = command.sliceOffsets
      const ringCount = offsets.length
      const actualBytes = Math.min(command.uniformBytes ?? command.sliceBytes, command.sliceBytes)
      if (slots !== undefined && ringCount > 1) {
        // the ring path: every dirty slot is its own window
        for (let idx = 0; idx < ringCount; idx++) {
          if (slots[idx] !== 1) continue
          const offset = offsets[idx]!
          if (command.sliceViews === undefined) command.sliceViews = new Array(ringCount)
          if (command.sliceViews[idx] === undefined) {
            command.sliceViews[idx] = arena.bytes.subarray(offset, offset + actualBytes)
          }
          const view = command.sliceViews[idx]!
          slots[idx] = 0
          const w = Math.ceil(view.length / 256) * 256
          if (members > 0 && offset - to < 256) {
            if (w > window) window = w
            if (offset + view.length > to) to = offset + view.length
            members++
          } else {
            flushRun()
            from = offset
            to = offset + view.length
            window = w
            members = 1
            loneView = view
          }
        }
        command.uploadQueued = false
        command.needsUpload = false
        continue
      }
      // Upload — the actual uniform bytes (without the slice's trailing padding
      // up to dynamic-offset granularity): writeBuffer allows a multiple-of-4
      // size, the shader reads exactly as much as declared in the struct.
      // The subarray view is cached on the command (the slice window is
      // constant per command — no per-frame view allocation).
      if (command.sliceView === undefined) {
        command.sliceView = arena.bytes.subarray(command.sliceOffset, command.sliceOffset + actualBytes)
      }
      command.needsUpload = false
      command.uploadQueued = false
      if (slots !== undefined) slots.fill(0)
      const offset = command.sliceOffset
      const bytes = command.sliceView.length
      const w = Math.ceil(bytes / 256) * 256
      if (members > 0 && offset - to < 256) {
        if (w > window) window = w
        if (offset + bytes > to) to = offset + bytes
        members++
      } else {
        flushRun()
        from = offset
        to = offset + bytes
        window = w
        members = 1
        loneView = command.sliceView
      }
    }
    flushRun()
  }

  function beginPass(): void {
    gpu.beginPass(0)
  }

  function drawCommand(command: RichWgpuCommand | undefined, ringIndex: number, count: number, instances: number): void {
    if (command === undefined) return
    // Task 180/187 — an INDEXED command's run membership: it joins the
    // INDEXED run (its own state — the two runs never mix). On the
    // fast-path floor (no multiDrawIndexed) members 2..N still skip the
    // prologue: each is a bare drawIndexed over the bound index buffer
    // (the Task-180 memo holds the bind). Runs of one ride the classic
    // path verbatim; a mixed command sequence flushes at every boundary
    // anyway (different commands).
    const indexed = command.indices !== undefined
    let member0Pending = false
    let member0IndexedPending = false
    if (tierOn && count > 0 && instances > 0) {
      if (!indexed) {
        // Task 227 — the run absorbs same-command members ONLY at the same
        // ring index: a different slice carries DIFFERENT uniforms, and the
        // prologue-once discipline would draw member 2 with member 1's values.
        if (command === runCommand && ringIndex === runRing && runLen < MAX_BATCH) {
          if (multiFn !== undefined) {
            const b = runLen * 4
            runArgs[b] = count; runArgs[b + 1] = instances
            runLen++
            return
          }
          gpu.draw(count, instances)
          return
        }
        flushRunIndexed()
        flushRun()
        runCommand = command
        runRing = ringIndex
        runArgs[0] = count; runArgs[1] = instances
        if (multiFn !== undefined) {
          // the multi shape keeps member 0 PENDING (flushRun emits it —
          // alone it rides classic, with company it is one indirect call)
          runLen = 1
          member0Pending = true
        } else {
          // the fast-path floor: nothing pending — the run is runCommand
          // ONLY (the append detector); member 0 emits at the bottom like
          // the classic path
          runLen = 0
        }
        // fall through to the prologue ONCE — for the whole run
      } else {
        // the INDEXED run (Task 187)
        if (command === runIndexedCommand && ringIndex === runIndexedRing && runIndexedLen < MAX_BATCH) {
          if (multiIndexedFn !== undefined) {
            const b = runIndexedLen * 5
            runIndexedArgs[b] = count; runIndexedArgs[b + 1] = instances
            runIndexedLen++
            return
          }
          // the floor append: a bare drawIndexed (the index-buffer memo
          // holds from the run's prologue — the bind below is a no-op)
          gpu.drawIndexed(count, instances)
          return
        }
        flushRun()
        flushRunIndexed()
        runIndexedCommand = command
        runIndexedRing = ringIndex
        runIndexedArgs[0] = count; runIndexedArgs[1] = instances
        if (multiIndexedFn !== undefined) {
          // the multi shape: member 0 PENDING (flushRunIndexed emits it)
          runIndexedLen = 1
          member0IndexedPending = true
        } else {
          // the floor: nothing pending — member 0 emits at the bottom
          // (the classic bind+drawIndexed)
          runIndexedLen = 0
        }
        // fall through to the prologue ONCE — for the whole run
      }
    }
    else {
      // degenerate (count 0 / instances 0) or the tier is off — the run
      // must not absorb a draw whose classic behavior differs
      flushRunIndexed()
      flushRun()
    }
    if (!command.pipelineReady) {
      // M5 (Task 73): feed interleaving — rich slot {size, stride, offset};
      // tight attributes — a number (arrayStride = size*4, offset 0).
      // Task 75: step='instance' → pipeline stepMode; desc — blend/depth/
      // cull/primitive from GpuPipelineDesc (actually applied in buildPipeline).
      gpu.ensurePipeline(
        command.pipelineId,
        command.wgsl,
        command.attrOrder.map(a => a.stride !== undefined || a.step !== undefined
          ? { size: a.size, stride: a.stride, offset: a.offset ?? 0, step: a.step }
          : a.size),
        command.textureIds.length > 0,
        command.pipeline,
      )
      command.pipelineReady = true
    }
    gpu.usePipeline(command.pipelineId)
    // Task 227 — the ROLLING CURSOR bind: the dynamic offset lands on the
    // record's OWN slice (ring position 0 = the legacy fixed slice).
    gpu.bindUniforms((command.sliceOffsets[ringIndex] ?? command.sliceOffset))
    // Task 193 (theory A): the bit-discard storage bind — after the uniforms,
    // before the vertex buffers (a deterministic prologue position; the
    // facade's bind is pass-scoped memoized, a same-command run repeats skip
    // it by construction — the multi-draw tier's prologue-once discipline).
    const storageId = command.storageId
    if (storageId !== undefined) gpu.bindStorageBuffer(storageId)
    // Indexed loop — no closure allocation per draw. Task 131: an
    // attribute with bufferId binds the EXTERNAL GPU buffer (the GPGPU
    // pack's output — the instance records, zero per-frame CPU upload);
    // otherwise the data-keyed vertex buffer.
    const attrOrder = command.attrOrder
    for (let slot = 0; slot < attrOrder.length; slot++) {
      const attribute = attrOrder[slot]
      if (attribute.bufferId !== undefined) gpu.bindExternalVertexBuffer(slot, attribute.bufferId)
      else gpu.bindVertexBuffer(slot, attribute.data, attribute.size)
    }
    // Task 145: indexed walk (no iterator protocol per draw; JSC usually
    // inlines array for..of, but the indexed form is guaranteed).
    // Task 228p — the per-command texture memo (see realGPU's
    // bindCommandTextures): the command's static ids array rides the
    // facade's reference-compare memo — the per-draw bindTexture loop +
    // flush ring scan + key-string path collapse to two compares.
    gpu.bindCommandTextures(command.textureIds)
    // Task 180 — THE INDEX TIER: bind the static index pattern (data-keyed
    // cache, pass-scoped bind memo inside the facade) and draw indexed.
    // The tape's count IS the index count for an indexed command.
    // Task 187: a BATCHED member 0 skips the draw itself — it stays PENDING
    // in the indexed run (flushRunIndexed emits it; alone it rides the
    // classic call verbatim).
    const indices = command.indices
    if (indices !== undefined) {
      gpu.bindIndexBuffer(indices.data)
      if (!member0IndexedPending) gpu.drawIndexed(count, instances)
      return
    }
    if (!member0Pending) gpu.draw(count, instances)
  }

  return { run }
}

/** Internal command shape (the compiler writes these fields). */
interface RichWgpuCommand extends WgpuCommand {
  readonly pipelineId: number
  readonly wgsl: string
  readonly attrOrder: readonly { readonly data: Float32Array; readonly size: number; readonly stride?: number; readonly offset?: number; readonly step?: 'vertex' | 'instance'; readonly bufferId?: number }[]
  /** Task 180 — the static index array (undefined = the classic draw). */
  readonly indices?: { readonly data: Uint16Array | Uint32Array }
  /** Task 193 — the storage external buffer id (undefined = no group 2). */
  readonly storageId?: number
  readonly pipeline: GpuPipelineDesc
  readonly textureIds: readonly number[]
  readonly sliceOffset: number
  readonly sliceBytes: number
  /** Task 227 — the ROLLING CURSOR: one 256-aligned base per ring position
   *  (length = the compile context's drawRing; position 0 IS sliceOffset). */
  readonly sliceOffsets: readonly number[]
  /** Actual uniform bytes (upload without the slice's trailing padding). */
  readonly uniformBytes?: number
  /** Task 227 — the per-slot dirty flags (the upload drain walks them). */
  readonly dirtySlots?: Uint8Array
  /** Task 227 — the "already in the pending queue" flag (the drain clears). */
  uploadQueued?: boolean
  /** Cached view of the arena slice window (constant per command). */
  sliceView?: Uint8Array
  /** Task 227 — cached views per ring slot (lazily built, one per position). */
  sliceViews?: (Uint8Array | undefined)[]
  needsUpload: boolean
  pipelineReady: boolean
}

/** Task 228m — the drain's sort comparator at module scope: a closure was
 *  allocated per drain per frame (the sort itself is the Task-178 merged
 *  upload's stable order — untouched). */
function bySliceOffset(a: RichWgpuCommand, b: RichWgpuCommand): number {
  return a.sliceOffset - b.sliceOffset
}
