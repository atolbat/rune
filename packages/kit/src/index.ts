/**
 * @rune/kit — high-level utilities on top of @rune/gl.
 *
 * A layer between the core (@rune/gl with the Texture/Command/... primitives)
 * and user code. Includes:
 *  - AssetCache<T>: a generic cache with refcount/TTL/churn-window/scope.
 *  - RectPacker: a rectangle packer (shelf + maxrects).
 *  - MipStreamer: progressive mip streaming.
 *  - createTextureView: a texture sub-region (UV-rect emulation for WebGL2).
 *  - batchCommand: a generalized batch on top of command.
 *
 * Contract: kit knows NOTHING about HTTP/decode — that is @rune/loaders' job.
 * Kit knows about the GPU (via the @rune/gl interface) but never touches the network.
 */

export {
  createAssetCache,
} from './assetCache.ts'
export type {
  AssetCache,
  AssetHandle,
  AssetCacheOptions,
  AcquireOptions,
} from './assetCache.ts'

export {
  createRectPacker,
} from './rectPacker.ts'
export type {
  RectPacker,
  RectInput,
  RectSlot,
  RectPackerOptions,
} from './rectPacker.ts'

// Task 62: a unified atlas on top of Texture — packer + slots + upload
// via texture.uploadSubImage (logged by ResourceJournal v2 → the atlas is
// restored after device loss together with its content).
export {
  createAtlas,
} from './atlas.ts'
export type {
  Atlas,
  AtlasSlot,
  AtlasTexture,
  AtlasOptions,
} from './atlas.ts'

export {
  createMipStreamer,
} from './mipStreamer.ts'
export type {
  MipStreamer,
  MipStreamerOptions,
  MipTargetTexture,
} from './mipStreamer.ts'

export {
  createTextureView,
} from './textureView.ts'
export type {
  TextureView,
  TextureViewDescriptor,
  ViewableTexture,
} from './textureView.ts'

export {
  batchCommand,
} from './batchCommand.ts'
export type {
  BatchCommand,
  BatchSpec,
  InstanceAttribute,
} from './batchCommand.ts'

// Task 227 — THE SHADOWS: the LightFrame ABI (the frame-zone light slots
// + the writers over the shared FrequencyArena), the directional light's
// stable-basis ortho camera, and the 3×3 PCF sampling vocabulary (GLSL +
// WGSL) over the depth32float harvest texture. The recipe composes the
// existing bricks — no new backend machinery.
export {
  createLightFrame,
  lightOrthoVP,
  PCF_GLSL,
  PCF_WGSL,
} from './shadows.ts'
export type {
  LightFrame,
} from './shadows.ts'

// Task 227 — the demo's own frequency arena: the LightFrame ABI's home
// (re-exported so a kit-bundle consumer builds its arena from one import).
export { createFrequencyArena } from '@rune/core'
export type { FrequencyArena } from '@rune/core'

// Task 227 — the shadow camera's math (re-exported so a kit-bundle
// consumer builds its matrices from the same import).
export { mat4LookAt, mat4Multiply, mat4Perspective } from '@rune/math'
