import { describe, expect, it } from 'bun:test'
import { createWebGpuRenderer } from '../src/index.ts'
import { createRecordingGPU } from '@rune/webgpu'

/**
 * REGRESSION (the "dark canvas after a tape transition" incident):
 * renderer.step must open the pass BEFORE draw calls — previously callbacks
 * called the facade directly with the pass closed (silent no-ops → an empty frame).
 * The path is checked on the recorder facade: the full frame call order.
 */

const WGSL = `struct Params {
  u_mvp : mat4x4<f32>,
  u_tint : vec4<f32>,
}
@group(0) @binding(0) var<uniform> params : Params;

@vertex
fn vsMain(@location(0) inPos : vec3<f32>) -> @builtin(position) vec4<f32> {
  return params.u_mvp * vec4<f32>(inPos, 1.0);
}

@fragment
fn fsMain() -> @location(0) vec4<f32> {
  return params.u_tint;
}`

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

function fakeCanvas(): HTMLCanvasElement {
  return { clientWidth: 800, clientHeight: 600, width: 800, height: 600 } as unknown as HTMLCanvasElement
}

describe('webgpuRenderer tape path', () => {
  it('REGRESSION: a full frame — the pass is open BEFORE draw, the correct call order', async () => {
    const { gpu, calls } = createRecordingGPU()
    const renderer = await createWebGpuRenderer({
      canvas: fakeCanvas(),
      createGPU: async () => gpu,
      observeResize: false,
      now: () => 0,
      requestFrame: () => () => {},
    })

    const command = renderer.command({
      shader: { wgsl: WGSL },
      uniforms: { u_mvp: () => IDENTITY, u_tint: [1, 0.5, 0.25, 1] },
      count: 3,
    })
    renderer.frame((_ctx, record) => record(command))
    renderer.step(16)

    // Frame order: uniform upload → pass → pipeline → slice → draw → end → submit
    const uploadAt = calls.findIndex(call => call.startsWith('uploadUniforms(0,'))
    const beginAt = calls.indexOf('beginPass(0)')
    const drawAt = calls.findIndex(call => call.startsWith('draw(3,1)'))
    const endAt = calls.indexOf('endPass')
    expect(uploadAt).toBeGreaterThanOrEqual(0)
    expect(beginAt).toBeGreaterThan(uploadAt) // upload BEFORE the pass opens
    expect(drawAt).toBeGreaterThan(beginAt)   // draw strictly AFTER the pass opens
    expect(endAt).toBeGreaterThan(drawAt)
    expect(calls[calls.length - 1]).toBe('submit')
    renderer.stop()
  })

  it('a second frame without changes: the uniform upload is not repeated', async () => {
    const { gpu, calls } = createRecordingGPU()
    const renderer = await createWebGpuRenderer({
      canvas: fakeCanvas(),
      createGPU: async () => gpu,
      observeResize: false,
      now: () => 0,
      requestFrame: () => () => {},
    })
    const command = renderer.command({
      shader: { wgsl: WGSL },
      uniforms: { u_mvp: () => IDENTITY, u_tint: [1, 0.5, 0.25, 1] },
      count: 3,
    })
    renderer.frame((_ctx, record) => record(command))
    renderer.step(16)
    const uploadsAfterFirst = calls.filter(call => call.startsWith('uploadUniforms(')).length
    renderer.step(32)
    const uploadsAfterSecond = calls.filter(call => call.startsWith('uploadUniforms(')).length
    expect(uploadsAfterFirst).toBe(1)
    expect(uploadsAfterSecond).toBe(uploadsAfterFirst) // value-compare: clean
    renderer.stop()
  })

  // ── Task 116: the `clear` option reaches the WebGPU facade ──────────────

  it('REGRESSION: options.clear is forwarded — setCanvasClearColor lands on the facade after configure', async () => {
    const { gpu, calls } = createRecordingGPU()
    const renderer = await createWebGpuRenderer({
      canvas: fakeCanvas(),
      clear: { color: [0.015, 0.02, 0.035, 1], depth: 1 },
      createGPU: async () => gpu,
      observeResize: false,
      now: () => 0,
      requestFrame: () => () => {},
    })
    // Before Task 116 WebGpuRendererOptions had no `clear` field at all: the
    // option was silently dropped and the canvas cleared to a hardcoded
    // {0.07, 0.08, 0.11} — a ~4.5× lighter background than the WebGL2 path.
    expect(calls).toContain('setCanvasClearColor(0.015,0.02,0.035,1,d=1)')
    const setAt = calls.indexOf('setCanvasClearColor(0.015,0.02,0.035,1,d=1)')
    const configureAt = calls.findIndex(call => call.startsWith('configure('))
    expect(setAt).toBeGreaterThan(configureAt) // after configure: context first, then the clear policy
    renderer.stop()
  })

  it('no options.clear — the facade gets the DEFAULT_CLEAR (the GL facade numbers)', async () => {
    const { gpu, calls } = createRecordingGPU()
    const renderer = await createWebGpuRenderer({
      canvas: fakeCanvas(),
      createGPU: async () => gpu,
      observeResize: false,
      now: () => 0,
      requestFrame: () => () => {},
    })
    expect(calls).toContain('setCanvasClearColor(0.07,0.08,0.11,1,d=1)')
    renderer.stop()
  })

  // Task 228m — the WG twin of the GL leg's 228l contract tests
  it('Task 228m — the stable-ref contract: a repeated reference skips the walk and the upload', async () => {
    const { gpu, calls } = createRecordingGPU()
    const renderer = await createWebGpuRenderer({
      canvas: fakeCanvas(),
      createGPU: async () => gpu,
      observeResize: false,
      now: () => 0,
      requestFrame: () => () => {},
    })
    const view = new Float32Array(16)
    view[0] = 2
    const command = renderer.command({
      shader: { wgsl: WGSL },
      uniforms: { u_mvp: () => view, u_tint: [1, 0.5, 0.25, 1] },
      stableUniforms: ['u_mvp'],
      count: 3,
    })
    renderer.frame((_ctx, record) => record(command))
    renderer.step(16) // settles: uploads
    const afterFirst = calls.filter(c => c.startsWith('uploadUniforms')).length
    expect(afterFirst).toBeGreaterThan(0)
    renderer.frame((_ctx, record) => record(command))
    renderer.step(16) // the SAME reference → no walk, no write, no upload
    expect(calls.filter(c => c.startsWith('uploadUniforms')).length).toBe(afterFirst)
    renderer.stop()
  })

  it('Task 228m — a reference change re-scans and re-uploads (A/B flips always differ)', async () => {
    const { gpu, calls } = createRecordingGPU()
    const renderer = await createWebGpuRenderer({
      canvas: fakeCanvas(),
      createGPU: async () => gpu,
      observeResize: false,
      now: () => 0,
      requestFrame: () => () => {},
    })
    const a = new Float32Array(16); a[0] = 1
    const b = new Float32Array(16); b[0] = 2
    let current = a
    const command = renderer.command({
      shader: { wgsl: WGSL },
      uniforms: { u_mvp: () => current, u_tint: [1, 0.5, 0.25, 1] },
      stableUniforms: ['u_mvp'],
      count: 3,
    })
    const step = (): void => {
      renderer.frame((_ctx, record) => record(command))
      renderer.step(16)
    }
    step() // uploads a
    step() // skips (a === the slice's previous reference)
    current = b
    step() // the flip: a full walk + an upload of b
    const mvpUploads = calls.filter(c => c.startsWith('uploadUniforms')).length
    expect(mvpUploads).toBe(2) // the two settled uploads — the skipped middle frame added nothing
    renderer.stop()
  })

  it('Task 228m — the frozen contract: the resolver call itself drops after the slice settles', async () => {
    const { gpu, calls } = createRecordingGPU()
    const renderer = await createWebGpuRenderer({
      canvas: fakeCanvas(),
      createGPU: async () => gpu,
      observeResize: false,
      now: () => 0,
      requestFrame: () => () => {},
    })
    const a = new Float32Array(16); a[0] = 1
    const b = new Float32Array(16); b[0] = 2
    let current = a
    const command = renderer.command({
      shader: { wgsl: WGSL },
      uniforms: { u_mvp: () => current, u_tint: [1, 0.5, 0.25, 1] },
      frozenUniforms: ['u_mvp'],
      count: 3,
    })
    const step = (): void => {
      renderer.frame((_ctx, record) => record(command))
      renderer.step(16)
    }
    step() // settles: uploads a
    step() // the frozen skip: no call, no write, no upload
    current = b
    step() // THE DOCUMENTED TRADE: the frozen slice never re-reads
    const mvpUploads = calls.filter(c => c.startsWith('uploadUniforms')).length
    expect(mvpUploads).toBe(1)
    renderer.stop()
  })
})
