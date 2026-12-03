import { describe, expect, it } from 'bun:test'
import { createUniformArena } from '@rune/core'
import { createTapeWriter, writerView, OpCode } from '@rune/core'
import { compileDrawSpec, createCompileContext, createExecutor } from '../src/index.ts'
import { createRecordingGL } from '../src/index.ts'

/** The WebGL2 compiler + executor on the recorder: the full tape path. */

const VERT = `#version 300 es
layout(location = 0) in vec3 position;
uniform mat4 u_mvp;
void main() { gl_Position = u_mvp * vec4(position, 1.0); }`

const FRAG = `#version 300 es
precision mediump float;
uniform vec4 u_tint;
out vec4 o_color;
void main() { o_color = u_tint; }`

const MVP = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]

function fakeFrame() {
  return { time: 0, dt: 0.016, aspect: 1.5, size: [800, 600] as const }
}

describe('webgl2 tape path', () => {
  it('frame: clear → program → uniforms by name → draw', () => {
    const { gl, calls } = createRecordingGL()
    const arena = createUniformArena(4096)
    const ctx = createCompileContext(arena, 'codegen')
    const executor = createExecutor({ gl, arena, commands: ctx.commands, clears: [{ color: [0, 0, 0, 1], depth: 1 }] })
    const command = compileDrawSpec({
      shader: { glsl: { vertex: VERT, fragment: FRAG } },
      attributes: { position: { data: new Float32Array(9), size: 3 } },
      uniforms: { u_mvp: () => MVP, u_tint: [1, 0.5, 0.25, 1] },
      count: 3,
    }, ctx)

    const writer = createTapeWriter(8)
    writer.emit(OpCode.BeginPass, 0, 0, 0, 0)
    command.record({}, fakeFrame(), writer)
    writer.emit(OpCode.EndPass, 0, 0, 0, 0)
    executor.run(writerView(writer))

    const clearAt = calls.findIndex(call => call.startsWith('clear('))
    const mvpAt = calls.indexOf('uniformMatrix4fv(u_mvp)')
    const tintAt = calls.indexOf('uniform4fv(u_tint)')
    const drawAt = calls.indexOf('drawArrays(triangles,0,3,1)')
    expect(clearAt).toBeGreaterThanOrEqual(0)
    expect(mvpAt).toBeGreaterThan(clearAt)
    expect(tintAt).toBeGreaterThan(clearAt)
    expect(drawAt).toBeGreaterThan(Math.max(mvpAt, tintAt))
  })

  it('value-compare: a clean second frame does not re-upload uniforms', () => {
    const { gl, calls } = createRecordingGL()
    const arena = createUniformArena(4096)
    const ctx = createCompileContext(arena, 'codegen')
    const executor = createExecutor({ gl, arena, commands: ctx.commands, clears: [{ color: [0, 0, 0, 1], depth: 1 }] })
    const command = compileDrawSpec({
      shader: { glsl: { vertex: VERT, fragment: FRAG } },
      attributes: { position: { data: new Float32Array(9), size: 3 } },
      uniforms: { u_mvp: () => MVP, u_tint: [1, 0.5, 0.25, 1] },
      count: 3,
    }, ctx)

    const writer = createTapeWriter(8)
    const frame = (): void => {
      writer.reset()
      writer.emit(OpCode.BeginPass, 0, 0, 0, 0)
      command.record({}, fakeFrame(), writer)
      writer.emit(OpCode.EndPass, 0, 0, 0, 0)
      executor.run(writerView(writer))
    }
    frame()
    const afterFirst = calls.filter(call => call.startsWith('uniform')).length
    frame()
    expect(calls.filter(call => call.startsWith('uniform')).length).toBe(afterFirst) // no growth
  })

  it('Task 228l — the stable-ref contract: a repeated reference skips the write and the upload', () => {
    const { gl, calls } = createRecordingGL()
    const arena = createUniformArena(4096)
    const ctx = createCompileContext(arena, 'codegen')
    const executor = createExecutor({ gl, arena, commands: ctx.commands, clears: [{ color: [0, 0, 0, 1], depth: 1 }] })
    const view = new Float32Array(16)
    view[0] = 2
    const command = compileDrawSpec({
      shader: { glsl: { vertex: VERT, fragment: FRAG } },
      attributes: { position: { data: new Float32Array(9), size: 3 } },
      uniforms: { u_mvp: () => view, u_tint: [1, 0.5, 0.25, 1] },
      stableUniforms: ['u_mvp'],
      count: 3,
    }, ctx)

    const writer = createTapeWriter(8)
    const frame = (): void => {
      writer.reset()
      writer.emit(OpCode.BeginPass, 0, 0, 0, 0)
      command.record({}, fakeFrame(), writer)
      writer.emit(OpCode.EndPass, 0, 0, 0, 0)
      executor.run(writerView(writer))
    }
    frame() // the first record writes and uploads
    const afterFirst = calls.filter(call => call.startsWith('uniform')).length
    expect(afterFirst).toBeGreaterThan(0)
    frame() // the SAME reference → the stable skip: no lane walk, no write, no upload
    expect(calls.filter(call => call.startsWith('uniform')).length).toBe(afterFirst)
  })

  it('Task 228l — a reference change re-scans and re-uploads (A/B flips always differ)', () => {
    const { gl, calls } = createRecordingGL()
    const arena = createUniformArena(4096)
    const ctx = createCompileContext(arena, 'codegen')
    const executor = createExecutor({ gl, arena, commands: ctx.commands, clears: [{ color: [0, 0, 0, 1], depth: 1 }] })
    const a = new Float32Array(16); a[0] = 1
    const b = new Float32Array(16); b[0] = 2
    let current = a
    const command = compileDrawSpec({
      shader: { glsl: { vertex: VERT, fragment: FRAG } },
      attributes: { position: { data: new Float32Array(9), size: 3 } },
      uniforms: { u_mvp: () => current, u_tint: [1, 0.5, 0.25, 1] },
      stableUniforms: ['u_mvp'],
      count: 3,
    }, ctx)

    const writer = createTapeWriter(8)
    const frame = (): void => {
      writer.reset()
      writer.emit(OpCode.BeginPass, 0, 0, 0, 0)
      command.record({}, fakeFrame(), writer)
      writer.emit(OpCode.EndPass, 0, 0, 0, 0)
      executor.run(writerView(writer))
    }
    frame() // uploads a
    frame() // skips (a === the slot's previous reference)
    current = b
    frame() // the flip: a full scan + an upload of b
    const mvpUploads = calls.filter(call => call.startsWith('uniformMatrix4fv(u_mvp)')).length
    expect(mvpUploads).toBe(2) // a then b — the skipped middle frame uploaded nothing
  })

  it('Task 228l — the stable contract is per-slot on the ring (the Task-227 shape)', () => {
    const { gl, calls } = createRecordingGL()
    const arena = createUniformArena(4096)
    const ctx = createCompileContext(arena, 'codegen', 2)
    const executor = createExecutor({ gl, arena, commands: ctx.commands, clears: [{ color: [0, 0, 0, 1], depth: 1 }] })
    const a = new Float32Array(16); a[0] = 1
    const b = new Float32Array(16); b[0] = 2
    const command = compileDrawSpec({
      shader: { glsl: { vertex: VERT, fragment: FRAG } },
      attributes: { position: { data: new Float32Array(9), size: 3 } },
      uniforms: { u_mvp: (p: { flip?: boolean }) => (p.flip === true ? b : a), u_tint: [1, 0.5, 0.25, 1] },
      stableUniforms: ['u_mvp'],
      count: 3,
    }, ctx)

    const writer = createTapeWriter(8)
    const frame = (flip: boolean): void => {
      writer.reset()
      writer.emit(OpCode.BeginPass, 0, 0, 0, 0)
      command.record({ flip }, fakeFrame(), writer)
      writer.emit(OpCode.EndPass, 0, 0, 0, 0)
      executor.run(writerView(writer))
    }
    frame(false) // ring 0 ← a (the slot has never seen it → writes)
    frame(false) // ring 1 ← a (a NEW slot with its own oracle → writes)
    expect(calls.filter(call => call.startsWith('uniformMatrix4fv(u_mvp)')).length).toBe(2) // both ring slots settled
    frame(false) // ring 0 again — the skip fires on ring 0's own oracle
    frame(false) // ring 1 again — the skip fires on ring 1's own oracle
    expect(calls.filter(call => call.startsWith('uniformMatrix4fv(u_mvp)')).length).toBe(2)
    frame(true) // the flip on ring 0: a full scan + an upload of b
    expect(calls.filter(call => call.startsWith('uniformMatrix4fv(u_mvp)')).length).toBe(3)
  })

  it('Task 228l — the frozen contract: the resolver call itself drops after the slot settles', () => {
    const { gl, calls } = createRecordingGL()
    const arena = createUniformArena(4096)
    const ctx = createCompileContext(arena, 'codegen')
    const executor = createExecutor({ gl, arena, commands: ctx.commands, clears: [{ color: [0, 0, 0, 1], depth: 1 }] })
    const a = new Float32Array(16); a[0] = 1
    const b = new Float32Array(16); b[0] = 2
    let current = a
    const command = compileDrawSpec({
      shader: { glsl: { vertex: VERT, fragment: FRAG } },
      attributes: { position: { data: new Float32Array(9), size: 3 } },
      uniforms: { u_mvp: () => current, u_tint: [1, 0.5, 0.25, 1] },
      frozenUniforms: ['u_mvp'],
      count: 3,
    }, ctx)

    const writer = createTapeWriter(8)
    const frame = (): void => {
      writer.reset()
      writer.emit(OpCode.BeginPass, 0, 0, 0, 0)
      command.record({}, fakeFrame(), writer)
      writer.emit(OpCode.EndPass, 0, 0, 0, 0)
      executor.run(writerView(writer))
    }
    frame() // settles: uploads a
    frame() // the frozen skip: no call, no write, no upload
    current = b
    frame() // THE DOCUMENTED TRADE: the frozen slot never re-reads — b stays unseen
    const mvpUploads = calls.filter(call => call.startsWith('uniformMatrix4fv(u_mvp)')).length
    expect(mvpUploads).toBe(1)
    expect(arena.buffer[0]).toBe(1) // a's first element — the settled content
  })

  it('Task 75b: beginPass re-asserts the pipeline state every frame (the desync guard)', () => {
    const { gl, calls } = createRecordingGL()
    const arena = createUniformArena(4096)
    const ctx = createCompileContext(arena, 'codegen')
    const executor = createExecutor({ gl, arena, commands: ctx.commands, clears: [{ color: [0, 0, 0, 1], depth: 1 }] })
    const command = compileDrawSpec({
      shader: { glsl: { vertex: VERT, fragment: FRAG } },
      // the particle pipeline shape: additive blending, depth-test without write
      pipeline: { depth: { test: 'less', write: false }, raster: { cull: 'none' }, blend: { src: 'src-alpha', dst: 'one' } },
      attributes: { position: { data: new Float32Array(9), size: 3 } },
      uniforms: { u_mvp: () => MVP },
      count: 3,
    }, ctx)

    const writer = createTapeWriter(8)
    const frame = (): void => {
      writer.reset()
      writer.emit(OpCode.BeginPass, 0, 0, 0, 0)
      command.record({}, fakeFrame(), writer)
      writer.emit(OpCode.EndPass, 0, 0, 0, 0)
      executor.run(writerView(writer))
    }
    frame()
    frame()
    frame()
    // The cached state is dropped at EVERY pass start, so the blend is
    // re-asserted once per frame: if anything outside this facade touched
    // the GL context between frames (a context loss+restore, an extension,
    // another library), a stale cache would silently skip the state and the
    // particles would draw WITHOUT blending — the reported regression class.
    const blends = calls.filter(call => call.startsWith('setBlend(src-alpha,one,add)')).length
    const depths = calls.filter(call => call.startsWith('setDepthMode(less,false)')).length
    expect(blends).toBe(3)
    expect(depths).toBe(3)
    // the state lands BEFORE every draw of every frame
    const firstDraw = calls.indexOf('drawArrays(triangles,0,3,1)')
    expect(calls.indexOf('setBlend(src-alpha,one,add)')).toBeLessThan(firstDraw)
  })

  it('textures: bindTexture + uniform1i of the unit before draw', () => {
    const { gl, calls } = createRecordingGL()
    const arena = createUniformArena(4096)
    const ctx = createCompileContext(arena, 'codegen')
    const executor = createExecutor({ gl, arena, commands: ctx.commands, clears: [{ color: [0, 0, 0, 1], depth: 1 }] })
    const FRAG_TEX = `#version 300 es
precision mediump float;
uniform sampler2D u_tex;
out vec4 o_color;
void main() { o_color = texture(u_tex, vec2(0.5)); }`
    const command = compileDrawSpec({
      shader: { glsl: { vertex: VERT, fragment: FRAG_TEX } },
      attributes: { position: { data: new Float32Array(9), size: 3 } },
      uniforms: { u_mvp: () => MVP },
      textures: { u_tex: { textureId: 7 } },
      count: 3,
    }, ctx)

    const writer = createTapeWriter(8)
    writer.emit(OpCode.BeginPass, 0, 0, 0, 0)
    command.record({}, fakeFrame(), writer)
    writer.emit(OpCode.EndPass, 0, 0, 0, 0)
    executor.run(writerView(writer))

    expect(calls).toContain('bindTexture(7,0)')
    expect(calls).toContain('uniform1i(u_tex,0)')
    const bindAt = calls.indexOf('bindTexture(7,0)')
    const drawAt = calls.indexOf('drawArrays(triangles,0,3,1)')
    expect(bindAt).toBeLessThan(drawAt)
  })
})
