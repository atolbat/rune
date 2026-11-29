// REGRESSION (demo-10, "empty frame 2+"): glClear is masked by depthMask.
// A fullscreen pass leaves depthMask(false); if clear() of the target or
// canvas does not raise the mask — the depth is NOT cleared, and the next
// frame's scene z-fights with the previous one (an empty canvas / blobs on the back).
// The mock GL records the depthMask → clear order.

import { describe, expect, test } from 'bun:test'
import { createRealGL } from '../src/realGL.ts'

interface CallLog {
  readonly calls: string[]
  readonly gl: WebGL2RenderingContext
}

function mockGL(): CallLog {
  const calls: string[] = []
  let texture = 0
  let fbo = 0
  let renderbuffer = 0
  const gl = {
    // Constants that realGL reads from the context
    FRAMEBUFFER: 36009,
    FRAMEBUFFER_COMPLETE: 36053,
    COLOR_ATTACHMENT0: 36064,
    DEPTH_ATTACHMENT: 36096,
    RENDERBUFFER: 36161,
    DEPTH_COMPONENT16: 33189,
    TEXTURE_2D: 3553,
    DEPTH_TEST: 2929,
    CULL_FACE: 2884,
    LESS: 513,
    LEQUAL: 515,
    BACK: 1029,
    FRONT: 1028,
    COLOR_BUFFER_BIT: 16384,
    DEPTH_BUFFER_BIT: 256,
    BLEND: 3042,
    FUNC_ADD: 32774,
    ONE: 1,
    ZERO: 0,
    NONE: 0,
    UNPACK_FLIP_Y_WEBGL: 37440,
    UNPACK_PREMULTIPLY_ALPHA_WEBGL: 37441,
    UNPACK_COLORSPACE_CONVERSION_WEBGL: 37443,
    UNPACK_ALIGNMENT: 3317,
    createTexture: () => ({ id: ++texture }),
    TEXTURE0: 33984,
    activeTexture: (_unit: number) => calls.push('activeTexture'),
    bindTexture: (_target: number, texture: { id: number } | null) => calls.push(`bindTexture(${texture === null ? 'null' : texture.id})`),
    texImage2D: () => {},
    texParameteri: () => {},
    texSubImage2D: (target: number, level: number, x: number, y: number, w: number, h: number, format: number, type: number, bytes: Uint8Array) =>
      calls.push(`texSubImage2D(${w}x${h},${bytes.length})`),
    pixelStorei: (name: number, value: number | boolean) =>
      calls.push(`pixelStorei(${name},${value === true ? 1 : value === false ? 0 : value})`),
    blendEquation: (mode: number) => calls.push(`blendEquation(${mode})`),
    blendFunc: (src: number, dst: number) => calls.push(`blendFunc(${src},${dst})`),
    createFramebuffer: () => ({ id: ++fbo }),
    bindFramebuffer: () => {},
    framebufferTexture2D: () => {},
    createRenderbuffer: () => ({ id: ++renderbuffer }),
    bindRenderbuffer: () => {},
    renderbufferStorage: () => {},
    framebufferRenderbuffer: () => {},
    checkFramebufferStatus: () => 36053, // FRAMEBUFFER_COMPLETE
    viewport: () => {},
    clearColor: () => {},
    clearDepth: () => calls.push('clearDepth'),
    depthMask: (write: boolean) => calls.push(`depthMask(${write ? 1 : 0})`),
    clear: (bits: number) => calls.push(`clear(${bits})`),
    enable: (cap: number) => calls.push(`enable(${cap})`),
    disable: (cap: number) => calls.push(`disable(${cap})`),
    depthFunc: () => {},
    cullFace: () => {},
    // Task 195 — the winding wire (setFrontFace → gl.frontFace).
    frontFace: () => calls.push('frontFace'),
  } as unknown as WebGL2RenderingContext
  return { calls, gl }
}

