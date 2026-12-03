// packages/kit/src/assetCache.ts
function createAssetCache(options, disposer) {
  const baseTtl = options.baseTtlFrames ?? 60;
  const churnWindowMs = options.churnWindowMs ?? 60000;
  const churnThreshold = options.churnThreshold ?? 8;
  const maxBytes = options.maxBytes;
  const externalNow = options.now ?? (typeof Date !== "undefined" && typeof Date.now === "function" ? () => Date.now() : () => 0);
  const entries = new Map;
  const childCaches = new Set;
  let currentFrame = 0;
  let totalBytes = 0;
  const disposeTimestamps = [];
  let churnPaused = false;
  function acquire(key, loader, opts = {}) {
    const existing = entries.get(key);
    if (existing !== undefined) {
      existing.refcount++;
      existing.lastTouchedFrame = currentFrame;
      existing.zeroSinceFrame = null;
      return makeHandle(existing);
    }
    const promise = loader(key).then((value) => {
      entry.value = value;
      entry.error = null;
      return value;
    }, (err) => {
      entry.error = err;
      throw err;
    });
    const entry = {
      key,
      value: undefined,
      promise,
      refcount: 1,
      lastTouchedFrame: currentFrame,
      zeroSinceFrame: null,
      ttlFrames: opts.ttlFrames ?? baseTtl,
      priority: opts.priority ?? 1,
      bytes: opts.bytes ?? 0,
      disposer: disposer ?? null,
      error: null
    };
    entries.set(key, entry);
    if (entry.bytes > 0)
      totalBytes += entry.bytes;
    return makeHandle(entry);
  }
  function release(entry) {
    if (entry.refcount <= 0)
      return;
    entry.refcount--;
    if (entry.refcount === 0) {
      entry.zeroSinceFrame = currentFrame;
      recordDispose();
    }
  }
  function disposeEntry(entry) {
    if (entry.disposer && entry.value !== undefined) {
      try {
        entry.disposer(entry.value);
      } catch {}
    }
    if (entry.bytes > 0)
      totalBytes -= entry.bytes;
    entries.delete(entry.key);
  }
  function recordDispose() {
    const now = externalNow();
    disposeTimestamps.push(now);
    const cutoff = now - churnWindowMs;
    while (disposeTimestamps.length > 0 && disposeTimestamps[0] < cutoff) {
      disposeTimestamps.shift();
    }
    if (disposeTimestamps.length > churnThreshold) {
      churnPaused = true;
    }
  }
  function tick() {
    currentFrame++;
    const now = externalNow();
    const cutoff = now - churnWindowMs;
    while (disposeTimestamps.length > 0 && disposeTimestamps[0] < cutoff) {
      disposeTimestamps.shift();
    }
    if (disposeTimestamps.length <= churnThreshold) {
      churnPaused = false;
    }
    if (churnPaused)
      return;
    for (const entry of entries.values()) {
      if (entry.refcount === 0 && entry.zeroSinceFrame !== null) {
        const age = currentFrame - entry.zeroSinceFrame;
        if (age >= entry.ttlFrames) {
          disposeEntry(entry);
        }
      }
    }
    if (totalBytes > maxBytes) {
      const idle = [];
      for (const entry of entries.values()) {
        if (entry.refcount === 0)
          idle.push(entry);
      }
      idle.sort((a, b) => a.priority - b.priority || a.lastTouchedFrame - b.lastTouchedFrame);
      for (const entry of idle) {
        if (totalBytes <= maxBytes)
          break;
        disposeEntry(entry);
      }
    }
  }
  function flush() {
    for (const entry of entries.values()) {
      disposeEntry(entry);
    }
    entries.clear();
  }
  function scope() {
    const ownedHandles = [];
    let disposed = false;
    const child = {
      acquire(key, loader, opts) {
        if (disposed)
          throw new Error("AssetCache.scope: scope disposed");
        const h = acquire(key, loader, opts);
        ownedHandles.push(h);
        return h;
      },
      tick() {
        tick();
      },
      flush() {
        flush();
      },
      scope() {
        return scope();
      },
      stats() {
        return stats();
      },
      dispose() {
        if (disposed)
          return;
        disposed = true;
        for (const h of ownedHandles)
          h.release();
        ownedHandles.length = 0;
      },
      get size() {
        return entries.size;
      },
      get bytes() {
        return totalBytes;
      }
    };
    childCaches.add(child);
    return child;
  }
  function stats() {
    let refcounted = 0;
    let idle = 0;
    for (const e of entries.values()) {
      if (e.refcount > 0)
        refcounted++;
      else
        idle++;
    }
    return { size: entries.size, refcounted, idle, bytes: totalBytes };
  }
  function dispose() {
    flush();
    for (const child of childCaches)
      child.dispose();
    childCaches.clear();
  }
  function makeHandle(entry) {
    let released = false;
    return {
      get value() {
        return entry.value;
      },
      get ready() {
        return entry.promise;
      },
      release() {
        if (released)
          return;
        released = true;
        release(entry);
      },
      dispose() {
        released = true;
        disposeEntry(entry);
      }
    };
  }
  return {
    acquire,
    tick,
    flush,
    scope,
    stats,
    dispose,
    get size() {
      return entries.size;
    },
    get bytes() {
      return totalBytes;
    },
    set bytes(v) {
      totalBytes = v;
    }
  };
}
// packages/kit/src/rectPacker.ts
function createRectPacker(width, height, options = {}) {
  const algorithm = options.algorithm ?? "shelf";
  const padding = options.padding ?? 0;
  let usedArea = 0;
  let shelfX = padding;
  let shelfY = padding;
  let shelfRowHeight = 0;
  let freeList = null;
  function pack(items) {
    if (algorithm === "shelf")
      return packShelf(items);
    return packMaxRects(items);
  }
  function packShelf(items) {
    const sorted = [...items].sort((a, b) => b.h - a.h || b.w - a.w);
    const slots = [];
    const startX = shelfX;
    const startY = shelfY;
    const startRowHeight = shelfRowHeight;
    const startArea = usedArea;
    for (const item of sorted) {
      const w = item.w + padding * 2;
      const h = item.h + padding * 2;
      if (shelfX + w > width + padding) {
        shelfY += shelfRowHeight;
        shelfX = padding;
        shelfRowHeight = 0;
        if (shelfX + w > width + padding) {
          shelfX = startX;
          shelfY = startY;
          shelfRowHeight = startRowHeight;
          usedArea = startArea;
          return null;
        }
      }
      if (shelfY + h > height + padding) {
        shelfX = startX;
        shelfY = startY;
        shelfRowHeight = startRowHeight;
        usedArea = startArea;
        return null;
      }
      slots.push({ id: item.id, x: shelfX, y: shelfY, w: item.w, h: item.h });
      usedArea += item.w * item.h;
      shelfX += w;
      shelfRowHeight = Math.max(shelfRowHeight, h);
    }
    return slots;
  }
  function packMaxRects(items) {
    if (freeList === null) {
      freeList = [{ x: padding, y: padding, w: width - padding * 2, h: height - padding * 2 }];
    }
    const free = freeList;
    const slots = [];
    const sorted = [...items].sort((a, b) => b.w * b.h - a.w * a.h);
    const backup = free.map((r) => ({ x: r.x, y: r.y, w: r.w, h: r.h }));
    const startArea = usedArea;
    const fail = () => {
      free.length = 0;
      for (const r of backup)
        free.push(r);
      usedArea = startArea;
      return null;
    };
    for (const item of sorted) {
      const w = item.w + padding * 2;
      const h = item.h + padding * 2;
      let best = null;
      for (const rect of free) {
        if (rect.w >= w && rect.h >= h) {
          const shortSide = Math.min(rect.w - w, rect.h - h);
          const longSide = Math.max(rect.w - w, rect.h - h);
          const score = shortSide * 1000 + longSide;
          if (best === null || score < best.score) {
            best = { rect, score };
          }
        }
      }
      if (best === null)
        return fail();
      const chosen = best.rect;
      slots.push({ id: item.id, x: chosen.x + padding, y: chosen.y + padding, w: item.w, h: item.h });
      usedArea += item.w * item.h;
      const newFree = [];
      for (const rect of free) {
        if (!intersects(rect, chosen, w, h)) {
          newFree.push(rect);
          continue;
        }
        for (const part of splitRect(rect, { x: chosen.x, y: chosen.y, w, h })) {
          if (part.w > 0 && part.h > 0)
            newFree.push(part);
        }
      }
      free.length = 0;
      outer:
        for (let i = 0;i < newFree.length; i++) {
          for (let j = 0;j < newFree.length; j++) {
            if (i === j)
              continue;
            if (contains(newFree[j], newFree[i]))
              continue outer;
          }
          free.push(newFree[i]);
        }
    }
    return slots;
  }
  function intersects(a, b, bw, bh) {
    return !(b.x >= a.x + a.w || b.x + bw <= a.x || b.y >= a.y + a.h || b.y + bh <= a.y);
  }
  function splitRect(free, used) {
    const result = [];
    if (used.x > free.x)
      result.push({ x: free.x, y: free.y, w: used.x - free.x, h: free.h });
    if (used.x + used.w < free.x + free.w)
      result.push({ x: used.x + used.w, y: free.y, w: free.x + free.w - (used.x + used.w), h: free.h });
    if (used.y > free.y)
      result.push({ x: free.x, y: free.y, w: free.w, h: used.y - free.y });
    if (used.y + used.h < free.y + free.h)
      result.push({ x: free.x, y: used.y + used.h, w: free.w, h: free.y + free.h - (used.y + used.h) });
    return result;
  }
  function contains(outer, inner) {
    return outer.x <= inner.x && outer.y <= inner.y && outer.x + outer.w >= inner.x + inner.w && outer.y + outer.h >= inner.y + inner.h;
  }
  return {
    pack,
    get usedArea() {
      return usedArea;
    },
    get width() {
      return width;
    },
    get height() {
      return height;
    }
  };
}
// packages/kit/src/textureView.ts
function createTextureView(parent, descriptor = {}) {
  const origin = descriptor.origin ?? { x: 0, y: 0 };
  const size = descriptor.size ?? { width: parent.width, height: parent.height };
  const w = Math.max(1, size.width);
  const h = Math.max(1, size.height);
  if (origin.x < 0 || origin.y < 0 || origin.x + w > parent.width || origin.y + h > parent.height) {
    throw new RangeError(`TextureView: region (${origin.x},${origin.y}+${w}x${h}) does not fit into texture ${parent.width}x${parent.height}`);
  }
  const u0 = origin.x / parent.width;
  const v0 = origin.y / parent.height;
  const u1 = (origin.x + w) / parent.width;
  const v1 = (origin.y + h) / parent.height;
  let disposed = false;
  return {
    textureId: parent.textureId,
    uvOffset: [u0, v0],
    uvScale: [u1 - u0, v1 - v0],
    width: w,
    height: h,
    dispose() {
      disposed = true;
    },
    get [Symbol.toStringTag]() {
      return disposed ? "TextureView(disposed)" : "TextureView";
    }
  };
}

