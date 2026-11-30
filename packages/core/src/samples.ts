/**
 * Sample-count honesty (Task 227) — the MSAA ladder of each backend, and
 * the one clamp rule both follow.
 *
 * The field bug that opened this module (the forest demo's phone log):
 * a pixel-ladder rung asked for a `samples: 2` surface and the WebGPU
 * device refused it — "The sample count (2) of the texture is not
 * supported." The WebGPU spec pins the texture sampleCount to EXACTLY
 * {1, 4}: 2x and 8x are not in the core vocabulary at all, so no
 * negotiation can grant them. The GL side is the opposite — MAX_SAMPLES
 * is a driver report (≥ 4 by the ES 3.0 core guarantee, commonly 8/16 on
 * desktop; 2 shows up on ancient ANGLE runs), and a surface at an
 * unsupported count fails at FBO completeness, loudly (Task 220's honest
 * throw), not with a validation storm.
 *
 * The shared rule (pickSampleCount): ask for the largest SUPPORTED count
 * that does not exceed the request. A budget rung («2x MSAA») on a
 * backend that cannot grant it degrades to the nearest rung DOWN (1x) —
 * never UP (a 4x surface would silently double the caller's fill cost,
 * the exact inverse of what a ladder rung negotiates). The caller logs
 * the resolved count; the demo HUD shows what actually boots.
 *
 * The WebGPU [1, 4] ladder is a SPEC LAW, not a probe: device
 * createTexture({ sampleCount }) validates against the spec vocabulary,
 * and only 4x multisampling is core-guaranteed for renderable formats.
 */

/** The sample counts WebGPU's spec vocabulary admits (Task 227). */
export const WEBGPU_SAMPLE_COUNTS: readonly number[] = [1, 4]

/** The WebGL2 probe ladder up to a MAX_SAMPLES report (powers of two, 1
 *  first — 1x always exists; MAX_SAMPLES is the renderbuffer/FBO cap). */
export function glSampleCountLadder(maxSamples: number): readonly number[] {
  const counts = [1]
  for (let s = 2; s <= maxSamples; s *= 2) counts.push(s)
  return counts
}

/** THE CLAMP RULE (see the module doc): the largest supported count
 *  ≤ requested; 1 is the floor (always supported on every backend).
 *  A count the backend cannot grant is a degraded rung, not an error —
 *  the caller decides whether to log the resolution. */
export function pickSampleCount(requested: number, supported: readonly number[]): number {
  const want = requested > 1 ? Math.floor(requested) : 1
  let best = 1
  for (const s of supported) {
    if (s <= want && s > best) best = s
  }
  return best
}