describe('realGL: clear is masked by depthMask (demo-10 regression)', () => {
  test('bindTarget(surface, clear) raises depthMask BEFORE the depth clear', () => {
    const { calls, gl } = mockGL()
    const facade = createRealGL(gl)
    const textureId = facade.createTexture(64, 64)
    const targetId = facade.createTarget(textureId, 64, 64, true, [0, 0, 0, 1])
    calls.length = 0

    // Simulation of the previous pass: depthMask(false) left over from a fullscreen pass
    facade.setDepthMode('always', false)
    calls.length = 0

    facade.bindTarget(targetId, true)
    const maskAt = calls.indexOf('depthMask(1)')
    const clearAt = calls.findIndex(call => call.startsWith('clear('))
    expect(maskAt).toBeGreaterThanOrEqual(0)
    expect(clearAt).toBeGreaterThan(maskAt) // the mask is raised BEFORE the clear
    // And the depth is indeed included in the clear (COLOR|DEPTH = 16640)
    expect(calls[clearAt]).toBe('clear(16640)')
  })

  test('clear() of the canvas with depth also raises depthMask', () => {
    const { calls, gl } = mockGL()
    const facade = createRealGL(gl)
    facade.setDepthMode('always', false) // after a fullscreen pass
    calls.length = 0

    facade.clear([0.1, 0.1, 0.1, 1], 1)
    const maskAt = calls.indexOf('depthMask(1)')
    const clearAt = calls.findIndex(call => call.startsWith('clear('))
    expect(maskAt).toBeGreaterThanOrEqual(0)
    expect(clearAt).toBeGreaterThan(maskAt)
  })

  // REGRESSION GUARDS (Task 227g — the Task-163 unit-bind discipline). The
  // history: the shadows demo's «тени накидываются на небольшую часть сцены»
  // was cured by the shader fixes (the compile + the NDC→UV remap), NOT by
  // the cache-delete — the wholesale clear at every pass boundary already
  // dominated. But the discipline is load-bearing from BOTH sides; these
  // tests pin it so a refactor cannot silently drop either half.
  test('a target switch re-asserts unit bindings: the pre-switch bind re-binds for real', () => {
    const { calls, gl } = mockGL()
    const facade = createRealGL(gl)
    const a = facade.createTexture(8, 8)
    const b = facade.createTexture(8, 8)
    const ta = facade.createTarget(a, 8, 8, true, [0, 0, 0, 1])
    const tb = facade.createTarget(b, 8, 8, true, [0, 0, 0, 1])
    calls.length = 0 // the creations bind their own textures (the upload family) — count only the facade binds
    facade.bindTarget(ta, false)
    facade.bindTexture(a, 0)
    facade.bindTarget(tb, false) // the switch: the unit-bind cache must die
    facade.bindTexture(a, 0) // MUST re-bind for real (the switch may have changed the units)
    const binds = calls.filter(call => call.startsWith('bindTexture('))
    expect(binds.length).toBe(2)
  })
  test('within one pass the redundant rebind stays skipped (the cache lives)', () => {
    const { calls, gl } = mockGL()
    const facade = createRealGL(gl)
    const a = facade.createTexture(8, 8)
    calls.length = 0 // the creation bind is not a facade.bindTexture
    facade.bindTexture(a, 0)
    facade.bindTexture(a, 0) // no switch between: the skip saves the 4 GL calls
    const binds = calls.filter(call => call.startsWith('bindTexture('))
    expect(binds.length).toBe(1)
  })

  test('clear() without depth does not touch the mask (a color clear is not masked)', () => {
    const { calls, gl } = mockGL()
    const facade = createRealGL(gl)
    calls.length = 0
    facade.clear([0.1, 0.1, 0.1, 1], null)
    expect(calls.filter(call => call.startsWith('depthMask(')).length).toBe(0)
    expect(calls.some(call => call.startsWith('clear('))).toBe(true)
  })

  test('a repeated bindTarget of the same target without clear — a no-op', () => {
    const { calls, gl } = mockGL()
    const facade = createRealGL(gl)
    const textureId = facade.createTexture(32, 32)
    const targetId = facade.createTarget(textureId, 32, 32, false, [0, 0, 0, 1])
    calls.length = 0
    facade.bindTarget(targetId, false)
    const afterFirst = calls.length
    facade.bindTarget(targetId, false) // skip: the same target, no clear
    expect(calls.length).toBe(afterFirst)
  })
})

