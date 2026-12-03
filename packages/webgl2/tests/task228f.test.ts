/**
 * Task 228f — THE ARRAY-SAMPLER FIELDS LAW (the sampler2DArray twin of the
 * sampler2D exclusion): 228c taught the GLSL reflector and bindSamplers the
 * array sampler, but compileDrawSpec's `fields` filter still excluded only
 * 'sampler2D' — an array sampler stayed in the uniform fields with size 1,
 * the executor's setByType fell into the float branch, and the program's
 * first upload fired glUniform1f on a SAMPLER (GL_INVALID_OPERATION, twice
 * per array-sampling program at boot — t_s0/t_vsm on every tech since the
 * 228c array move). Samplers ride the samplers list + setUniform1i — BOTH
 * kinds are excluded from the fields.
 */

import { describe, expect, it } from 'bun:test'
import { compileDrawSpec, createCompileContext } from '../src/index.ts'
import { createUniformArena } from '@rune/core'

const VERTEX = `#version 300 es
layout(location = 0) in vec3 position;
uniform mat4 u_mvp;
void main() { gl_Position = u_mvp * vec4(position, 1.0); }`

const FRAGMENT_ARRAY = `#version 300 es
precision mediump float;
uniform sampler2DArray t_s0;
uniform vec4 u_lightDir;
out vec4 o;
void main() { o = texture(t_s0, vec3(0.5, 0.5, 0.0)) * u_lightDir; }`

const FRAGMENT_PLAIN = `#version 300 es
precision mediump float;
uniform sampler2D t_s0;
uniform vec4 u_lightDir;
out vec4 o;
void main() { o = texture(t_s0, vec2(0.5)) * u_lightDir; }`

const MVP = new Float32Array(16)
MVP[0] = MVP[5] = MVP[10] = MVP[15] = 1

function compile(fragment: string, textures: Record<string, { textureId: number }>) {
  const arena = createUniformArena(4096)
  const ctx = createCompileContext(arena, 'codegen')
  return compileDrawSpec({
    shader: { glsl: { vertex: VERTEX, fragment } },
    attributes: { position: { data: new Float32Array(9), size: 3 } },
    uniforms: { u_mvp: () => MVP, u_lightDir: [1, 0.5, 0.25, 1] },
    textures,
    count: 3,
  }, ctx)
}

describe('Task 228f — the array-sampler fields law', () => {
  it('a sampler2DArray uniform rides the samplers list, NOT the fields', () => {
    const command = compile(FRAGMENT_ARRAY, { t_s0: { textureId: 1 } }) as unknown as {
      fields: Array<{ name: string }>
      samplers: Array<{ name: string; unit: number; textureId: number }>
    }
    expect(command.fields.find((f) => f.name === 't_s0')).toBeUndefined()
    expect(command.fields.find((f) => f.name === 'u_lightDir')).toBeDefined()
    const sampler = command.samplers.find((s) => s.name === 't_s0')
    expect(sampler).toBeDefined()
    expect(sampler?.textureId).toBe(1)
    expect(sampler?.unit).toBe(0)
  })

  it('a plain sampler2D stays excluded (the pre-228c law does not regress)', () => {
    const command = compile(FRAGMENT_PLAIN, { t_s0: { textureId: 2 } }) as unknown as {
      fields: Array<{ name: string }>
      samplers: Array<{ name: string }>
    }
    expect(command.fields.find((f) => f.name === 't_s0')).toBeUndefined()
    expect(command.fields.find((f) => f.name === 'u_lightDir')).toBeDefined()
    expect(command.samplers.find((s) => s.name === 't_s0')).toBeDefined()
  })

  it('an unbound array sampler declares no unit (bindSamplers skips) and no field', () => {
    const command = compile(FRAGMENT_ARRAY, {}) as unknown as {
      fields: Array<{ name: string }>
      samplers: Array<{ name: string }>
    }
    expect(command.fields.find((f) => f.name === 't_s0')).toBeUndefined()
    expect(command.samplers.find((s) => s.name === 't_s0')).toBeUndefined()
  })
})
