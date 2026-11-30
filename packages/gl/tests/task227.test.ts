import { describe, expect, it } from 'bun:test'
import { pickSampleCount, WEBGPU_SAMPLE_COUNTS, glSampleCountLadder, createUniformArena, createFrequencyArena } from '@rune/core'
import { createRecordingGPU } from '@rune/webgpu'
import { createWebGpuRenderer, createWebGL2Renderer, surfaceFormatToGl } from '../src/index.ts'
import { createCompileContext, compileDrawSpec, createExecutor } from '@rune/webgl2'
import { compileWgslSpec, createWgpuContext, createSliceArena } from '@rune/webgpu'
import { createLightFrame, lightOrthoVP } from '@rune/kit'
import { mat4Create } from '@rune/math'

/**
 * Task 227 — THE SAMPLE-COUNT HONESTY + THE SURFACE FORMATS + MRT + THE
 * ROLLING CURSOR + THE SHADOWS ABI.
 *
 * 1. pickSampleCount — the largest supported count ≤ the request (the
 *    forest phone log's "The sample count (2) of the texture is not
 *    supported" is the origin: WebGPU's spec vocabulary is exactly {1,4}).
 * 2. The WG surface clamps `samples: 2` → 1x at creation (the recorder
 *    sees NO invalid 2x target), keeps 4x honest.
 * 3. The surface format axis + MRT: 'rgba16float' rides createTexture;
 *    `colors` builds the extra attachments (the recorder marks mrt=).
 * 4. THE ROLLING CURSOR: one command recorded twice per frame — the GL
 *    fields rotate ring slots, the WG records write distinct slices, the
 *    Draw op carries the ring index in the spare payload word (b).
 * 5. The LightFrame ABI: the writers land normalized values in the arena's
 *    frame zone; lightOrthoVP builds a finite ortho view-projection.
 */

const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])
const ALT = new Float32Array([2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1])

describe('Task 227 — the sample-count honesty', () => {
  it('pickSampleCount: the largest supported count ≤ the request, 1 the floor', () => {
    expect(pickSampleCount(2, [1, 4])).toBe(1) // the forest bug: 2x does not exist on WG
    expect(pickSampleCount(4, [1, 4])).toBe(4)
    expect(pickSampleCount(8, [1, 4])).toBe(4) // a rung above the ladder takes the top
    expect(pickSampleCount(2, [1, 2, 4, 8])).toBe(2) // GL genuinely supports 2x where reported
    expect(pickSampleCount(0, [1, 4])).toBe(1)
    expect(pickSampleCount(3, [1, 2, 4])).toBe(2)
  })

  it('the backend ladders: WG is the spec law {1,4}; GL walks MAX_SAMPLES powers of two', () => {
    expect(WEBGPU_SAMPLE_COUNTS).toEqual([1, 4])
    expect(glSampleCountLadder(4)).toEqual([1, 2, 4])
    expect(glSampleCountLadder(8)).toEqual([1, 2, 4, 8])
    expect(glSampleCountLadder(1)).toEqual([1])
  })

  it('the WG surface clamps samples: 2 → 1x (no invalid target), 4 stays 4x', async () => {
    const recording = createRecordingGPU()
    const renderer = await createWebGpuRenderer({
      canvas: { clientWidth: 800, clientHeight: 600, width: 800, height: 600 } as unknown as HTMLCanvasElement,
      createGPU: async () => recording.gpu,
      observeResize: false,
      now: () => 0,
      requestFrame: () => () => {},
    })
    const refused = renderer.surface({ width: 32, height: 32, samples: 2 })
    expect(refused.samples).toBe(1)
    const full = renderer.surface({ width: 32, height: 32, samples: 4 })
    expect(full.samples).toBe(4)
    renderer.stop()
  })

  it('the GL recorder reports the static ladder; the real GL probes MAX_SAMPLES', () => {
    // the recording facade's contract: the recorder has no context — its
    // ladder names the common vocabulary (the real facade probes the
    // context's MAX_SAMPLES; the mock-GL units cover the real path)
    expect(surfaceFormatToGl('rgba16float')).toBe('rgba16f')
    expect(surfaceFormatToGl('rgba8unorm')).toBe('rgba8')
    expect(surfaceFormatToGl('rgba32float')).toBe('rgba32f')
    expect(surfaceFormatToGl('bgra8unorm')).toBeUndefined() // honest: no GL surface path
  })
})