// packages/kit/src/atlas.ts
function createAtlas(texture, options = {}) {
  const packer = createRectPacker(texture.width, texture.height, options.packer ?? { algorithm: "shelf" });
  const slotById = new Map;
  let disposed = false;
  function resolve(slot) {
    const s = typeof slot === "string" ? slotById.get(slot) : slot;
    if (s === undefined || s === null) {
      throw new Error(`Atlas: slot "${typeof slot === "string" ? slot : slot.id}" is not packed into this atlas`);
    }
    return s;
  }
  return {
    texture,
    width: texture.width,
    height: texture.height,
    pack(items) {
      requireAlive();
      const slots = packer.pack(items);
      if (slots === null)
        return null;
      for (const s of slots)
        slotById.set(s.id, s);
      return slots;
    },
    upload(slot, source, uploadOptions) {
      requireAlive();
      const s = resolve(slot);
      texture.uploadSubImage(s.x, s.y, source, uploadOptions);
    },
    view(slot) {
      requireAlive();
      const s = resolve(slot);
      return createTextureView(texture, { origin: { x: s.x, y: s.y }, size: { width: s.w, height: s.h } });
    },
    slot(id) {
      return slotById.get(id) ?? null;
    },
    slots() {
      return [...slotById.values()];
    },
    dispose() {
      if (disposed)
        return;
      disposed = true;
      texture.dispose();
    }
  };
  function requireAlive() {
    if (disposed)
      throw new Error("Atlas: already disposed — create a new atlas");
  }
}
// packages/kit/src/mipStreamer.ts
function createMipStreamer(options = {}) {
  const minSize = options.minMipSize ?? 4;
  const useImageBitmap = options.useImageBitmap ?? true;
  const maxLevels = options.maxLevels ?? Number.POSITIVE_INFINITY;
  async function streamProgressive(tex, source) {
    const w = tex.width;
    const h = tex.height;
    const minDim = Math.min(w, h);
    let levels = 0;
    let d = minDim;
    while (d > minSize && levels < maxLevels) {
      d = Math.floor(d / 2);
      levels++;
    }
    levels = Math.max(0, levels);
    const srcW = source.width;
    const srcH = source.height;
    for (let level = levels;level >= 0; level--) {
      const scale = 1 / Math.pow(2, level);
      const targetW = Math.max(1, Math.floor(w * scale));
      const targetH = Math.max(1, Math.floor(h * scale));
      if (targetW === srcW && targetH === srcH) {
        tex.uploadMip(level, source);
        continue;
      }
      const downsampled = await downsample(source, targetW, targetH, useImageBitmap);
      tex.uploadMip(level, downsampled);
      if (downsampled !== source && typeof downsampled.close === "function") {
        downsampled.close();
      }
    }
  }
  return {
    streamProgressive
  };
}
async function downsample(source, w, h, useImageBitmap) {
  if (useImageBitmap && source instanceof ImageBitmap) {
    return createImageBitmap(source, { resizeWidth: w, resizeHeight: h, resizeQuality: "medium" });
  }
  const canvas = createCanvas2D(w, h);
  const ctx = canvas.getContext("2d");
  if (!ctx)
    throw new Error("MipStreamer: 2d context unavailable");
  ctx.drawImage(source, 0, 0, w, h);
  return canvas;
}
function createCanvas2D(w, h) {
  if (typeof OffscreenCanvas !== "undefined") {
    return new OffscreenCanvas(w, h);
  }
  if (typeof document !== "undefined") {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    return c;
  }
  throw new Error("MipStreamer: neither OffscreenCanvas nor document for a canvas is available");
}
// packages/kit/src/batchCommand.ts
function typeSize(t) {
  switch (t) {
    case "mat4":
      return 16;
    case "vec4":
      return 4;
    case "vec3":
      return 3;
    case "vec2":
      return 2;
    case "float":
      return 1;
    case "int":
      return 1;
  }
}
var batchIdCounter = 1;
function batchCommand(spec) {
  if (spec.instance === undefined) {
    throw new Error("batchCommand: spec.instance is required — that is the whole point of a batch");
  }
  const instanceAttrs = Object.entries(spec.instance);
  const totalComponents = instanceAttrs.reduce((sum, [, attr]) => sum + typeSize(attr.type), 0);
  const id = batchIdCounter++;
  return {
    id,
    recordInstances(instances, _recorder) {
      if (instances.length === 0)
        return;
      const buffer = new Float32Array(instances.length * totalComponents);
      let offset = 0;
      for (const inst of instances) {
        for (const [name, attr] of instanceAttrs) {
          const value = inst[name];
          if (value === undefined) {
            throw new TypeError(`batchCommand: instance missing field "${name}"`);
          }
          writeValue(buffer, offset, value, attr.type);
          offset += typeSize(attr.type);
        }
      }
      const mergedAttributes = {
        ...spec.attributes
      };
      const _props = {
        uniforms: {
          ...spec.uniforms,
          u_instance_data: buffer,
          u_instance_count: instances.length
        },
        attributes: mergedAttributes,
        textures: spec.textures,
        pipeline: spec.pipeline,
        count: spec.count
      };
    }
  };
}
function writeValue(buf, offset, value, _type) {
  if (typeof value === "number") {
    buf[offset] = value;
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0;i < value.length; i++)
      buf[offset + i] = value[i];
    return;
  }
  if (value && typeof value === "object" && "length" in value) {
    const arr = value;
    for (let i = 0;i < arr.length; i++)
      buf[offset + i] = arr[i];
    return;
  }
  throw new TypeError(`batchCommand: failed to write a value of type ${typeof value}`);
}
// packages/math/src/mat4.ts
function mat4Perspective(out, fovy, aspect, near, far) {
  const f = 1 / Math.tan(fovy / 2);
  out.fill(0);
  out[0] = f / aspect;
  out[5] = f;
  out[10] = (far + near) / (near - far);
  out[11] = -1;
  out[14] = 2 * far * near / (near - far);
  return out;
}
function mat4Multiply(out, a, b) {
  const a0 = a[0], a1 = a[1], a2 = a[2], a3 = a[3];
  const a4 = a[4], a5 = a[5], a6 = a[6], a7 = a[7];
  const a8 = a[8], a9 = a[9], a10 = a[10], a11 = a[11];
  const a12 = a[12], a13 = a[13], a14 = a[14], a15 = a[15];
  for (let col = 0;col < 4; col++) {
    const b0 = b[col * 4];
    const b1 = b[col * 4 + 1];
    const b2 = b[col * 4 + 2];
    const b3 = b[col * 4 + 3];
    out[col * 4] = a0 * b0 + a4 * b1 + a8 * b2 + a12 * b3;
    out[col * 4 + 1] = a1 * b0 + a5 * b1 + a9 * b2 + a13 * b3;
    out[col * 4 + 2] = a2 * b0 + a6 * b1 + a10 * b2 + a14 * b3;
    out[col * 4 + 3] = a3 * b0 + a7 * b1 + a11 * b2 + a15 * b3;
  }
  return out;
}
// packages/math/src/mat4Ext.ts
function mat4LookAt(out, eyeX, eyeY, eyeZ, centerX, centerY, centerZ, upX, upY, upZ) {
  let zx = eyeX - centerX, zy = eyeY - centerY, zz = eyeZ - centerZ;
  let len = Math.sqrt(zx * zx + zy * zy + zz * zz) || 1;
  zx /= len;
  zy /= len;
  zz /= len;
  let xx = upY * zz - upZ * zy;
  let xy = upZ * zx - upX * zz;
  let xz = upX * zy - upY * zx;
  len = Math.sqrt(xx * xx + xy * xy + xz * xz);
  if (len) {
    xx /= len;
    xy /= len;
    xz /= len;
  }
  const yx = zy * xz - zz * xy;
  const yy = zz * xx - zx * xz;
  const yz = zx * xy - zy * xx;
  out[0] = xx;
  out[1] = yx;
  out[2] = zx;
  out[3] = 0;
  out[4] = xy;
  out[5] = yy;
  out[6] = zy;
  out[7] = 0;
  out[8] = xz;
  out[9] = yz;
  out[10] = zz;
  out[11] = 0;
  out[12] = -(xx * eyeX + xy * eyeY + xz * eyeZ);
  out[13] = -(yx * eyeX + yy * eyeY + yz * eyeZ);
  out[14] = -(zx * eyeX + zy * eyeY + zz * eyeZ);
  out[15] = 1;
  return out;
}
function mat4Ortho(out, left, right, bottom, top, near, far) {
  const lr = 1 / (left - right);
  const bt = 1 / (bottom - top);
  const nf = 1 / (near - far);
  out[0] = -2 * lr;
  out[1] = 0;
  out[2] = 0;
  out[3] = 0;
  out[4] = 0;
  out[5] = -2 * bt;
  out[6] = 0;
  out[7] = 0;
  out[8] = 0;
  out[9] = 0;
  out[10] = 2 * nf;
  out[11] = 0;
  out[12] = (left + right) * lr;
  out[13] = (top + bottom) * bt;
  out[14] = (far + near) * nf;
  out[15] = 1;
  return out;
}
// packages/kit/src/shadows.ts
function createLightFrame(arena, _name = "light") {
  const dir = arena.alloc("vec4", "frame");
  const color = arena.alloc("vec4", "frame");
  const shadowMat = arena.alloc("mat4", "frame");
  const params = arena.alloc("vec4", "frame");
  return {
    dir,
    color,
    shadowMat,
    params,
    setDir(x, y, z) {
      const len = Math.sqrt(x * x + y * y + z * z) || 1;
      arena.frame.writeVec4(dir, x / len, y / len, z / len, 0);
    },
    setColor(r, g, b, ambient) {
      arena.frame.writeVec4(color, r, g, b, ambient);
    },
    setShadowMat(m) {
      for (let i = 0;i < 16; i++) {
        arena.frame.writeFloat({ offset: shadowMat.offset + i * 4, size: 4 }, m[i] ?? 0);
      }
    },
    setParams(texel, bias, strength, radius) {
      arena.frame.writeVec4(params, texel, bias, strength, radius);
    }
  };
}
function lightOrthoVP(out, dirX, dirY, dirZ, centerX, centerY, centerZ, extent, near, far) {
  const len = Math.sqrt(dirX * dirX + dirY * dirY + dirZ * dirZ) || 1;
  const dx = dirX / len;
  const dy = dirY / len;
  const dz = dirZ / len;
  const eyeX = centerX - dx * (near + far) * 0.5;
  const eyeY = centerY - dy * (near + far) * 0.5;
  const eyeZ = centerZ - dz * (near + far) * 0.5;
  const adx = Math.abs(dx);
  const ady = Math.abs(dy);
  const adz = Math.abs(dz);
  let upX;
  let upY;
  let upZ;
  if (ady > adx && ady > adz) {
    upX = 1;
    upY = 0;
    upZ = 0;
  } else if (adz >= adx && adz > ady) {
    upX = 0;
    upY = 1;
    upZ = 0;
  } else {
    upX = 0;
    upY = 0;
    upZ = 1;
  }
  const view = new Float32Array(16);
  mat4LookAt(view, eyeX, eyeY, eyeZ, centerX, centerY, centerZ, upX, upY, upZ);
  const proj = new Float32Array(16);
  mat4Ortho(proj, -extent, extent, -extent, extent, near, far);
  mat4Multiply(out, proj, view);
  return out;
}
var PCF_GLSL = `
float runeShadowSample(vec3 world) {
  if (u_shadowParams.z < 0.001) return 1.0;
  vec4 sc = u_shadowMat * vec4(world, 1.0);
  vec3 s = sc.xyz / sc.w;
  if (s.x < 0.0 || s.x > 1.0 || s.y < 0.0 || s.y > 1.0 || s.z > 1.0) return 1.0;
  float lit = 0.0;
  float r = u_shadowParams.w;
  for (int dy = -1; dy <= 1; dy++) {
    for (int dx = -1; dx <= 1; dx++) {
      vec2 off = vec2(float(dx), float(dy)) * u_shadowParams.x * r;
      float d = texture(u_shadowMap, s.xy + off).r;
      lit += (s.z - u_shadowParams.y > d) ? 0.0 : 1.0;
    }
  }
  lit /= 9.0;
  return mix(1.0, lit, u_shadowParams.z);
}`;
var PCF_WGSL = `
fn runeShadowSample(world: vec3<f32>) -> f32 {
  if (u_shadowParams.z < 0.001) { return 1.0; }
  let sc = u_shadowMat * vec4<f32>(world, 1.0);
  let s = sc.xyz / sc.w;
  if (s.x < 0.0 || s.x > 1.0 || s.y < 0.0 || s.y > 1.0 || s.z > 1.0) { return 1.0; }
  var lit = 0.0;
  let r = u_shadowParams.w;
  for (var dy = -1; dy <= 1; dy = dy + 1) {
    for (var dx = -1; dx <= 1; dx = dx + 1) {
      let off = vec2<f32>(f32(dx), f32(dy)) * u_shadowParams.x * r;
      let d = textureSample(u_shadowMap, u_shadowSamp, s.xy + off);
      lit = lit + select(1.0, 0.0, s.z - u_shadowParams.y > d);
    }
  }
  lit = lit / 9.0;
  return mix(1.0, lit, u_shadowParams.z);
}`;
// packages/core/src/uniforms/arena.ts
function laneChanged(next, cur) {
  if (next !== next && cur !== cur)
    return false;
  return Math.fround(next) !== cur;
}
var TYPE_BYTES = {
  float: 4,
  int: 4,
  uint: 4,
  bool: 4,
  vec2: 8,
  vec3: 12,
  vec4: 16,
  ivec2: 8,
  ivec3: 12,
  ivec4: 16,
  uvec2: 8,
  uvec3: 12,
  uvec4: 16,
  bvec2: 8,
  bvec3: 12,
  bvec4: 16,
  mat2: 16,
  mat3: 48,
  mat4: 64
};
function createUniformArena(floats = 1 << 16) {
  const buffer = new Float32Array(floats);
  const bytes = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  const slots = [];
  const bases = [];
  let cursor = 0;
  let lastHit = 0;
  const dirtyList = [];
  function markDirty(slot) {
    if (slot.dirty)
      return;
    slot.dirty = true;
    if (slot.listed)
      return;
    slot.listed = true;
    dirtyList.push(slot);
  }
  function alloc(sizeOrType) {
    if (typeof sizeOrType === "string") {
      const byteSize = TYPE_BYTES[sizeOrType];
      if (byteSize === undefined)
        throw new Error(`rune: unknown uniform type "${sizeOrType}"`);
      return allocBytes(byteSize);
    }
    return allocFloats(sizeOrType);
  }
  function allocFloats(size) {
    if (cursor + size > floats)
      throw new Error(`rune: uniform arena overflowed (${floats} float)`);
    const slot = { base: cursor, size, dirty: true };
    cursor += size;
    bases.push(slot.base);
    slots.push(slot);
    dirtyList.push(slot);
    return slot;
  }
  function allocBytes(byteSize) {
    const size = byteSize / 4;
    if (cursor + size > floats)
      throw new Error(`rune: uniform arena overflowed (${floats} float)`);
    const slot = { base: cursor, size, dirty: true };
    cursor += size;
    bases.push(slot.base);
    slots.push(slot);
    dirtyList.push(slot);
    return { offset: slot.base * 4, size: byteSize };
  }
  function write(slot, values) {
    let changed = false;
    if (typeof values === "number") {
      const next = values;
      if (next !== next && buffer[slot.base] !== buffer[slot.base])
        return false;
      if (Math.fround(next) !== buffer[slot.base]) {
        buffer[slot.base] = next;
        changed = true;
      }
    } else if (values instanceof Float32Array) {
      return writeF32(slot, values);
    } else {
      const first = values[0];
      if (first !== null && first !== undefined && typeof first === "object" && (Array.isArray(first) || ArrayBuffer.isView(first))) {
        return writeRows(slot, values);
      }
      for (let at = 0;at < slot.size; at++) {
        const next = values[at] ?? 0;
        const cur = buffer[slot.base + at];
        if (next !== next && cur !== cur)
          continue;
        if (Math.fround(next) !== cur) {
          buffer[slot.base + at] = next;
          changed = true;
        }
      }
    }
    if (changed)
      markDirty(slot);
    return changed;
  }
  function writeF32(slot, values) {
    let changed = false;
    const base = slot.base;
    const n = slot.size;
    let at = 0;
    for (;at + 4 <= n; at += 4) {
      let b = base + at;
      let next = values[at];
      let cur = buffer[b];
      if (next !== cur && !(next !== next && cur !== cur)) {
        buffer[b] = next;
        changed = true;
      }
      next = values[at + 1];
      cur = buffer[b + 1];
      if (next !== cur && !(next !== next && cur !== cur)) {
        buffer[b + 1] = next;
        changed = true;
      }
      next = values[at + 2];
      cur = buffer[b + 2];
      if (next !== cur && !(next !== next && cur !== cur)) {
        buffer[b + 2] = next;
        changed = true;
      }
      next = values[at + 3];
      cur = buffer[b + 3];
      if (next !== cur && !(next !== next && cur !== cur)) {
        buffer[b + 3] = next;
        changed = true;
      }
    }
    for (;at < n; at++) {
      const next = values[at];
      const cur = buffer[base + at];
      if (next !== cur && !(next !== next && cur !== cur)) {
        buffer[base + at] = next;
        changed = true;
      }
    }
    if (changed)
      markDirty(slot);
    return changed;
  }
  function writeRows(slot, rows) {
    let changed = false;
    let lane = 0;
    const base = slot.base;
    const size = slot.size;
    const rowEnd = rows.length;
    for (let row = 0;row < rowEnd && lane < size; row++) {
      const r = rows[row];
      if (r !== null && r !== undefined && typeof r === "object" && (Array.isArray(r) || ArrayBuffer.isView(r))) {
        const entries = r;
        for (let j = 0;j < entries.length && lane < size; j++) {
          const next = entries[j] ?? 0;
          const cur = buffer[base + lane];
          if (!(next !== next && cur !== cur) && Math.fround(next) !== cur) {
            buffer[base + lane] = next;
            changed = true;
          }
          lane++;
        }
      } else {
        const next = typeof r === "number" ? r : r ?? 0;
        const cur = buffer[base + lane];
        if (!(next !== next && cur !== cur) && Math.fround(next) !== cur) {
          buffer[base + lane] = next;
          changed = true;
        }
        lane++;
      }
    }
    for (;lane < size; lane++) {
      const cur = buffer[base + lane];
      if (cur !== 0) {
        buffer[base + lane] = 0;
        changed = true;
      }
    }
    if (changed)
      markDirty(slot);
    return changed;
  }
  function slotAt(floatIndex) {
    const hit = slots[lastHit];
    if (hit !== undefined && floatIndex >= hit.base && floatIndex < hit.base + hit.size)
      return hit;
    if (bases.length === 0)
      return null;
    let low = 0;
    let high = bases.length - 1;
    let found = -1;
    while (low <= high) {
      const mid = low + high >>> 1;
      if (bases[mid] <= floatIndex) {
        found = mid;
        low = mid + 1;
      } else {
        high = mid - 1;
      }
    }
    if (found === -1)
      return null;
    const owner = slots[found];
    if (floatIndex >= owner.base + owner.size)
      return null;
    lastHit = found;
    return owner;
  }
  function byteOffsetOf(slot) {
    return typeof slot === "number" ? slot : slot.offset;
  }
  function writeFloat(slot, value) {
    const offset = byteOffsetOf(slot);
    if (offset % 4 !== 0 || offset < 0 || offset >= buffer.byteLength) {
      throw new Error(`rune: writeFloat — invalid offset ${offset}`);
    }
    const floatIndex = offset >> 2;
    if (value !== value && buffer[floatIndex] !== buffer[floatIndex])
      return;
    if (Math.fround(value) !== buffer[floatIndex]) {
      buffer[floatIndex] = value;
      const owner = slotAt(floatIndex);
      if (owner !== null)
        markDirty(owner);
    }
  }
  function readFloat(slot, index = 0) {
    const offset = byteOffsetOf(slot);
    return buffer[(offset >> 2) + index];
  }
  function floatIndexOf(slot) {
    return "base" in slot ? slot.base : slot.offset >> 2;
  }
  function writeVec4(slot, x, y, z, w) {
    const base = floatIndexOf(slot);
    let changed = false;
    if (laneChanged(x, buffer[base])) {
      buffer[base] = x;
      changed = true;
    }
    if (laneChanged(y, buffer[base + 1])) {
      buffer[base + 1] = y;
      changed = true;
    }
    if (laneChanged(z, buffer[base + 2])) {
      buffer[base + 2] = z;
      changed = true;
    }
    if (laneChanged(w, buffer[base + 3])) {
      buffer[base + 3] = w;
      changed = true;
    }
    if (changed) {
      const owner = slotAt(base);
      if (owner !== null)
        markDirty(owner);
    }
  }
  function isDirty(slot) {
    const owner = slotAt(floatIndexOf(slot));
    return owner !== null && owner.dirty;
  }
  function dirtySlots() {
    return slots.filter((slot) => slot.dirty);
  }
  const dirtyRangesOut = [];
  function dirtyRangesWalk() {
    let write2 = 0;
    for (let at = 0;at < slots.length; at++) {
      const slot = slots[at];
      if (!slot.dirty)
        continue;
      const from = slot.base * 4;
      const to = (slot.base + slot.size) * 4;
      const last = write2 > 0 ? dirtyRangesOut[write2 - 1] : undefined;
      if (last !== undefined && from <= last.to) {
        if (to > last.to)
          last.to = to;
      } else {
        if (write2 < dirtyRangesOut.length) {
          const reuse = dirtyRangesOut[write2];
          reuse.from = from;
          reuse.to = to;
        } else {
          dirtyRangesOut.push({ from, to });
        }
        write2++;
      }
    }
    dirtyRangesOut.length = write2;
    return dirtyRangesOut;
  }
  function dirtyRanges() {
    const list = dirtyList;
    if (list.length * 10 >= slots.length * 9)
      return dirtyRangesWalk();
    let ascending = true;
    let prevBase = -1;
    for (let i = 0;i < list.length; i++) {
      const slot = list[i];
      if (!slot.dirty)
        continue;
      if (slot.base < prevBase)
        ascending = false;
      else
        prevBase = slot.base;
    }
    if (!ascending)
      return dirtyRangesWalk();
    let write2 = 0;
    for (let i = 0;i < list.length; i++) {
      const slot = list[i];
      if (!slot.dirty)
        continue;
      const from = slot.base * 4;
      const to = (slot.base + slot.size) * 4;
      const last = write2 > 0 ? dirtyRangesOut[write2 - 1] : undefined;
      if (last !== undefined && from <= last.to) {
        if (to > last.to)
          last.to = to;
      } else {
        if (write2 < dirtyRangesOut.length) {
          const reuse = dirtyRangesOut[write2];
          reuse.from = from;
          reuse.to = to;
        } else {
          dirtyRangesOut.push({ from, to });
        }
        write2++;
      }
    }
    dirtyRangesOut.length = write2;
    return dirtyRangesOut;
  }
  function importBytes(from, source) {
    if (source.byteLength === 0)
      return;
    if (from < 0 || from + source.byteLength > buffer.byteLength) {
      throw new Error("rune: importBytes goes out of the arena bounds");
    }
    bytes.set(source, from);
    const fromFloat = from >> 2;
    const toFloat = from + source.byteLength + 3 >> 2;
    let low = 0;
    let high = slots.length;
    while (low < high) {
      const mid = low + high >>> 1;
      if (bases[mid] + slots[mid].size > fromFloat)
        high = mid;
      else
        low = mid + 1;
    }
    for (let at = low;at < slots.length; at++) {
      const slot = slots[at];
      if (slot.base >= toFloat)
        break;
      markDirty(slot);
    }
  }
  function clearDirty() {
    for (let i = 0;i < dirtyList.length; i++) {
      dirtyList[i].dirty = false;
      dirtyList[i].listed = false;
    }
    dirtyList.length = 0;
  }
  function used() {
    return cursor;
  }
  return {
    buffer,
    get bytes() {
      return bytes;
    },
    alloc,
    write,
    writeF32,
    writeFloat,
    readFloat,
    writeVec4,
    isDirty,
    dirtySlots,
    dirtyRanges,
    importBytes,
    clearDirty,
    used,
    get usedBytes() {
      return cursor * 4;
    }
  };
}
// packages/core/src/uniforms/frequencyArena.ts
function createFrequencyArena(frameBytes = 4096, drawBytes = 1 << 16) {
  const frame = createUniformArena(frameBytes);
  const draw = createUniformArena(drawBytes);
  return {
    frame,
    draw,
    alloc(type, frequency) {
      return frequency === "frame" ? frame.alloc(type) : draw.alloc(type);
    },
    frameRanges: () => frame.dirtyRanges(),
    drawRanges: () => draw.dirtyRanges(),
    clearDirty: () => {
      frame.clearDirty();
      draw.clearDirty();
    }
  };
}
// packages/core/src/transport/seqlock.ts
var MAX_READ_ATTEMPTS = 1 << 16;
var atomicsViews = new WeakMap;
// packages/core/src/transport/transport.ts
var byteOffsetCache = new WeakMap;
// packages/core/src/shader/glslReflect.ts
var reflectionCache = new Map;
// packages/core/src/shader/wgslReflect.ts
var reflectionCache2 = new Map;
// packages/core/src/formats.ts
function unorm(channels, bytesPerChannel, srgb = false) {
  return {
    texelBytes: channels * bytesPerChannel,
    blockWidth: 1,
    blockHeight: 1,
    blockBytes: channels * bytesPerChannel,
    srgb,
    kind: "color",
    numeric: "unorm",
    channels,
    sampleType: "float",
    family: "uncompressed"
  };
}
function snorm(channels, bytesPerChannel) {
  return {
    texelBytes: channels * bytesPerChannel,
    blockWidth: 1,
    blockHeight: 1,
    blockBytes: channels * bytesPerChannel,
    srgb: false,
    kind: "color",
    numeric: "snorm",
    channels,
    sampleType: "float",
    family: "uncompressed"
  };
}
function intFormat(channels, bytesPerChannel, signed) {
  return {
    texelBytes: channels * bytesPerChannel,
    blockWidth: 1,
    blockHeight: 1,
    blockBytes: channels * bytesPerChannel,
    srgb: false,
    kind: "color",
    numeric: signed ? "sint" : "uint",
    channels,
    sampleType: signed ? "sint" : "uint",
    family: "uncompressed"
  };
}
function floatFormat(channels, bytesPerChannel) {
  return {
    texelBytes: channels * bytesPerChannel,
    blockWidth: 1,
    blockHeight: 1,
    blockBytes: channels * bytesPerChannel,
    srgb: false,
    kind: "color",
    numeric: "float",
    channels,
    sampleType: "float",
    family: "uncompressed"
  };
}
function packed(numeric, channels, texelBytes, sampleType = "float") {
  return {
    texelBytes,
    blockWidth: 1,
    blockHeight: 1,
    blockBytes: texelBytes,
    srgb: false,
    kind: "color",
    numeric,
    channels,
    sampleType,
    family: "uncompressed"
  };
}
function compressed(family, blockWidth, blockHeight, blockBytes, srgb, channels, numeric = "unorm") {
  return {
    texelBytes: 0,
    blockWidth,
    blockHeight,
    blockBytes,
    srgb,
    kind: "color",
    numeric,
    channels,
    sampleType: "float",
    family
  };
}
function depthFormat(kind, texelBytes) {
  return {
    texelBytes,
    blockWidth: 1,
    blockHeight: 1,
    blockBytes: texelBytes,
    srgb: false,
    kind,
    numeric: "float",
    channels: 0,
    sampleType: "depth",
    family: "uncompressed"
  };
}
var TEXTURE_FORMATS = {
  r8unorm: unorm(1, 1),
  r8snorm: snorm(1, 1),
  r8uint: intFormat(1, 1, false),
  r8sint: intFormat(1, 1, true),
  rg8unorm: unorm(2, 1),
  rg8snorm: snorm(2, 1),
  rg8uint: intFormat(2, 1, false),
  rg8sint: intFormat(2, 1, true),
  rgba8unorm: unorm(4, 1),
  "rgba8unorm-srgb": unorm(4, 1, true),
  rgba8snorm: snorm(4, 1),
  rgba8uint: intFormat(4, 1, false),
  rgba8sint: intFormat(4, 1, true),
  bgra8unorm: unorm(4, 1),
  "bgra8unorm-srgb": unorm(4, 1, true),
  rgb8unorm: unorm(3, 1),
  "rgb8unorm-srgb": unorm(3, 1, true),
  rgb8snorm: snorm(3, 1),
  rgb8uint: intFormat(3, 1, false),
  rgb8sint: intFormat(3, 1, true),
  rgb565: packed("unorm", 3, 2),
  rgba4: packed("unorm", 4, 2),
  rgb5a1: packed("unorm", 4, 2),
  r16uint: intFormat(1, 2, false),
  r16sint: intFormat(1, 2, true),
  r16float: floatFormat(1, 2),
  rg16uint: intFormat(2, 2, false),
  rg16sint: intFormat(2, 2, true),
  rg16float: floatFormat(2, 2),
  rgba16uint: intFormat(4, 2, false),
  rgba16sint: intFormat(4, 2, true),
  rgba16float: floatFormat(4, 2),
  rgb16uint: intFormat(3, 2, false),
  rgb16sint: intFormat(3, 2, true),
  rgb16float: floatFormat(3, 2),
  r16unorm: unorm(1, 2),
  r16snorm: snorm(1, 2),
  rg16unorm: unorm(2, 2),
  rg16snorm: snorm(2, 2),
  rgba16unorm: unorm(4, 2),
  rgba16snorm: snorm(4, 2),
  r32uint: intFormat(1, 4, false),
  r32sint: intFormat(1, 4, true),
  r32float: floatFormat(1, 4),
  rg32uint: intFormat(2, 4, false),
  rg32sint: intFormat(2, 4, true),
  rg32float: floatFormat(2, 4),
  rgba32uint: intFormat(4, 4, false),
  rgba32sint: intFormat(4, 4, true),
  rgba32float: floatFormat(4, 4),
  rgb32uint: intFormat(3, 4, false),
  rgb32sint: intFormat(3, 4, true),
  rgb32float: floatFormat(3, 4),
  rgb10a2uint: packed("uint", 4, 4, "uint"),
  rgb10a2unorm: packed("unorm", 4, 4),
  rg11b10ufloat: packed("float", 3, 4),
  rgb9e5ufloat: packed("float", 3, 4),
  stencil8: { texelBytes: 1, blockWidth: 1, blockHeight: 1, blockBytes: 1, srgb: false, kind: "stencil", numeric: "uint", channels: 0, sampleType: "uint", family: "uncompressed" },
  depth16unorm: depthFormat("depth", 2),
  depth24plus: depthFormat("depth", 4),
  "depth24plus-stencil8": depthFormat("depth-stencil", 4),
  depth32float: depthFormat("depth", 4),
  "depth32float-stencil8": depthFormat("depth-stencil", 4),
  "bc1-rgba-unorm": compressed("bc1", 4, 4, 8, false, 4),
  "bc1-rgba-unorm-srgb": compressed("bc1", 4, 4, 8, true, 4),
  "bc2-rgba-unorm": compressed("bc2", 4, 4, 16, false, 4),
  "bc2-rgba-unorm-srgb": compressed("bc2", 4, 4, 16, true, 4),
  "bc3-rgba-unorm": compressed("bc3", 4, 4, 16, false, 4),
  "bc3-rgba-unorm-srgb": compressed("bc3", 4, 4, 16, true, 4),
  "bc4-r-unorm": compressed("bc4", 4, 4, 8, false, 1),
  "bc4-r-snorm": compressed("bc4", 4, 4, 8, false, 1, "snorm"),
  "bc5-rg-unorm": compressed("bc5", 4, 4, 16, false, 2),
  "bc5-rg-snorm": compressed("bc5", 4, 4, 16, false, 2, "snorm"),
  "bc6h-rgb-ufloat": compressed("bc6h", 4, 4, 16, false, 3, "ufloat"),
  "bc6h-rgb-float": compressed("bc6h", 4, 4, 16, false, 3, "float"),
  "bc7-rgba-unorm": compressed("bc7", 4, 4, 16, false, 4),
  "bc7-rgba-unorm-srgb": compressed("bc7", 4, 4, 16, true, 4),
  "etc2-rgb8unorm": compressed("etc2", 4, 4, 8, false, 3),
  "etc2-rgb8unorm-srgb": compressed("etc2", 4, 4, 8, true, 3),
  "etc2-rgb8a1unorm": compressed("etc2", 4, 4, 8, false, 4),
  "etc2-rgb8a1unorm-srgb": compressed("etc2", 4, 4, 8, true, 4),
  "etc2-rgba8unorm": compressed("etc2", 4, 4, 16, false, 4),
  "etc2-rgba8unorm-srgb": compressed("etc2", 4, 4, 16, true, 4),
  "eac-r11unorm": compressed("eac", 4, 4, 8, false, 1),
  "eac-r11snorm": compressed("eac", 4, 4, 8, false, 1, "snorm"),
  "eac-rg11unorm": compressed("eac", 4, 4, 16, false, 2),
  "eac-rg11snorm": compressed("eac", 4, 4, 16, false, 2, "snorm"),
  "astc-4x4-unorm": compressed("astc", 4, 4, 16, false, 4),
  "astc-4x4-unorm-srgb": compressed("astc", 4, 4, 16, true, 4),
  "astc-5x4-unorm": compressed("astc", 5, 4, 16, false, 4),
  "astc-5x4-unorm-srgb": compressed("astc", 5, 4, 16, true, 4),
  "astc-5x5-unorm": compressed("astc", 5, 5, 16, false, 4),
  "astc-5x5-unorm-srgb": compressed("astc", 5, 5, 16, true, 4),
  "astc-6x5-unorm": compressed("astc", 6, 5, 16, false, 4),
  "astc-6x5-unorm-srgb": compressed("astc", 6, 5, 16, true, 4),
  "astc-6x6-unorm": compressed("astc", 6, 6, 16, false, 4),
  "astc-6x6-unorm-srgb": compressed("astc", 6, 6, 16, true, 4),
  "astc-8x5-unorm": compressed("astc", 8, 5, 16, false, 4),
  "astc-8x5-unorm-srgb": compressed("astc", 8, 5, 16, true, 4),
  "astc-8x6-unorm": compressed("astc", 8, 6, 16, false, 4),
  "astc-8x6-unorm-srgb": compressed("astc", 8, 6, 16, true, 4),
  "astc-8x8-unorm": compressed("astc", 8, 8, 16, false, 4),
  "astc-8x8-unorm-srgb": compressed("astc", 8, 8, 16, true, 4),
  "astc-10x5-unorm": compressed("astc", 10, 5, 16, false, 4),
  "astc-10x5-unorm-srgb": compressed("astc", 10, 5, 16, true, 4),
  "astc-10x6-unorm": compressed("astc", 10, 6, 16, false, 4),
  "astc-10x6-unorm-srgb": compressed("astc", 10, 6, 16, true, 4),
  "astc-10x8-unorm": compressed("astc", 10, 8, 16, false, 4),
  "astc-10x8-unorm-srgb": compressed("astc", 10, 8, 16, true, 4),
  "astc-10x10-unorm": compressed("astc", 10, 10, 16, false, 4),
  "astc-10x10-unorm-srgb": compressed("astc", 10, 10, 16, true, 4),
  "astc-12x10-unorm": compressed("astc", 12, 10, 16, false, 4),
  "astc-12x10-unorm-srgb": compressed("astc", 12, 10, 16, true, 4),
  "astc-12x12-unorm": compressed("astc", 12, 12, 16, false, 4),
  "astc-12x12-unorm-srgb": compressed("astc", 12, 12, 16, true, 4)
};
var TEXTURE_FORMAT_IDS = Object.keys(TEXTURE_FORMATS);
// packages/core/src/noise.ts
var F3 = 1 / 3;
var G3 = 1 / 6;
var PERM = buildPerm();
var GRAD3 = new Int8Array([
  1,
  1,
  0,
  -1,
  1,
  0,
  1,
  -1,
  0,
  -1,
  -1,
  0,
  1,
  0,
  1,
  -1,
  0,
  1,
  1,
  0,
  -1,
  -1,
  0,
  -1,
  0,
  1,
  1,
  0,
  -1,
  1,
  0,
  1,
  -1,
  0,
  -1,
  -1
]);
var GRAD_OFF = new Uint8Array(512);
for (let i = 0;i < 512; i++)
  GRAD_OFF[i] = PERM[i] % 12 * 3;
