/**
 * scripts/mock-wg-228n.mjs — Task 228n: a minimal WebGPU API mock for Bun so
 * the REAL createRealGPU facade (its per-draw JS: setPipelineVariant's key,
 * the bind memos, the texture flush) runs at load in the kit-load bench.
 * Counting no-ops with faithful shapes: ids allocated, byteLengths honored,
 * the render pass methods counted per frame (takeFrame() resets).
 */

export function installWGMock() {
  // the WebGPU usage constants (realGPU composes them at boot)
  const g = globalThis
  g.GPUBufferUsage ??= { MAP_READ: 1, MAP_WRITE: 2, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128, INDIRECT: 256, QUERY_RESOLVE: 512 }
  g.GPUTextureUsage ??= { COPY_SRC: 1, COPY_DST: 2, TEXTURE_BINDING: 4, STORAGE_BINDING: 8, RENDER_ATTACHMENT: 16 }
  g.GPUShaderStage ??= { VERTEX: 1, FRAGMENT: 2, COMPUTE: 4 }
  g.GPUMapMode ??= { READ: 1, WRITE: 2 }
  let nextId = 1
  const frame = { setPipeline: 0, setBindGroup: 0, setVertexBuffer: 0, setIndexBuffer: 0, draw: 0, drawIndexed: 0, writeBuffer: 0, bytes: 0, beginRenderPass: 0, submit: 0, createBindGroup: 0, createShaderModule: 0, createBindGroupLayout: 0, createPipelineLayout: 0, createSampler: 0, createRenderPipeline: 0, createTexture: 0, createBuffer: 0 }
  const total = { ...frame }

  const bump = (k) => { frame[k]++; total[k]++ }
  const addBytes = (n) => { frame.bytes += n; total.bytes += n }

  const mockView = () => ({ __view: true })
  const mockTexture = (desc) => ({
    width: desc.width ?? desc.size?.width ?? 1,
    height: desc.height ?? desc.size?.height ?? 1,
    format: desc.format ?? 'rgba8unorm',
    createView: () => mockView(),
    destroy: () => {},
  })
  const mockBuffer = (desc) => ({ size: desc.size, mapState: 'unmapped', destroy: () => {} })
  const mockPass = {
    setPipeline: () => bump('setPipeline'),
    setBindGroup: (i, g, offs) => bump('setBindGroup'),
    setVertexBuffer: () => bump('setVertexBuffer'),
    setIndexBuffer: () => bump('setIndexBuffer'),
    setViewport: () => {},
    setScissorRect: () => {},
    draw: () => bump('draw'),
    drawIndexed: () => bump('drawIndexed'),
    end: () => {},
  }
  const mockEncoder = {
    beginRenderPass: () => { bump('beginRenderPass'); return mockPass },
    finish: () => ({}),
  }
  const mockDevice = {
    addEventListener: () => {},
    lost: new Promise(() => {}),
    destroy: () => {},
    features: new Set(),
    limits: {},
    createBuffer: (desc) => { bump('createBuffer'); return mockBuffer(desc) },
    createTexture: (desc) => { bump('createTexture'); return mockTexture(desc) },
    createSampler: () => { bump('createSampler'); return {} },
    createShaderModule: () => { bump('createShaderModule'); return { getCompilationInfo: async () => ({ messages: [] }) } },
    createBindGroupLayout: () => { bump('createBindGroupLayout'); return {} },
    createPipelineLayout: () => { bump('createPipelineLayout'); return {} },
    createBindGroup: () => { bump('createBindGroup'); return {} },
    createRenderPipeline: () => { bump('createRenderPipeline'); return {} },
    createComputePipeline: () => ({}),
    createCommandEncoder: () => mockEncoder,
    createQuerySet: () => ({}),
    pushErrorScope: () => {},
    popErrorScope: async () => null,
    queue: {
      writeBuffer: (b, o, d, s, l) => {
        bump('writeBuffer')
        const n = l ?? (d?.byteLength ?? 0)
        addBytes(n)
      },
      submit: () => bump('submit'),
      copyExternalImageToTexture: () => {},
      onSubmittedWorkDone: async () => 0,
    },
  }
  const adapter = {
    features: new Set(),
    info: { vendor: 'swiftshader', architecture: 'swiftshader', device: 'mock' },
    limits: {},
    requestDevice: async () => mockDevice,
  }
  const gpu = {
    requestAdapter: async () => adapter,
    getPreferredCanvasFormat: () => 'bgra8unorm',
  }
  Object.defineProperty(globalThis, 'navigator', {
    value: { ...globalThis.navigator, gpu },
    configurable: true,
  })
  return {
    takeFrame: () => {
      const snap = { ...frame }
      for (const k of Object.keys(frame)) frame[k] = 0
      return snap
    },
    totals: total,
  }
}