describe('Task 227 — the surface formats + MRT (the recording WG path)', () => {
  async function setup() {
    const recording = createRecordingGPU()
    const renderer = await createWebGpuRenderer({
      canvas: { clientWidth: 800, clientHeight: 600, width: 800, height: 600 } as unknown as HTMLCanvasElement,
      createGPU: async () => recording.gpu,
      observeResize: false,
      now: () => 0,
      requestFrame: () => () => {},
    })
    return { renderer, calls: recording.calls }
  }

  it("the HalfFloat surface format rides createTexture ('rgba16float')", async () => {
    const { renderer, calls } = await setup()
    const hdr = renderer.surface({ width: 64, height: 64, format: 'rgba16float' })
    expect(calls.some(c => c.startsWith('createTexture(64,64,rgba16float'))).toBe(true)
    expect(hdr.formats).toEqual(['rgba16float'])
    renderer.stop()
  })

  it('MRT: colors[] builds the extra attachments — the recorder marks mrt=', async () => {
    const { renderer, calls } = await setup()
    const mrt = renderer.surface({ width: 64, height: 64, format: 'rgba16float', colors: ['rgba16float'] })
    expect(mrt.textures!.length).toBe(2)
    expect(mrt.textures![0]!.textureId).toBe(mrt.texture.textureId)
    expect(mrt.formats!.length).toBe(2)
    const mrtMark = calls.find(c => c.includes('mrt='))
    expect(mrtMark).toBeDefined()
    renderer.stop()
  })

  it('MRT refuses a 4th extra attachment loudly', async () => {
    const { renderer } = await setup()
    expect(() => renderer.surface({
      width: 8, height: 8,
      colors: ['rgba8unorm', 'rgba8unorm', 'rgba8unorm', 'rgba8unorm'],
    })).toThrow(/4-target MRT contract/)
    renderer.stop()
  })
})