function buildPerm() {
  const p = new Uint8Array(256);
  for (let i = 0;i < 256; i++)
    p[i] = i;
  let state = 2654435769;
  for (let i = 255;i > 0; i--) {
    state = Math.imul(state ^ state >>> 15, 2246822507) | 0;
    state = Math.imul(state ^ state >>> 13, 3266489909) | 0;
    const j = (state >>> 24) % (i + 1);
    const t = p[i];
    p[i] = p[j];
    p[j] = t;
  }
  const wrapped = new Uint8Array(512);
  for (let i = 0;i < 512; i++)
    wrapped[i] = p[i & 255];
  return wrapped;
}
// packages/core/src/culling.ts
var FACE_QUADS = (() => {
  const table = [];
  for (let axis = 0;axis < 3; axis++) {
    for (let frontI = 0;frontI < 2; frontI++) {
      const front = frontI === 0;
      const ids = [];
      for (let k = 0;k < 8; k++) {
        const bit = k >> axis & 1;
        if (front ? bit === 0 : bit === 1)
          ids.push(k);
      }
      table[axis * 2 + frontI] = [ids[0], ids[1], ids[3], ids[2]];
    }
  }
  return table;
})();
// packages/core/src/sort.ts
var HIST16 = new Uint32Array(65536);
var HIST11 = new Uint32Array(2048);
var BIT_F32 = new Float32Array(1);
var BIT_U32 = new Uint32Array(BIT_F32.buffer);
export {
  mat4Perspective,
  mat4Multiply,
  mat4LookAt,
  lightOrthoVP,
  createTextureView,
  createRectPacker,
  createMipStreamer,
  createLightFrame,
  createFrequencyArena,
  createAtlas,
  createAssetCache,
  batchCommand,
  PCF_WGSL,
  PCF_GLSL
};
