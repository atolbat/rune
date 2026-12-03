/**
 * Task 228e — THE IDLE TOTAL SKIP (the render-on-demand present):
 * a frame whose callbacks record NOTHING is presented by NOTHING —
 * the executor does not run (no BeginPass clear, no draws, no submit)
 * and the canvas keeps its last composited image. The skipped present
 * would have been bit-identical (the compose is a pure function of the
 * untouched HDR). Plus ctx.resized — true on exactly the frame whose
 * callbacks run after a resize() re-derived the backing store (a buffer
 * reset kills the composited image; the app must redraw that frame).
 *
 * Driven through the injected recording facades + a manual rAF, so the
 * REAL step()/stepFrame() path (tape, executor, stats) runs end to end.
 */

import { describe, expect, it } from 'bun:test'
import { createWebGL2Renderer, createWebGpuRenderer } from '../src/index.ts'
import { createRecordingGL } from '@rune/webgl2'
import { createRecordingGPU } from '@rune/webgpu'

function fakeCanvas(): HTMLCanvasElement {
  return { clientWidth: 800, clientHeight: 600, width: 800, height: 600 } as unknown as HTMLCanvasElement
}

const DUAL = {
  id: 'tri',
  shader: {
    glsl: { vertex: '#version 300 es\nin vec2 a_pos;\nvoid main(){gl_Position=vec4(a_pos,0.,1.);}', fragment: '#version 300 es\nprecision highp float;\nout vec4 o;\nvoid main(){o=vec4(1.);}' },
    wgsl: '@vertex fn v(@location(0) p:vec2<f32>)->@builtin(position) vec4<f32>{return vec4<f32>(p,0.,1.)}@fragment fn f(@location(0) p:vec2<f32>)->@location(0) vec4<f32>{return vec4<f32>(1.)}',
  },
  attributes: { a_pos: { data: new Float32Array([0, 0, 1, 0, 0, 1]), size: 2 } },
  count: 3,
}

/** A manual rAF: tick(ts) fires exactly one frame (the facade re-schedules
 *  inside the callback, so the next tick fires the next frame). */
function manualFrames() {
  let scheduled: ((ts: number) => void) | null = null
  const requestFrame = (c: (ts: number) => void) => {
    scheduled = c
    return () => { if (scheduled === c) scheduled = null }
  }
  return {
    requestFrame,
    tick(ts: number) {
      const c = scheduled
      scheduled = null
      c?.(ts)
    },
  }
}

/** The GL calls that mean "the canvas was touched this frame". */
const glPresentCall = (c: string) => c.startsWith('bindTarget') || c.startsWith('clear(') || c.startsWith('drawArrays')
/** The WG calls that mean "the canvas was touched/submitted this frame". */
const wgPresentCall = (c: string) => c.startsWith('beginPass') || c.startsWith('draw') || c.startsWith('submit')

/** Record ONLY on the first frame (a stable per-frame counter — ctx.time
 *  is clock-dependent and must not gate the test). */
function recordOnce() {
  let n = 0
  return (_ctx: unknown, record: (c: unknown) => void, tri: unknown) => {
    if (n++ === 0) record(tri)
  }
}