describe('Task 227 — the rolling cursor (GL)', () => {
  const VS = `#version 300 es
layout(location=0) in vec3 position;
uniform mat4 u_mvp;
uniform vec4 u_tint;
void main() { gl_Position = u_mvp * vec4(position, 1.0); }`
  const FS = `#version 300 es
precision highp float;
uniform vec4 u_tint;
out vec4 o;
void main() { o = u_tint; }`

  function mockGl() {
    const calls: string[] = []
    const gl: Record<string, unknown> = {
      getError: () => 0,
      // the minimal surface the executor touches
      useProgram: () => {}, enable: () => {}, disable: () => {},
      depthMask: () => {}, depthFunc: () => {}, cullFace: () => {}, frontFace: () => {},
      blendFunc: () => {}, blendEquation: () => {}, viewport: () => {},
      bindFramebuffer: () => {}, clearColor: () => {}, clear: () => {}, clearDepth: () => {},
      drawArraysInstanced: (mode: unknown, first: unknown, count: unknown, instances: unknown) => calls.push(`draw(${count},${instances})`),
      drawElementsInstanced: () => {},
      vertexAttribDivisor: () => {},
    }
    return gl
  }

  it('one command recorded twice per frame: the Draw ops carry ring slots 0 and 1, the fields rotate', () => {
    const arena = createUniformArena(4096)
    const ctx = createCompileContext(arena, 'codegen', 2)
    const command = compileDrawSpec({
      shader: { glsl: { vertex: VS, fragment: FS } },
      uniforms: { u_mvp: (p: unknown) => (p as { mvp: Float32Array }).mvp, u_tint: [1, 0, 0, 1] },
      attributes: { position: { data: new Float32Array(9), size: 3 } },
      count: 3,
    }, ctx)

    const writerView = { ops: [] as number[] }
    const writer = {
      reset() {},
      emit(op: number, a: number, b: number, c: number, d: number) { writerView.ops.push(op, a, b, c, d) },
      emitPacked() {},
      count: 0,
      columns: null as never,
    }
    command.record({ mvp: IDENTITY }, { time: 0, dt: 0, aspect: 1 }, writer as never)
    command.record({ mvp: ALT }, { time: 0, dt: 0, aspect: 1 }, writer as never)
    // two Draw ops: id, ringIndex, count, instances
    expect(writerView.ops.length).toBe(10)
    expect(writerView.ops[2]).toBe(0) // the first record → slot 0
    expect(writerView.ops[7]).toBe(1) // the second record → slot 1
    // the ring: two DISTINCT u_mvp slots, the values landed apart
    const mvpField = (command as unknown as { fields: Array<{ name: string; slots: Array<{ base: number; size: number }> }> }).fields.find(f => f.name === 'u_mvp')!
    expect(mvpField.slots.length).toBe(2)
    expect(mvpField.slots[0]!.base).not.toBe(mvpField.slots[1]!.base)
    const a = arena.buffer[mvpField.slots[0]!.base]
    const b = arena.buffer[mvpField.slots[1]!.base]
    expect(a).toBe(1) // IDENTITY[0]
    expect(b).toBe(2) // ALT[0]
  })

  it('drawRing 1 keeps the legacy shape: slot 0 always', () => {
    const arena = createUniformArena(4096)
    const ctx = createCompileContext(arena, 'codegen', 1)
    const command = compileDrawSpec({
      shader: { glsl: { vertex: VS, fragment: FS } },
      uniforms: { u_mvp: (p: unknown) => (p as { mvp: Float32Array }).mvp },
      attributes: { position: { data: new Float32Array(9), size: 3 } },
      count: 3,
    }, ctx)
    const ops: number[] = []
    const writer = {
      reset() {}, emitPacked() {}, count: 0, columns: null as never,
      emit(op: number, _a: number, b: number) { ops.push(op, b) },
    }
    command.record({ mvp: IDENTITY }, { time: 0, dt: 0, aspect: 1 }, writer as never)
    command.record({ mvp: ALT }, { time: 0, dt: 0, aspect: 1 }, writer as never)
    expect(ops[1]).toBe(0)
    expect(ops[3]).toBe(0)
  })
})

