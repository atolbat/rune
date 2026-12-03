/**
 * Task 228d — THE ARRAY VIEW-DIMENSION LAW (the demo/shadows field storm).
 *
 * Task 228c taught buildPipeline to put viewDimension '2d-array' on the
 * WGSL-declared texture_2d_array bindings, but flushTextureBindGroup built
 * the BIND GROUP's own layout with the '2d' default — the first bind of an
 * array texture's sampling view failed CreateBindGroup validation:
 *
 *   "Dimension (TextureViewDimension::e2DArray) of [TextureView …]
 *    doesn't match the expected dimension (TextureViewDimension::e2D)"
 *
 * — every tech, WebGPU only. The recordingGPU mock never reaches the real
 * flush (the facade vocabulary stops at bindTexture/draw), so this test
 * drives the REAL createRealGPU against a descriptor-recording device mock
 * (the unfilterableBind pattern) and pins the exact Dawn validation: the
 * bound view's dimension must equal the bind-group layout's viewDimension.
 */

import { afterEach, describe, expect, it } from 'bun:test'
import { createRealGPU } from '../src/realGPU.ts'

/** The demo/shadows basic-tech shape: one array binding, f32 map. */
const WGSL_ARRAY_1 = `
@group(0) @binding(0) var<uniform> params : vec4<f32>;
@group(1) @binding(0) var s0samp : sampler;
@group(1) @binding(1) var t_s0 : texture_2d_array<f32>;
struct VSOut { @builtin(position) pos : vec4<f32>, @location(0) uv : vec2<f32> }
@vertex fn vsMain(@location(0) p : vec2<f32>, @location(1) uv : vec2<f32>) -> VSOut {
  var o : VSOut; o.uv = uv; o.pos = vec4<f32>(p, 0.0, 1.0); return o;
}
@fragment fn fsMain(in : VSOut) -> @location(0) vec4<f32> {
  return textureSampleLevel(t_s0, s0samp, in.uv, 0, 0.0);
}`

/** The CSM shape: TWO array bindings (the cascade map + the VSM chain). */
const WGSL_ARRAY_2 = WGSL_ARRAY_1.replace(
  '@group(1) @binding(1) var t_s0 : texture_2d_array<f32>;',
  '@group(1) @binding(1) var t_s0 : texture_2d_array<f32>;\n@group(1) @binding(2) var t_vsm : texture_2d_array<f32>;',
).replace(
  'textureSampleLevel(t_s0, s0samp, in.uv, 0, 0.0)',
  'textureSampleLevel(t_s0, s0samp, in.uv, 0, 0.0) + textureSampleLevel(t_vsm, s0samp, in.uv, 0, 0.0)',
)

/** The plain 2D shape — the law must NOT leak onto texture_2d bindings. */
const WGSL_PLAIN = WGSL_ARRAY_1.replace('texture_2d_array<f32>', 'texture_2d<f32>')

interface RecordedView { viewId: number; __dimension: string }
interface LayoutEntry { binding: number; texture?: { sampleType?: string; viewDimension?: string }; sampler?: { type?: string } }