describe('Task 228e — the idle total skip (WebGL2)', () => {
  it('the recorded frame presents; the idle frames add ZERO present calls', () => {
    const recording = createRecordingGL()
    const frames = manualFrames()
    const r = createWebGL2Renderer({
      canvas: fakeCanvas(),
      createGL: () => recording.gl,
      observeResize: false,
      requestFrame: frames.requestFrame,
      now: () => 0,
    })
    const tri = r.command(DUAL)
    let n = 0
    r.frame((_ctx, record) => {
      if (n++ === 0) record(tri) // only the FIRST frame records
    })
    r.start()
    const presentCalls = () => recording.calls.filter(glPresentCall).length
    frames.tick(0) // frame 1: records → the full present (bindTarget + clear + draw)
    const afterPresent = presentCalls()
    expect(afterPresent).toBeGreaterThanOrEqual(3)
    frames.tick(16) // frame 2: records nothing → THE SKIP
    frames.tick(32) // frame 3: idle again
    expect(presentCalls()).toBe(afterPresent) // zero new canvas calls
    // and the recording gained no tape work at all beyond the frame services:
    const afterIdle = recording.calls.length
    frames.tick(48)
    expect(recording.calls.length).toBe(afterIdle) // not even a state switch
    r.stop()
  })

  it('ctx.resized: true on the boot frame, exactly the frame after resize(), then false', () => {
    const recording = createRecordingGL()
    const frames = manualFrames()
    const r = createWebGL2Renderer({
      canvas: fakeCanvas(),
      createGL: () => recording.gl,
      observeResize: false,
      requestFrame: frames.requestFrame,
      now: () => 0,
    })
    const seen: boolean[] = []
    r.frame((ctx) => { seen.push(ctx.resized) })
    r.start()
    frames.tick(0) // the boot resize re-derived the buffer → the app must draw
    frames.tick(16)
    frames.tick(32)
    r.resize(900, 700) // the backing store resets — the composited image is gone
    frames.tick(48)
    frames.tick(64)
    expect(seen).toEqual([true, false, false, true, false])
    r.stop()
  })

  it('an idle frame still delivers ctx — only the present is skipped', () => {
    const recording = createRecordingGL()
    const frames = manualFrames()
    const r = createWebGL2Renderer({
      canvas: fakeCanvas(),
      createGL: () => recording.gl,
      observeResize: false,
      requestFrame: frames.requestFrame,
      now: () => 0,
    })
    const tri = r.command(DUAL)
    const aspects: number[] = []
    let n = 0
    r.frame((ctx, record) => {
      aspects.push(ctx.aspect)
      if (n++ === 0) record(tri) // the first frame presents; the second is idle
    })
    r.start()
    frames.tick(0)
    frames.tick(16)
    expect(aspects).toEqual([800 / 600, 800 / 600]) // the callbacks ran on both frames
    const afterPresent = recording.calls.filter(glPresentCall).length
    expect(afterPresent).toBeGreaterThanOrEqual(3) // bindTarget + clear + draw exactly once
    r.stop()
  })
})

describe('Task 228e — the idle total skip (WebGPU)', () => {
  it('the recorded frame submits; the idle frames submit NOTHING', async () => {
    const recording = createRecordingGPU()
    const frames = manualFrames()
    const r = await createWebGpuRenderer({
      canvas: fakeCanvas(),
      createGPU: async () => recording.gpu,
      observeResize: false,
      requestFrame: frames.requestFrame,
    })
    const tri = r.command(DUAL)
    let n = 0
    r.frame((_ctx, record) => {
      if (n++ === 0) record(tri) // only the FIRST frame records
    })
    await r.start()
    const presentCalls = () => recording.calls.filter(wgPresentCall).length
    frames.tick(0) // frame 1: records → beginPass/draw/submit
    const afterPresent = presentCalls()
    expect(afterPresent).toBeGreaterThan(0)
    frames.tick(16) // frame 2: idle → the skip (no acquire, no submit)
    frames.tick(32) // frame 3: idle
    expect(presentCalls()).toBe(afterPresent)
    r.stop()
  })

  it('ctx.resized: true on the boot frame, exactly the frame after resize(), then false', async () => {
    const recording = createRecordingGPU()
    const frames = manualFrames()
    const r = await createWebGpuRenderer({
      canvas: fakeCanvas(),
      createGPU: async () => recording.gpu,
      observeResize: false,
      requestFrame: frames.requestFrame,
    })
    const seen: boolean[] = []
    r.frame((ctx) => { seen.push(ctx.resized) })
    await r.start()
    frames.tick(0)
    frames.tick(16)
    frames.tick(32)
    r.resize(900, 700)
    frames.tick(48)
    frames.tick(64)
    expect(seen).toEqual([true, false, false, true, false])
    r.stop()
  })
})