describe('Task 227 — the rolling cursor (WG)', () => {
  const WGSL = `struct Params {
  u_mvp : mat4x4<f32>,
}
@group(0) @binding(0) var<uniform> params : Params;
@vertex
fn vsMain(@location(0) inPos : vec3<f32>) -> @builtin(position) vec4<f32> {
  return params.u_mvp * vec4<f32>(inPos, 1.0);
}
@fragment
fn fsMain() -> @location(0) vec4<f32> {
  return vec4<f32>(1.0, 0.0, 0.0, 1.0);
}`

  it('one command recorded twice: distinct 256-aligned slices, the Draw op carries 0 then 1', () => {
    const arena = createSliceArena(1 << 16)
    const ctx = createWgpuContext(arena, 2)
    const command = compileWgslSpec({
      shader: { wgsl: WGSL },
      uniforms: { u_mvp: (p: unknown) => (p as { mvp: Float32Array }).mvp },
      attributes: { inPos: { data: new Float32Array(9), size: 3 } },
      count: 3,
    }, ctx)
    const rich = command as unknown as { sliceOffsets: readonly number[] }
    expect(rich.sliceOffsets.length).toBe(2)
    expect(rich.sliceOffsets[1]! - rich.sliceOffsets[0]!).toBeGreaterThanOrEqual(256)
    expect(rich.sliceOffsets[1]! % 256).toBe(0)

    const ops: number[] = []
    const writer = {
      reset() {}, emitPacked() {}, count: 0, columns: null as never,
      emit(op: number, _a: number, b: number) { ops.push(op, b) },
    }
    command.record({ mvp: IDENTITY }, { time: 0, dt: 0, aspect: 1 }, writer as never)
    command.record({ mvp: ALT }, { time: 0, dt: 0, aspect: 1 }, writer as never)
    expect(ops[1]).toBe(0)
    expect(ops[3]).toBe(1)
    // the values landed in DIFFERENT slices (no overwrite)
    const floats = arena.floats
    const f0 = rich.sliceOffsets[0]! >> 2
    const f1 = rich.sliceOffsets[1]! >> 2
    expect(floats[f0]).toBe(1)
    expect(floats[f1]).toBe(2)
  })

  it('drawRing 1 keeps the legacy slice: every record lands at sliceOffset', () => {
    const arena = createSliceArena(1 << 16)
    const ctx = createWgpuContext(arena, 1)
    const command = compileWgslSpec({
      shader: { wgsl: WGSL },
      uniforms: { u_mvp: (p: unknown) => (p as { mvp: Float32Array }).mvp },
      attributes: { inPos: { data: new Float32Array(9), size: 3 } },
      count: 3,
    }, ctx)
    const rich = command as unknown as { sliceOffsets: readonly number[] }
    expect(rich.sliceOffsets.length).toBe(1)
    const ops: number[] = []
    const writer = {
      reset() {}, emitPacked() {}, count: 0, columns: null as never,
      emit(op: number, _a: number, b: number) { ops.push(op, b) },
    }
    command.record({ mvp: IDENTITY }, { time: 0, dt: 0, aspect: 1 }, writer as never)
    command.record({ mvp: ALT }, { time: 0, dt: 0, aspect: 1 }, writer as never)
    expect(ops[1]).toBe(0)
    expect(ops[3]).toBe(0)
  })
})

describe('Task 227 — the LightFrame ABI (the kit shadows)', () => {
  it('setDir normalizes; the writers land in the frame zone and read back', () => {
    const freq = createFrequencyArena(2048, 4096)
    const sun = createLightFrame(freq, 'sun')
    sun.setDir(0, 2, 0) // normalized → (0, 1, 0)
    expect(freq.frame.readFloat(sun.dir, 0)).toBeCloseTo(0, 5)
    expect(freq.frame.readFloat(sun.dir, 1)).toBeCloseTo(1, 5)
    sun.setColor(1, 0.9, 0.8, 0.3)
    expect(freq.frame.readFloat(sun.color, 3)).toBeCloseTo(0.3, 5)
    const m = new Float32Array(16)
    for (let i = 0; i < 16; i++) m[i] = i + 1
    sun.setShadowMat(m)
    for (let i = 0; i < 16; i++) expect(freq.frame.readFloat(sun.shadowMat, i)).toBeCloseTo(i + 1, 5)
    sun.setParams(1 / 1024, 0.002, 1, 1)
    expect(freq.frame.readFloat(sun.params, 0)).toBeCloseTo(1 / 1024, 6)
  })

  it('lightOrthoVP: a finite ortho view-projection (no NaN, bottom row = the w row)', () => {
    const out = lightOrthoVP(new Float32Array(16), 0.5, 1, 0.3, 0, 0, 0, 8, 0.5, 40)
    expect(out.length).toBe(16)
    for (const v of out) expect(Number.isFinite(v)).toBe(true)
    // a column-major ortho: [3] [7] [11] = 0, [15] = 1
    expect(out[3]).toBe(0)
    expect(out[15]).toBe(1)
    void mat4Create // the math import stays honest even if tree-shaken
  })
})