function installMockGpu(deviceFeatures: string[]): {
  calls: {
    bindGroups: Array<{ layout: { entries: LayoutEntry[] }; entries: Array<{ binding: number; resource: unknown }> }>
    pipelineLayouts: Array<{ bindGroupLayouts: Array<{ entries: LayoutEntry[] }> }>
  }
  cleanup: () => void
} {
  let nextId = 1
  const id = (): number => nextId++

  const device = {
    features: new Set(deviceFeatures),
    limits: {},
    lost: new Promise(() => {}),
    addEventListener: () => {},
    createTexture: () => ({
      createView: (viewDesc?: { dimension?: string }): RecordedView =>
        ({ viewId: id(), __dimension: viewDesc?.dimension ?? '2d' }),
      destroy: () => {},
    }),
    createSampler: () => ({ samplerId: id() }),
    createBindGroupLayout: (desc: { entries: LayoutEntry[] }) => ({ bglId: id(), ...desc }),
    createBindGroup: (desc: { layout: { entries: LayoutEntry[] }; entries: Array<{ binding: number; resource: unknown }> }) => {
      void desc
      return desc
    },
    createShaderModule: () => ({ getCompilationInfo: async () => ({ messages: [] }) }),
    createPipelineLayout: (desc: { bindGroupLayouts: Array<{ entries: LayoutEntry[] }> }) => desc,
    createRenderPipeline: (desc: { layout: unknown }) => ({ pipelineId: id(), ...desc }),
    createCommandEncoder: () => ({
      beginRenderPass: () => ({
        setPipeline: () => {},
        setBindGroup: () => {},
        setVertexBuffer: () => {},
        draw: () => {},
        end: () => {},
        writeTimestamp: () => {},
      }),
      finish: () => ({}),
      resolveQuerySet: () => {},
      copyBufferToBuffer: () => {},
    }),
    queue: {
      writeTexture: () => {},
      writeBuffer: () => {},
      copyExternalImageToTexture: () => {},
      submit: () => {},
    },
  }
  const adapter = {
    features: new Set([...deviceFeatures, 'timestamp-query']),
    limits: {},
    requestDevice: async () => device,
  }
  const gpuMock = {
    requestAdapter: async () => adapter,
    getPreferredCanvasFormat: () => 'bgra8unorm',
  }
  const canvas = {
    width: 800,
    height: 600,
    getContext: (type: string) =>
      type === 'webgpu'
        ? { configure: () => {}, getCurrentTexture: () => ({ createView: () => ({ canvasViewId: id() }) }) }
        : null,
  }
  const nav = navigator as unknown as { gpu?: unknown }
  const prevGpu = nav.gpu
  ;(navigator as unknown as { gpu: unknown }).gpu = gpuMock
  const g = globalThis as Record<string, unknown>
  const prevGlobals = {
    GPUTextureUsage: g.GPUTextureUsage,
    GPUShaderStage: g.GPUShaderStage,
    GPUBufferUsage: g.GPUBufferUsage,
  }
  g.GPUTextureUsage = { TEXTURE_BINDING: 0x4, COPY_DST: 0x8, RENDER_ATTACHMENT: 0x10 }
  g.GPUShaderStage = { VERTEX: 0x1, FRAGMENT: 0x2 }
  g.GPUBufferUsage = { UNIFORM: 0x40, COPY_DST: 0x8, VERTEX: 0x20 }

  // The bind groups the flush actually created (createBindGroup returns the
  // descriptor itself in this mock — captured here for the assertions).
  const calls: { bindGroups: Array<{ layout: { entries: LayoutEntry[] }; entries: Array<{ binding: number; resource: unknown }> }>; pipelineLayouts: Array<{ bindGroupLayouts: Array<{ entries: LayoutEntry[] }> }> } = {
    bindGroups: [],
    pipelineLayouts: [],
  }
  const realCreateBindGroup = device.createBindGroup
  device.createBindGroup = (desc: { layout: { entries: LayoutEntry[] }; entries: Array<{ binding: number; resource: unknown }> }) => {
    const group = realCreateBindGroup(desc)
    calls.bindGroups.push(group)
    return group
  }
  const realCreatePipelineLayout = device.createPipelineLayout
  device.createPipelineLayout = (desc: { bindGroupLayouts: Array<{ entries: LayoutEntry[] }> }) => {
    const pl = realCreatePipelineLayout(desc)
    calls.pipelineLayouts.push(pl)
    return pl
  }

  return {
    calls,
    cleanup: () => {
      ;(navigator as unknown as { gpu: unknown }).gpu = prevGpu
      for (const [k, v] of Object.entries(prevGlobals)) {
        if (v === undefined) delete g[k]
        else g[k] = v
      }
    },
  }
}

/** THE DAWN LAW, locally enforced: every texture entry's resource dimension
 *  must equal its layout entry's viewDimension ('2d' when absent). Throws
 *  with the field storm's message shape when violated. */
function assertDimensionAgreement(
  bg: { layout: { entries: LayoutEntry[] }; entries: Array<{ binding: number; resource: unknown }> },
): void {
  for (const entry of bg.entries) {
    const view = entry.resource as Partial<RecordedView> | undefined
    if (view === null || typeof view !== 'object' || view.__dimension === undefined) continue
    const layoutEntry = bg.layout.entries.find(e => e.binding === entry.binding)
    const expected = (layoutEntry?.texture?.viewDimension ?? '2d') as string
    if (view.__dimension !== expected) {
      throw new Error(
        `Dimension (${view.__dimension}) of [TextureView] doesn't match the expected dimension (${expected}) at binding ${entry.binding}`,
      )
    }
  }
}

/** The texture entry's viewDimension in a layout (undefined = the '2d' default). */
function viewDimensionOf(layout: { entries: LayoutEntry[] }, binding: number): string | undefined {
  return layout.entries.find(e => e.binding === binding)?.texture?.viewDimension
}