// Task 129 — THE SELF-HEALING CANVAS BIND. The live report: "WebGL at some
// point starts drawing everything in the bottom-left corner, as if the
// canvas shrank 4x". A GL viewport that is smaller than the drawing buffer
// does exactly that (the viewport origin is the bottom-left corner), and
// the old bindTarget early-return let ANY external viewport/buffer change
// live forever. These tests pin the new contract.
describe('realGL: the self-healing canvas bind (Task 129)', () => {
  type CanvasGL = WebGL2RenderingContext & { drawingBufferWidth: number; drawingBufferHeight: number }

  /** The minimal canvas-path mock: bindTarget(0) touches only the
   *  framebuffer binding, the viewport and the drawing-buffer size. */
  function canvasMock(): { calls: string[]; gl: CanvasGL } {
    const calls: string[] = []
    const gl = {
      drawingBufferWidth: 800,
      drawingBufferHeight: 600,
      bindFramebuffer: (_target: number, fbo: unknown) => calls.push(`bindFramebuffer(${fbo === null ? 'null' : 'fbo'})`),
      viewport: (x: number, y: number, w: number, h: number) => calls.push(`viewport(${x},${y},${w},${h})`),
    }
    return { calls, gl: gl as unknown as CanvasGL }
  }

  test('bindTarget(0) re-asserts the viewport on EVERY call (a stale external viewport dies at the pass start)', () => {
    const { calls, gl } = canvasMock()
    const facade = createRealGL(gl)
    facade.setViewport(800, 600)
    calls.length = 0
    facade.bindTarget(0, false)
    facade.bindTarget(0, false) // the OLD contract skipped this exact call
    expect(calls.filter(call => call.startsWith('viewport('))).toEqual([
      'viewport(0,0,800,600)',
      'viewport(0,0,800,600)',
    ])
    expect(calls.filter(call => call === 'bindFramebuffer(null)').length).toBe(2)
  })

  test('a drawing-buffer move behind our back is adopted (the heal) and reported ONCE', () => {
    const { calls, gl } = canvasMock()
    const healed: string[] = []
    const facade = createRealGL(gl, message => healed.push(message))
    facade.setViewport(800, 600)
    // something resized the drawing buffer without our resize() seeing it
    gl.drawingBufferWidth = 1080
    gl.drawingBufferHeight = 1989
    calls.length = 0
    facade.bindTarget(0, false)
    expect(calls).toContain('viewport(0,0,1080,1989)')
    expect(healed.length).toBe(1)
    expect(healed[0]).toContain('1080x1989')
    // adopted — the next bind is quiet (no heal spam every frame), though
    // the viewport re-assert itself still happens (that is the contract)
    facade.bindTarget(0, false)
    expect(healed.length).toBe(1)
    expect(calls.filter(call => call.startsWith('viewport('))).toEqual([
      'viewport(0,0,1080,1989)',
      'viewport(0,0,1080,1989)',
    ])
  })

  test('a mock without drawingBufferWidth (headless) skips the heal and still re-asserts', () => {
    const calls: string[] = []
    const gl = {
      bindFramebuffer: (_t: number, fbo: unknown) => calls.push(`bindFramebuffer(${fbo === null ? 'null' : 'fbo'})`),
      viewport: (x: number, y: number, w: number, h: number) => calls.push(`viewport(${x},${y},${w},${h})`),
    }
    const facade = createRealGL(gl as unknown as WebGL2RenderingContext)
    facade.setViewport(800, 600)
    calls.length = 0
    facade.bindTarget(0, false)
    expect(calls).toEqual(['bindFramebuffer(null)', 'viewport(0,0,800,600)'])
  })
})

describe('realGL: blend driver-proofing (Task 75b — the particles transparency class)', () => {
  test('setBlend enables BLEND, asserts FUNC_ADD, then the factors — in this order', () => {
    const { calls, gl } = mockGL()
    const facade = createRealGL(gl)
    calls.length = 0
    facade.setBlend('src-alpha', 'one')
    // the equation is asserted between enable and the factors: a stray
    // FUNC_SUBTRACT on the context eats every blended pixel while the
    // factors still look correct in any call trace
    expect(calls).toEqual([
      'enable(3042)',
      'blendEquation(32774)',
      'blendFunc(770,1)',
    ])
  })

  test('Task 122: setBlend maps the equation — max/subtract follow the pipeline desc', () => {
    const { calls, gl } = mockGL()
    const facade = createRealGL(gl)
    calls.length = 0
    facade.setBlend('one', 'one', 'max')
    expect(calls).toEqual([
      'enable(3042)',
      'blendEquation(32776)', // MAX (0x8008)
      'blendFunc(1,1)',
    ])
    calls.length = 0
    facade.setBlend('one', 'one', 'subtract')
    expect(calls).toEqual([
      'enable(3042)',
      'blendEquation(32778)', // FUNC_SUBTRACT (0x800A)
      'blendFunc(1,1)',
    ])
  })

  test('setBlend(null) disables BLEND (the opaque pipelines)', () => {
    const { calls, gl } = mockGL()
    const facade = createRealGL(gl)
    calls.length = 0
    facade.setBlend(null, null)
    expect(calls).toEqual(['disable(3042)'])
  })

  test('the raw-byte texSubImage2D pins UNPACK_* to the no-conversion contract BEFORE the upload', () => {
    const { calls, gl } = mockGL()
    const facade = createRealGL(gl)
    const textureId = facade.createTexture(64, 64)
    calls.length = 0
    facade.texSubImage2D(textureId, 0, 0, 64, 64, new Uint8Array(64 * 64 * 4))
    // straight-alpha bytes must reach the GPU EXACTLY: premultiply/flip/
    // colorspace/alignment are per-context globals that anything else on the
    // context could have left flipped — the raw path pins them every time
    const uploadAt = calls.findIndex(call => call.startsWith('texSubImage2D('))
    expect(uploadAt).toBeGreaterThanOrEqual(0)
    expect(calls[uploadAt - 1]).toBe('pixelStorei(3317,1)') // UNPACK_ALIGNMENT
    expect(calls[uploadAt - 2]).toBe('pixelStorei(37443,0)') // COLORSPACE_CONVERSION = NONE
    expect(calls[uploadAt - 3]).toBe('pixelStorei(37441,0)') // PREMULTIPLY_ALPHA = false
    expect(calls[uploadAt - 4]).toBe('pixelStorei(37440,0)') // FLIP_Y = false
  })
})