describe('Task 228d — the array view-dimension law (the field storm pin)', () => {
  const cleanups: Array<() => void> = []
  afterEach(() => { for (const c of cleanups.splice(0)) c() })

  it('THE FIELD STORM: a texture_2d_array binding + an array texture → the bind group layout carries 2d-array and the views agree', async () => {
    const { calls, cleanup } = installMockGpu([])
    cleanups.push(cleanup)
    const gpu = await createRealGPU({ width: 8, height: 8, getContext: (t: string) => (t === 'webgpu' ? { configure: () => {}, getCurrentTexture: () => ({ createView: () => ({ canvasViewId: 999 }) }) } : null) } as never)
    gpu.configure(800, 600)
    // The basic tech's exact shape: a 1-layer rgba32float array (×4 — the CSM
    // twin — is the same law with more layers; the ×1 case failed too).
    const arrTex = gpu.createTexture(1024, 1024, 'rgba32float', { layers: 1 })
    gpu.ensurePipeline(11, WGSL_ARRAY_1, [2, 2], true)
    gpu.beginPass(0)
    gpu.usePipeline(11)
    gpu.bindTexture(arrTex)
    gpu.draw(3, 1)
    // The flush created the bind group — enforce the Dawn validation on it.
    expect(calls.bindGroups.length).toBeGreaterThan(0)
    const bg = calls.bindGroups[calls.bindGroups.length - 1]!
    expect(() => assertDimensionAgreement(bg)).not.toThrow()
    // The teeth: the layout entry carries '2d-array' explicitly.
    expect(viewDimensionOf(bg.layout, 1)).toBe('2d-array')
    // Pipeline compatibility: the pipeline's own group-1 layout agrees.
    const arrayPl = calls.pipelineLayouts.find(pl => viewDimensionOf(pl.bindGroupLayouts[1] ?? { entries: [] }, 1) === '2d-array')
    expect(arrayPl).toBeDefined()
    expect(viewDimensionOf(arrayPl!.bindGroupLayouts[1]!, 1)).toBe(viewDimensionOf(bg.layout, 1))
  })

  it('THE CSM SHAPE: two array bindings (t_s0 + t_vsm) → BOTH entries 2d-array, the ×4 array binds once', async () => {
    const { calls, cleanup } = installMockGpu([])
    cleanups.push(cleanup)
    const gpu = await createRealGPU({ width: 8, height: 8, getContext: (t: string) => (t === 'webgpu' ? { configure: () => {}, getCurrentTexture: () => ({ createView: () => ({ canvasViewId: 999 }) }) } : null) } as never)
    gpu.configure(800, 600)
    const cascades = gpu.createTexture(1024, 1024, 'rgba32float', { layers: 4 })
    const vsmDummy = gpu.createTexture(1, 1, 'rgba32float', { layers: 1 })
    gpu.ensurePipeline(12, WGSL_ARRAY_2, [2, 2], true)
    gpu.beginPass(0)
    gpu.usePipeline(12)
    gpu.bindTexture(cascades)
    gpu.bindTexture(vsmDummy)
    gpu.draw(3, 1)
    const bg = calls.bindGroups[calls.bindGroups.length - 1]!
    expect(() => assertDimensionAgreement(bg)).not.toThrow()
    expect(viewDimensionOf(bg.layout, 1)).toBe('2d-array')
    expect(viewDimensionOf(bg.layout, 2)).toBe('2d-array')
    expect(bg.entries.map(e => e.binding)).toEqual([0, 1, 2])
  })

  it('THE 2D LAW: a plain texture_2d binding keeps the default (no viewDimension) — the fix does not leak', async () => {
    const { calls, cleanup } = installMockGpu([])
    cleanups.push(cleanup)
    const gpu = await createRealGPU({ width: 8, height: 8, getContext: (t: string) => (t === 'webgpu' ? { configure: () => {}, getCurrentTexture: () => ({ createView: () => ({ canvasViewId: 999 }) }) } : null) } as never)
    gpu.configure(800, 600)
    const tex = gpu.createTexture(256, 256, 'rgba16float')
    gpu.ensurePipeline(13, WGSL_PLAIN, [2, 2], true)
    gpu.beginPass(0)
    gpu.usePipeline(13)
    gpu.bindTexture(tex)
    gpu.draw(3, 1)
    const bg = calls.bindGroups[calls.bindGroups.length - 1]!
    expect(() => assertDimensionAgreement(bg)).not.toThrow()
    expect(viewDimensionOf(bg.layout, 1)).toBeUndefined()
  })

  it('THE STORM REPLAY (pre-fix behavior): the local Dawn law rejects the broken layout', () => {
    // The teeth for the teeth: a bind group whose layout says '2d' against a
    // '2d-array' view must THROW — exactly what every demo/shadows tech did.
    const broken = {
      layout: { entries: [{ binding: 1, texture: { sampleType: 'unfilterable-float' } }] },
      entries: [{ binding: 1, resource: { viewId: 1, __dimension: '2d-array' } }],
    }
    expect(() => assertDimensionAgreement(broken)).toThrow(/expected dimension \(2d\)/)
  })
})
