var __defProp = Object.defineProperty;
var __returnValue = (v) => v;
function __exportSetter(name, newValue) {
  this[name] = __returnValue.bind(null, newValue);
}
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, {
      get: all[name],
      enumerable: true,
      configurable: true,
      set: __exportSetter.bind(all, name)
    });
};
var __esm = (fn, res) => () => (fn && (res = fn(fn = 0)), res);

// packages/core/src/signal/tracking.ts
function pushCollector(sink) {
  collectors.push(sink);
}
function popCollector() {
  collectors.pop();
}
function reportRead(cell) {
  const top = collectors[collectors.length - 1];
  if (top !== undefined)
    top.push(cell);
}
var collectors;
var init_tracking = __esm(() => {
  collectors = [];
});

// packages/core/src/signal/batch.ts
function batch(run) {
  enterBatch();
  try {
    return run();
  } finally {
    exitBatch();
  }
}
function enterBatch() {
  depth++;
}
function exitBatch() {
  depth--;
  if (depth === 0) {
    depth++;
    try {
      flushPending();
    } finally {
      depth--;
    }
  }
}
function flushPending() {
  while (pending.length > 0) {
    const jobs = pending;
    pending = [];
    for (const job of jobs)
      job();
  }
}
function schedule(job) {
  if (depth === 0)
    job();
  else
    pending.push(job);
}
function inBatch() {
  return depth > 0;
}
var depth = 0, pending;
var init_batch = __esm(() => {
  pending = [];
});

// packages/core/src/signal/signal.ts
function signal(initial, _options = {}) {
  let current = initial;
  let version = 0;
  const subscribers = new Set;
  function subscribe(fn) {
    subscribers.add(fn);
    return () => subscribers.delete(fn);
  }
  function notify(snapshot) {
    if (subscribers.size === 1) {
      for (const fn of subscribers) {
        fn(snapshot);
        break;
      }
      return;
    }
    for (const fn of [...subscribers])
      fn(snapshot);
  }
  const cell = {
    get value() {
      reportRead(cell);
      return current;
    },
    set value(next) {
      if (next === current)
        return;
      current = next;
      version++;
      if (subscribers.size === 0)
        return;
      if (inBatch()) {
        const snapshot = current;
        schedule(() => notify(snapshot));
      } else {
        notify(next);
      }
    },
    peek: () => current,
    subscribe,
    get version() {
      return version;
    }
  };
  return cell;
}
var init_signal = __esm(() => {
  init_tracking();
  init_batch();
});

// packages/core/src/signal/derive.ts
function derive(compute) {
  let deps = [];
  let depVersions = [];
  let cached = collect();
  snapshotVersions();
  let revision = 0;
  const subscribers = new Set;
  let unsubscribes = [];
  const onDepChange = () => {
    if (subscribers.size > 0)
      revalidate();
  };
  function collect() {
    deps = [];
    pushCollector(deps);
    const next = compute();
    popCollector();
    return next;
  }
  function snapshotVersions() {
    depVersions = [];
    for (const dep of deps)
      depVersions.push(dep.version);
  }
  function dirty() {
    for (let at = 0;at < deps.length; at++) {
      if (deps[at].version !== depVersions[at])
        return true;
    }
    return false;
  }
  let boundDeps = [];
  function rebind() {
    if (deps.length === boundDeps.length) {
      let same = true;
      for (let at = 0;at < deps.length; at++) {
        if (deps[at] !== boundDeps[at]) {
          same = false;
          break;
        }
      }
      if (same)
        return;
    }
    for (const unsubscribe of unsubscribes)
      unsubscribe();
    unsubscribes = deps.map((dep) => dep.subscribe(onDepChange));
    boundDeps = deps.slice();
  }
  function revalidate() {
    if (!dirty())
      return false;
    const previous = cached;
    cached = collect();
    snapshotVersions();
    revision++;
    rebind();
    if (cached !== previous && subscribers.size > 0) {
      for (const fn of [...subscribers])
        fn(cached);
    }
    return true;
  }
  const derived = {
    get value() {
      revalidate();
      reportRead(derived);
      return cached;
    },
    peek: () => {
      revalidate();
      return cached;
    },
    subscribe(fn) {
      subscribers.add(fn);
      return () => subscribers.delete(fn);
    },
    get version() {
      revalidate();
      return revision;
    }
  };
  rebind();
  return derived;
}
var init_derive = __esm(() => {
  init_tracking();
});

// packages/core/src/signal/shared.ts
function detachAll(subscriptions) {
  for (const unsubscribe of subscriptions)
    unsubscribe();
  subscriptions.length = 0;
}

// packages/core/src/signal/effect.ts
function effect(run) {
  const cell = new EffectCell(run);
  return () => cell.dispose();
}

class EffectCell {
  run;
  subscriptions = [];
  boundDeps = [];
  disposed = false;
  rerunQueued = false;
  onDepChange = () => {
    this.queueRerun();
  };
  constructor(run) {
    this.run = run;
    this.rerun();
  }
  dispose() {
    this.disposed = true;
    detachAll(this.subscriptions);
    this.subscriptions = [];
    this.boundDeps = [];
  }
  rerun() {
    if (this.disposed)
      return;
    const collected = [];
    this.trackRun(collected);
    this.rebind(collected);
  }
  trackRun(collected) {
    pushCollector(collected);
    try {
      this.run();
    } finally {
      popCollector();
    }
  }
  rebind(next) {
    if (next.length === this.boundDeps.length) {
      let same = true;
      for (let at = 0;at < next.length; at++) {
        if (next[at] !== this.boundDeps[at]) {
          same = false;
          break;
        }
      }
      if (same)
        return;
    }
    detachAll(this.subscriptions);
    this.subscriptions = next.map((dep) => dep.subscribe(this.onDepChange));
    this.boundDeps = next;
  }
  queueRerun() {
    if (this.rerunQueued || this.disposed)
      return;
    this.rerunQueued = true;
    schedule(() => {
      this.rerunQueued = false;
      this.rerun();
    });
  }
}
var init_effect = __esm(() => {
  init_tracking();
  init_batch();
});

// packages/core/src/epoch/epoch.ts
function createEpoch() {
  let index = 0;
  let nesting = 0;
  return {
    get index() {
      return index;
    },
    frame(body) {
      if (nesting === 0)
        index++;
      nesting++;
      try {
        return batch(body);
      } finally {
        nesting--;
      }
    }
  };
}
var init_epoch = __esm(() => {
  init_batch();
});

// packages/core/src/pool/transientPool.ts
function createTransientPool(depth2 = 2) {
  const binsByTag = new Map;
  let created = 0;
  let bytes = 0;
  let frames = 0;
  function beginFrame() {
    frames++;
  }
  function alloc(tag, length) {
    const bin = binFor(tag, length);
    reclaim(bin);
    const buf = bin.free.pop() ?? create(tag, length);
    bin.leased.push({ buf, frame: frames });
    return buf;
  }
  function binFor(tag, length) {
    const byLen = binsByTag.get(tag);
    if (byLen !== undefined) {
      const found = byLen.get(length);
      if (found !== undefined)
        return found;
      const fresh2 = { free: [], leased: [] };
      byLen.set(length, fresh2);
      return fresh2;
    }
    const freshByLen = new Map;
    const fresh = { free: [], leased: [] };
    freshByLen.set(length, fresh);
    binsByTag.set(tag, freshByLen);
    return fresh;
  }
  function reclaim(bin) {
    while (bin.leased.length > 0 && frames - bin.leased[0].frame >= depth2) {
      bin.free.push(bin.leased.shift().buf);
    }
  }
  function create(tag, length) {
    created++;
    bytes += length * BYTES[tag];
    return MAKE[tag](length);
  }
  function stats() {
    let pooled = 0;
    let leased = 0;
    for (const byLen of binsByTag.values()) {
      for (const bin of byLen.values()) {
        pooled += bin.free.length;
        leased += bin.leased.length;
      }
    }
    return { created, pooled, leased, bytes, frames };
  }
  return {
    beginFrame,
    f32: (length) => alloc("f32", length),
    f64: (length) => alloc("f64", length),
    i32: (length) => alloc("i32", length),
    u32: (length) => alloc("u32", length),
    u8: (length) => alloc("u8", length),
    stats
  };
}
var BYTES, MAKE;
var init_transientPool = __esm(() => {
  BYTES = { f32: 4, f64: 8, i32: 4, u32: 4, u8: 1 };
  MAKE = {
    f32: (length) => new Float32Array(length),
    f64: (length) => new Float64Array(length),
    i32: (length) => new Int32Array(length),
    u32: (length) => new Uint32Array(length),
    u8: (length) => new Uint8Array(length)
  };
});

// packages/core/src/tape/opcodes.ts
var OpCode;
var init_opcodes = __esm(() => {
  OpCode = {
    BeginPass: 1,
    Draw: 2,
    EndPass: 3,
    BindTarget: 4
  };
});

// packages/core/src/tape/writer.ts
function createTapeWriter(initialOps) {
  let capacity = Math.max(16, initialOps);
  let op = new Int32Array(capacity);
  let a = new Int32Array(capacity);
  let b = new Int32Array(capacity);
  let c = new Int32Array(capacity);
  let d = new Int32Array(capacity);
  let count = 0;
  let columnsView;
  function reset() {
    count = 0;
  }
  function emit(code, pa, pb, pc, pd) {
    if (count === capacity)
      grow();
    op[count] = code;
    a[count] = pa;
    b[count] = pb;
    c[count] = pc;
    d[count] = pd;
    count++;
  }
  function emitPacked(rows, packed) {
    if (packed === 0)
      return;
    while (count + packed > capacity)
      grow();
    const base = count;
    for (let at = 0;at < packed; at++)
      op[base + at] = rows[at * 5];
    for (let at = 0;at < packed; at++)
      a[base + at] = rows[at * 5 + 1];
    for (let at = 0;at < packed; at++)
      b[base + at] = rows[at * 5 + 2];
    for (let at = 0;at < packed; at++)
      c[base + at] = rows[at * 5 + 3];
    for (let at = 0;at < packed; at++)
      d[base + at] = rows[at * 5 + 4];
    count = base + packed;
  }
  function grow() {
    capacity *= 2;
    op = growColumn(op);
    a = growColumn(a);
    b = growColumn(b);
    c = growColumn(c);
    d = growColumn(d);
    columnsView = undefined;
  }
  function growColumn(column) {
    const next = new Int32Array(capacity);
    next.set(column);
    return next;
  }
  return {
    reset,
    emit,
    emitPacked,
    get count() {
      return count;
    },
    get columns() {
      if (columnsView === undefined)
        columnsView = { op, a, b, c, d };
      return columnsView;
    }
  };
}

// packages/core/src/tape/layout.ts
function writerView(writer) {
  const columns = writer.columns;
  return {
    count: writer.count,
    op: columns.op,
    a: columns.a,
    b: columns.b,
    c: columns.c,
    d: columns.d
  };
}

// packages/core/src/tape/serialize.ts
function serializeTape(writer) {
  const count = writer.count;
  const columns = writer.columns;
  const buffer = new ArrayBuffer((1 + count * 5) * 4);
  const words = new Int32Array(buffer);
  words[0] = count;
  words.set(columns.op.subarray(0, count), 1);
  words.set(columns.a.subarray(0, count), 1 + count);
  words.set(columns.b.subarray(0, count), 1 + count * 2);
  words.set(columns.c.subarray(0, count), 1 + count * 3);
  words.set(columns.d.subarray(0, count), 1 + count * 4);
  return buffer;
}
function parseTape(buffer) {
  if (buffer.byteLength < 4 || buffer.byteLength % 4 !== 0) {
    throw new Error("rune: parseTape — corrupted tape buffer");
  }
  const words = new Int32Array(buffer);
  const count = words[0];
  if (count < 0 || (1 + count * 5) * 4 > buffer.byteLength) {
    throw new Error(`rune: parseTape — count ${count} is inconsistent with the buffer size`);
  }
  return {
    count,
    opCount: count,
    op: words.subarray(1, 1 + count),
    a: words.subarray(1 + count, 1 + count * 2),
    b: words.subarray(1 + count * 2, 1 + count * 3),
    c: words.subarray(1 + count * 3, 1 + count * 4),
    d: words.subarray(1 + count * 4, 1 + count * 5)
  };
}

// packages/core/src/tape/segments.ts
function createSegmentStore(capacity) {
  const segments = new Map;
  let hits = 0;
  let misses = 0;
  let evictions = 0;
  let epoch = 0;
  function fetch(commandId) {
    const found = segments.get(commandId);
    if (found === undefined) {
      misses++;
      return;
    }
    hits++;
    found.touchedAt = ++epoch;
    return found;
  }
  function store(commandId, rows, count) {
    segments.set(commandId, { rows, count, writtenAt: ++epoch, touchedAt: epoch });
    evict();
  }
  function invalidate(commandId) {
    segments.delete(commandId);
  }
  function evict() {
    if (capacity < 1)
      return;
    while (segments.size > capacity) {
      let victimId;
      let victimEpoch = Infinity;
      for (const [id, segment] of segments) {
        if (segment.touchedAt < victimEpoch) {
          victimEpoch = segment.touchedAt;
          victimId = id;
        }
      }
      if (victimId === undefined)
        break;
      segments.delete(victimId);
      evictions++;
    }
  }
  return {
    fetch,
    store,
    invalidate,
    get hits() {
      return hits;
    },
    get misses() {
      return misses;
    },
    get evictions() {
      return evictions;
    }
  };
}

// packages/core/src/live/liveCommand.ts
function createLiveCommand(segments, record, deps = []) {
  const id = nextLiveId++;
  const versions = deps.map(() => -1);
  const scratch = createTapeWriter(64);
  let frameStride = 1;
  let framePhase = 0;
  let frameCounter = 0;
  let active = true;
  let dirty = true;
  function every(n) {
    if (n < 1)
      throw new Error("rune: every(n) requires n >= 1");
    frameStride = n;
    framePhase = frameCounter % n;
    return command;
  }
  function tickFrame() {
    frameCounter++;
    active = frameCounter % frameStride === framePhase;
    pollDeps();
  }
  function pollDeps() {
    for (let at = 0;at < deps.length; at++) {
      const version = deps[at].version;
      if (version !== versions[at]) {
        versions[at] = version;
        dirty = true;
      }
    }
  }
  function emit(writer, force = false) {
    if (!active)
      return false;
    const cached = segments.fetch(id);
    if (!force && !dirty && cached !== undefined) {
      replay(writer, cached.rows, cached.count);
      return true;
    }
    scratch.reset();
    record(scratch);
    const count = scratch.count;
    const columns = scratch.columns;
    const rows = packRows(columns, count);
    segments.store(id, rows, count);
    replay(writer, rows, count);
    dirty = false;
    return true;
  }
  function invalidate() {
    dirty = true;
    segments.invalidate(id);
  }
  const command = {
    id,
    every,
    tickFrame,
    get active() {
      return active;
    },
    get dirty() {
      return dirty;
    },
    emit,
    invalidate
  };
  return command;
}
function replay(writer, rows, count) {
  writer.emitPacked(rows, count);
}
function packRows(columns, count) {
  const rows = new Int32Array(count * 5);
  for (let at = 0;at < count; at++) {
    const base = at * 5;
    rows[base] = columns.op[at];
    rows[base + 1] = columns.a[at];
    rows[base + 2] = columns.b[at];
    rows[base + 3] = columns.c[at];
    rows[base + 4] = columns.d[at];
  }
  return rows;
}
var nextLiveId = 1;
var init_liveCommand = () => {};

// packages/core/src/live/frameBuilder.ts
function buildFrame(lives, writer) {
  for (const live of lives) {
    live.tickFrame();
    live.emit(writer);
  }
}
function buildFrameReRecording(lives, writer) {
  for (const live of lives) {
    live.emit(writer, true);
  }
}

// packages/core/src/uniforms/arena.ts
function laneChanged(next, cur) {
  if (next !== next && cur !== cur)
    return false;
  return Math.fround(next) !== cur;
}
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
var TYPE_BYTES;
var init_arena = __esm(() => {
  TYPE_BYTES = {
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
});

// packages/core/src/uniforms/uniformSet.ts
function createUniformSet(name, schema, options = {}) {
  const offsets = {};
  let attached = false;
  let linked = {};
  const cache = {};
  options.frequency;
  let plan = null;
  function attach(alloc) {
    if (attached)
      return;
    attached = true;
    const entries = Object.entries(schema);
    const resolved = [];
    for (let i = 0;i < entries.length; i++) {
      const offset = alloc(entries[i][1]).offset;
      offsets[entries[i][0]] = offset;
      resolved.push({ field: entries[i][0], offset });
    }
    plan = resolved;
  }
  function write(writeFloat) {
    if (plan === null)
      return;
    const p = plan;
    for (let i = 0;i < p.length; i++) {
      const field = p[i].field;
      const offset = p[i].offset;
      const signal2 = linked[field];
      const value = signal2 !== undefined ? signal2.peek() : cache[field];
      if (value === undefined)
        continue;
      if (typeof value === "number") {
        writeFloat(offset, value);
      } else {
        const array = value;
        for (let at = 0;at < array.length; at++)
          writeFloat(offset + at * 4, array[at]);
      }
    }
  }
  function link(values) {
    linked = { ...linked, ...values };
  }
  return {
    name,
    attach,
    write,
    link,
    offsets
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
var init_frequencyArena = __esm(() => {
  init_arena();
});

// packages/core/src/streaming/uploadScheduler.ts
function createUploadScheduler(options = {}) {
  const min = options.minBytes ?? 64 * 1024;
  const max = options.maxBytes ?? 16 * 1024 * 1024;
  const maxBurst = options.maxBurstBytes ?? 4 * 1024 * 1024;
  let window2 = Math.min(max, Math.max(min, options.initialBytes ?? 2 * 1024 * 1024));
  const heap = [];
  function burst(bytes) {
    window2 = Math.min(max, Math.max(window2, Math.min(bytes, maxBurst)));
  }
  function push(job) {
    heap.push(job);
    siftUp(heap.length - 1);
  }
  function drain() {
    let budget = window2;
    let executed = 0;
    let closingJob = false;
    while (heap.length > 0) {
      const job = heap[0];
      if (job.bytes <= budget) {
        pop();
        job.run();
        budget -= job.bytes;
        executed++;
      } else {
        pop();
        job.run();
        executed++;
        closingJob = true;
        break;
      }
    }
    adaptWindow(executed, closingJob);
  }
  function adaptWindow(executed, closingJob) {
    if (closingJob || executed > 0 && heap.length === 0) {
      window2 = Math.min(max, window2 + Math.max(1, Math.floor(window2 / 8)));
    } else if (executed === 0 && heap.length === 0) {
      window2 = Math.max(min, Math.floor(window2 * 7 / 8));
    }
  }
  function pop() {
    const last = heap.pop();
    if (heap.length > 0) {
      heap[0] = last;
      siftDown(0);
    }
  }
  function siftUp(at) {
    while (at > 0) {
      const parent = at - 1 >> 1;
      if (heap[parent].priority >= heap[at].priority)
        break;
      swap(parent, at);
      at = parent;
    }
  }
  function siftDown(at) {
    for (;; ) {
      const left = at * 2 + 1;
      const right = left + 1;
      let best = at;
      if (left < heap.length && heap[left].priority > heap[best].priority)
        best = left;
      if (right < heap.length && heap[right].priority > heap[best].priority)
        best = right;
      if (best === at)
        return;
      swap(best, at);
      at = best;
    }
  }
  function swap(a, b) {
    const tmp = heap[a];
    heap[a] = heap[b];
    heap[b] = tmp;
  }
  return {
    push,
    burst,
    drain,
    get pending() {
      return heap.length;
    },
    get window() {
      return window2;
    }
  };
}

// packages/core/src/streaming/chunker.ts
function chunkRect(width, height, tileH) {
  if (tileH < 1)
    throw new Error("rune: chunkRect requires tileH >= 1");
  const tiles = [];
  for (let y = 0;y < height; y += tileH) {
    const rows = Math.min(tileH, height - y);
    tiles.push({ x: 0, y, width, height: rows });
  }
  return tiles;
}
function countTiles(width, height, tileH) {
  if (tileH < 1)
    throw new Error("rune: countTiles requires tileH >= 1");
  if (height <= 0)
    return 0;
  return Math.ceil(height / tileH);
}
function tileForBudget(width, budgetBytes) {
  const rowBytes = width * 4;
  if (rowBytes <= 0)
    return 1;
  return Math.max(1, Math.min(256, Math.floor(budgetBytes / rowBytes)));
}
function tileBytes(tile, source, sourceWidth) {
  if (tile.width === sourceWidth) {
    return source.subarray(tile.y * sourceWidth * 4, (tile.y + tile.height) * sourceWidth * 4);
  }
  const out = new Uint8Array(tile.width * tile.height * 4);
  for (let row = 0;row < tile.height; row++) {
    const from = ((tile.y + row) * sourceWidth + tile.x) * 4;
    out.set(source.subarray(from, from + tile.width * 4), row * tile.width * 4);
  }
  return out;
}

// packages/core/src/streaming/textureUpload.ts
function previewWidth(width, budget) {
  const scale = Math.min(1, Math.sqrt(budget / (width * width * 4)));
  const scaled = Math.max(64, Math.floor(width * scale / 64) * 64);
  return Math.min(width, scaled);
}
function downsample(source, w, h, pw, ph) {
  const out = new Uint8Array(pw * ph * 4);
  for (let y = 0;y < ph; y++) {
    const sy = (y + 0.5) * h / ph - 0.5;
    const y0 = Math.max(0, Math.floor(sy));
    const y1 = Math.min(h - 1, y0 + 1);
    const fy = sy - y0;
    for (let x = 0;x < pw; x++) {
      const sx = (x + 0.5) * w / pw - 0.5;
      const x0 = Math.max(0, Math.floor(sx));
      const x1 = Math.min(w - 1, x0 + 1);
      const fx = sx - x0;
      const at = (y * pw + x) * 4;
      for (let ch = 0;ch < 4; ch++) {
        const p00 = source[(y0 * w + x0) * 4 + ch];
        const p10 = source[(y0 * w + x1) * 4 + ch];
        const p01 = source[(y1 * w + x0) * 4 + ch];
        const p11 = source[(y1 * w + x1) * 4 + ch];
        out[at + ch] = bilinear(p00, p10, p01, p11, fx, fy);
      }
    }
  }
  return out;
}
function bilinear(p00, p10, p01, p11, fx, fy) {
  const top = p00 + (p10 - p00) * fx;
  const bottom = p01 + (p11 - p01) * fx;
  return Math.round(top + (bottom - top) * fy);
}
function streamTexture(scheduler, source, width, height, upload, options = {}) {
  const priority = options.priority ?? 1;
  const previewBudget = options.previewBudget ?? 64 * 1024;
  let cancelled = false;
  let tilesDone = 0;
  const tiles = chunkRect(width, height, tileForBudget(width, previewBudget));
  scheduler.burst(source.length);
  let resolveDone;
  const done = new Promise((resolve) => {
    resolveDone = resolve;
  });
  function maybeFinish() {
    if (tilesDone >= tiles.length)
      resolveDone();
  }
  const pw = previewWidth(width, previewBudget);
  const ph = Math.max(1, Math.round(height * pw / width));
  const preview = downsample(source, width, height, pw, ph);
  scheduler.push({
    bytes: preview.length,
    priority: priority + 1,
    run: () => {
      if (cancelled)
        return;
      upload({ x: 0, y: 0, width: pw, height: ph }, preview);
    }
  });
  for (const tile of tiles) {
    const bytes = tileBytes(tile, source, width);
    scheduler.push({
      bytes: bytes.length,
      priority,
      run: () => {
        if (cancelled)
          return;
        upload(tile, bytes);
        tilesDone++;
        options.onProgress?.(tilesDone / tiles.length);
        maybeFinish();
      }
    });
  }
  return {
    get progress() {
      return tiles.length === 0 ? 1 : tilesDone / tiles.length;
    },
    cancel() {
      cancelled = true;
      resolveDone();
    },
    done
  };
}
var init_textureUpload = () => {};

// packages/core/src/transport/layoutGuard.ts
function createLayoutGuard() {
  const recent = [];
  function classify(width, height) {
    const key = `${Math.round(width)}x${Math.round(height)}`;
    if (recent.length > 0 && recent[recent.length - 1] === key) {
      return { verdict: "ignore", cssWidth: width, cssHeight: height };
    }
    recent.push(key);
    if (recent.length > HISTORY)
      recent.shift();
    if (oscillates()) {
      return { verdict: "runaway", cssWidth: width, cssHeight: height };
    }
    return { verdict: "apply", cssWidth: width, cssHeight: height };
  }
  function oscillates() {
    if (recent.length < 4)
      return false;
    const last4 = recent.slice(-4);
    return last4[0] === last4[2] && last4[1] === last4[3] && last4[0] !== last4[1];
  }
  return { classify };
}
var HISTORY = 6;

// packages/core/src/transport/seqlock.ts
function atomicsView(data) {
  let view = atomicsViews.get(data);
  if (view === undefined) {
    if (data.byteOffset % 4 !== 0 || data.byteLength % 4 !== 0) {
      throw new Error("rune: seqlock requires 4-byte buffer alignment");
    }
    view = new Int32Array(data.buffer, data.byteOffset, data.byteLength >> 2);
    atomicsViews.set(data, view);
  }
  return view;
}
function versionIndex(versionAt) {
  if ((versionAt & 3) !== 0)
    throw new Error("rune: seqlock version must lie on a 4-byte boundary");
  return versionAt >> 2;
}
function readSeqlock(data, versionAt, valueAt) {
  const i32 = atomicsView(data);
  const at = versionIndex(versionAt);
  for (let attempt = 0;attempt < MAX_READ_ATTEMPTS; attempt++) {
    const before = Atomics.load(i32, at);
    if ((before & 1) === 0) {
      const value = data.getFloat64(valueAt, true);
      const after = Atomics.load(i32, at);
      if (before === after)
        return { version: before, value };
    }
  }
  throw new Error("rune: seqlock did not close within the attempt limit — the writer holds the slot (livelock)");
}
function readSeqlockValue(data, versionAt, valueAt) {
  const i32 = atomicsView(data);
  const at = versionIndex(versionAt);
  for (let attempt = 0;attempt < MAX_READ_ATTEMPTS; attempt++) {
    const before = Atomics.load(i32, at);
    if ((before & 1) === 0) {
      const value = data.getFloat64(valueAt, true);
      const after = Atomics.load(i32, at);
      if (before === after)
        return value;
    }
  }
  throw new Error("rune: seqlock did not close within the attempt limit — the writer holds the slot (livelock)");
}
function writeSeqlock(data, versionAt, valueAt, value) {
  const i32 = atomicsView(data);
  const at = versionIndex(versionAt);
  const version = Atomics.load(i32, at);
  Atomics.store(i32, at, version + 1);
  data.setFloat64(valueAt, value, true);
  Atomics.store(i32, at, version + 2);
}
function seqlockVersion(data, versionAt) {
  return Atomics.load(atomicsView(data), versionIndex(versionAt));
}
var MAX_READ_ATTEMPTS, atomicsViews;
var init_seqlock = __esm(() => {
  MAX_READ_ATTEMPTS = 1 << 16;
  atomicsViews = new WeakMap;
});

// packages/core/src/transport/sharedRegistry.ts
function nameHash(name) {
  let hash = 2166136261;
  for (let i = 0;i < name.length; i++) {
    hash ^= name.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}
function schemaHash(names) {
  return nameHash(names.join("\x00"));
}
function createSharedRegistry(names) {
  const view = new DataView(new SharedArrayBuffer(headerBytes() + names.length * SLOT_BYTES));
  putHeader(view, names);
  putSlots(view, names);
  const slots = indexSlots(view, names);
  return {
    buffer: view.buffer,
    bind: (signal2, name) => bindSignal(view, slots, signal2, name),
    write: (name, value) => writeSlot(view, slots, name, value)
  };
}
function writeSlot(view, slots, name, value) {
  const offset = requireSlot(slots, name);
  writeSeqlock(view, offset + VERSION_OFFSET, offset + VALUE_OFFSET, value);
}
function attachSharedRegistry(buffer, names) {
  const view = new DataView(buffer);
  checkSchema(view, names);
  const slots = indexSlots(view, names);
  const watchers = new Map;
  const plan = [];
  const seen = [];
  for (const name of names) {
    const offset = requireSlot(slots, name);
    const versionAt = offset + VERSION_OFFSET;
    plan.push({ offset, versionAt });
    seen.push(seqlockVersion(view, versionAt));
  }
  return {
    transport: "sab",
    signal: (name) => mirrorSignal(view, slots, watchers, name),
    sampleAll: () => {
      let changed = 0;
      for (let at = 0;at < plan.length; at++) {
        const slot = plan[at];
        const version = seqlockVersion(view, slot.versionAt);
        if (version === seen[at])
          continue;
        seen[at] = version;
        changed++;
        fireWatchers(view, slot.offset, watchers.get(slot.offset));
      }
      return changed;
    }
  };
}
function headerBytes() {
  return HEADER_BYTES;
}
function putHeader(view, names) {
  view.setUint32(0, SHARED_MAGIC, true);
  view.setUint32(4, schemaHash(names), true);
  view.setUint32(8, names.length, true);
}
function checkSchema(view, names) {
  if (view.getUint32(0, true) !== SHARED_MAGIC)
    throw new Error("rune: corrupted signal registry");
  if (view.getUint32(4, true) !== schemaHash(names)) {
    throw new Error("rune: shared signal schema version mismatch — update both worlds");
  }
}
function putSlots(view, names) {
  names.forEach((name, i) => {
    view.setUint32(HEADER_BYTES + i * SLOT_BYTES, nameHash(name), true);
  });
}
function indexSlots(view, names) {
  const slots = new Map;
  const count = view.getUint32(8, true);
  for (let i = 0;i < count; i++) {
    slots.set(view.getUint32(HEADER_BYTES + i * SLOT_BYTES, true), HEADER_BYTES + i * SLOT_BYTES);
  }
  for (const name of names) {
    if (!slots.has(nameHash(name)))
      throw new Error(`rune: signal "${name}" is not registered`);
  }
  return slots;
}
function bindSignal(view, slots, signal2, name) {
  const offset = requireSlot(slots, name);
  writeSeqlock(view, offset + VERSION_OFFSET, offset + VALUE_OFFSET, signal2.peek());
  return signal2.subscribe((value) => writeSeqlock(view, offset + VERSION_OFFSET, offset + VALUE_OFFSET, value));
}
function mirrorSignal(view, slots, watchers, name) {
  const offset = requireSlot(slots, name);
  const listeners = [];
  watchers.set(offset, listeners);
  return {
    peek: () => readSeqlockValue(view, offset + VERSION_OFFSET, offset + VALUE_OFFSET),
    subscribe: (subscriber) => subscribeListener(listeners, subscriber),
    get value() {
      return readSeqlockValue(view, offset + VERSION_OFFSET, offset + VALUE_OFFSET);
    },
    get version() {
      return seqlockVersion(view, offset + VERSION_OFFSET);
    }
  };
}
function subscribeListener(listeners, subscriber) {
  listeners.push(subscriber);
  return () => removeListener(listeners, subscriber);
}
function removeListener(listeners, subscriber) {
  const at = listeners.indexOf(subscriber);
  if (at >= 0)
    listeners.splice(at, 1);
}
function requireSlot(slots, name) {
  const offset = slots.get(nameHash(name));
  if (offset === undefined)
    throw new Error(`rune: signal "${name}" is not registered`);
  return offset;
}
function fireWatchers(view, offset, listeners) {
  if (listeners === undefined || listeners.length === 0)
    return;
  const { value } = readSeqlock(view, offset + VERSION_OFFSET, offset + VALUE_OFFSET);
  for (const subscriber of [...listeners])
    subscriber(value);
}
var VERSION_OFFSET = 4, VALUE_OFFSET = 8, SLOT_BYTES = 16, SHARED_MAGIC = 1381322323, HEADER_BYTES = 32;
var init_sharedRegistry = __esm(() => {
  init_seqlock();
});

// packages/core/src/feed/feed.ts
function feedStride(layout) {
  let stride = 0;
  for (const format of Object.values(layout)) {
    stride += formatBytes(format);
  }
  return stride;
}
function formatBytes(format) {
  if (format === "float32x2")
    return 8;
  if (format === "float32x3")
    return 12;
  if (format === "float32x4")
    return 16;
  return 4;
}
function feedFieldSize(format) {
  if (format === "float32x2")
    return 2;
  if (format === "float32x3")
    return 3;
  if (format === "float32x4")
    return 4;
  return 1;
}
function createFeed(options) {
  const stride = feedStride(options.layout);
  const backing = options.backing ?? "sab";
  const buffer = backing === "sab" ? new SharedArrayBuffer(HEADER_BYTES2 + options.capacity * stride) : new ArrayBuffer(HEADER_BYTES2 + options.capacity * stride);
  return makeFeed(buffer, options.layout, options.capacity, options.policy ?? "drop-oldest");
}
function attachFeed(buffer, layout, capacity) {
  return makeFeed(buffer, layout, capacity, "drop-oldest");
}
function makeFeed(buffer, layout, capacity, policy) {
  const stride = feedStride(layout);
  const u32 = new Uint32Array(buffer);
  const f32 = new Float32Array(buffer, HEADER_BYTES2);
  const u8 = new Uint8Array(buffer, HEADER_BYTES2);
  const offsets = fieldOffsets(layout);
  u32[0] = 0;
  u32[1] = 0;
  u32[2] = 0;
  let wFrom = 0;
  const writer = {
    setFloat: (name, index, value) => {
      const offset = offsets.get(name);
      if (offset === undefined)
        throw new Error(`rune: feed field "${name}" is not declared`);
      f32[(wFrom + index) * stride + offset >> 2] = value;
    },
    setVec2: (name, index, x, y) => {
      const offset = offsets.get(name);
      if (offset === undefined)
        throw new Error(`rune: feed field "${name}" is not declared`);
      const at = (wFrom + index) * stride + offset >> 2;
      f32[at] = x;
      f32[at + 1] = y;
    },
    setVec3: (name, index, x, y, z) => {
      const offset = offsets.get(name);
      if (offset === undefined)
        throw new Error(`rune: feed field "${name}" is not declared`);
      const at = (wFrom + index) * stride + offset >> 2;
      f32[at] = x;
      f32[at + 1] = y;
      f32[at + 2] = z;
    },
    setVec4: (name, index, x, y, z, w) => {
      const offset = offsets.get(name);
      if (offset === undefined)
        throw new Error(`rune: feed field "${name}" is not declared`);
      const at = (wFrom + index) * stride + offset >> 2;
      f32[at] = x;
      f32[at + 1] = y;
      f32[at + 2] = z;
      f32[at + 3] = w;
    },
    setVec4Bytes: (name, index, r, g, b, a) => {
      const offset = offsets.get(name);
      if (offset === undefined)
        throw new Error(`rune: feed field "${name}" is not declared`);
      const at = (wFrom + index) * stride + offset;
      u8[at] = r;
      u8[at + 1] = g;
      u8[at + 2] = b;
      u8[at + 3] = a;
    }
  };
  return {
    buffer,
    capacity,
    stride,
    view: (from, count) => {
      wFrom = from;
      return writer;
    },
    push: (count) => {
      wFrom = reserve(u32, capacity, count, policy);
      return writer;
    },
    publish: () => publishCount(u32),
    publishedCount: () => Atomics.load(u32, 1)
  };
}
function reserve(u32, capacity, count, _policy) {
  const from = Atomics.load(u32, 0);
  if (from + count > capacity) {
    Atomics.add(u32, 2, count);
    return capacity;
  }
  Atomics.add(u32, 0, count);
  return from;
}
function publishCount(u32) {
  Atomics.store(u32, 1, Atomics.load(u32, 0));
}
function fieldOffsets(layout) {
  const offsets = new Map;
  let offset = 0;
  for (const [name, format] of Object.entries(layout)) {
    offsets.set(name, offset);
    offset += formatBytes(format);
  }
  return offsets;
}
var HEADER_BYTES2 = 64;

// packages/core/src/transport/transport.ts
function detectTransport(probe) {
  const hasSab = probe?.sharedArrayBuffer ?? typeof SharedArrayBuffer !== "undefined";
  if (!hasSab)
    return "msg";
  const hasWaitAsync = probe?.waitAsync ?? (typeof Atomics !== "undefined" && typeof Atomics.waitAsync === "function");
  return hasWaitAsync ? "sab+async" : "sab";
}
function hasSharedArrayBuffer() {
  return typeof SharedArrayBuffer !== "undefined";
}
function createTransport(options) {
  const mode = options?.mode ?? "memory";
  const names = options?.names ?? [];
  if (mode === "memory") {
    const cells = new Map;
    for (const name of names)
      cells.set(name, signal(0));
    const host2 = memoryHost(names, cells);
    const client2 = signalClient("memory", cells);
    return { mode, host: host2, client: client2 };
  }
  if (mode === "msg") {
    const state = createMsgState(names);
    const host2 = msgHost(state);
    const client2 = msgClient(state);
    return { mode, host: host2, client: client2 };
  }
  const registry = createSharedRegistry(names);
  const feedMeta = new Map;
  const sabFeeds = new Map;
  let nextFeedId = 1;
  const host = {
    mode,
    share: (source, name) => registry.bind(source, name),
    write: (name, value) => registry.write(name, value),
    createFeed: (feedOptions) => {
      const feed = createFeed({ ...feedOptions, backing: "sab" });
      const id = nextFeedId;
      nextFeedId++;
      sabFeeds.set(id, feed);
      feedMeta.set(id, { id, layout: feedOptions.layout, capacity: feedOptions.capacity, buffer: feed.buffer });
      return feed;
    },
    flush: () => null,
    reclaim: () => {},
    describe: () => ({
      mode,
      names,
      signals: registry.buffer,
      feeds: [...feedMeta.values()]
    })
  };
  const client = sabClient(mode, names, registry.buffer, feedMeta);
  return { mode, host, client };
}
function createTransportHost(options) {
  const names = options.names ?? [];
  if (options.mode === "memory") {
    const cells = new Map;
    for (const name of names)
      cells.set(name, signal(0));
    return memoryHost(names, cells);
  }
  if (options.mode === "msg")
    return msgHost(createMsgState(names));
  const registry = createSharedRegistry(names);
  const feedMeta = new Map;
  let nextFeedId = 1;
  return {
    mode: options.mode,
    share: (source, name) => registry.bind(source, name),
    write: (name, value) => registry.write(name, value),
    createFeed: (feedOptions) => {
      const feed = createFeed({ ...feedOptions, backing: "sab" });
      const id = nextFeedId;
      nextFeedId++;
      feedMeta.set(id, { id, layout: feedOptions.layout, capacity: feedOptions.capacity, buffer: feed.buffer });
      return feed;
    },
    flush: () => null,
    reclaim: () => {},
    describe: () => ({ mode: options.mode, names, signals: registry.buffer, feeds: [...feedMeta.values()] })
  };
}
function attachTransport(descriptor) {
  if (descriptor.mode === "msg")
    return msgClient(createMsgState(descriptor.names, descriptor.feeds));
  if (descriptor.mode === "memory") {
    const cells = new Map;
    for (const name of descriptor.names)
      cells.set(name, signal(0));
    return signalClient("memory", cells);
  }
  const meta = new Map;
  for (const feed of descriptor.feeds ?? [])
    meta.set(feed.id, feed);
  return sabClient(descriptor.mode, descriptor.names, descriptor.signals, meta);
}
function memoryHost(names, cells) {
  const feeds = new Map;
  let nextFeedId = 1;
  return {
    mode: "memory",
    share: (source, name) => {
      const cell = requireCell(cells, name);
      cell.value = source.peek();
      return source.subscribe((value) => {
        cell.value = value;
      });
    },
    write: (name, value) => {
      requireCell(cells, name).value = value;
    },
    createFeed: (feedOptions) => {
      const feed = createFeed({ ...feedOptions, backing: "local" });
      feeds.set(nextFeedId, feed);
      nextFeedId++;
      return feed;
    },
    flush: () => null,
    reclaim: () => {},
    describe: () => ({ mode: "memory", names, feeds: [] })
  };
}
function sabClient(mode, names, signals, feedMeta) {
  const mirror = attachSharedRegistry(signals, names);
  const views = new Map;
  for (const meta of feedMeta.values()) {
    if (meta.buffer !== undefined)
      views.set(meta.id, sabFeedView(meta.id, meta.buffer, meta.layout, meta.capacity));
  }
  return {
    mode,
    shared: (name) => mirror.signal(name),
    sampleAll: () => mirror.sampleAll(),
    apply: () => {},
    takeRecycled: () => [],
    feed: (id) => views.get(id) ?? sabViewFromMeta(feedMeta, id, views),
    attachFeed: (id, layout, capacity) => {
      const known = views.get(id);
      if (known !== undefined)
        return known;
      const meta = feedMeta.get(id);
      if (meta === undefined || meta.buffer === undefined) {
        throw new Error(`rune: SAB feed ${id} is not described in the descriptor — pass buffer`);
      }
      const view = sabFeedView(id, meta.buffer, layout, capacity);
      views.set(id, view);
      return view;
    },
    waitForChange: (name, timeoutMs) => waitSlotChange(mirror, signals, names, name, timeoutMs)
  };
}
function sabViewFromMeta(feedMeta, id, views) {
  const meta = feedMeta.get(id);
  if (meta === undefined || meta.buffer === undefined)
    return null;
  const view = sabFeedView(id, meta.buffer, meta.layout, meta.capacity);
  views.set(id, view);
  return view;
}
function sabFeedView(feedId, buffer, layout, capacity) {
  const stride = feedStride(layout);
  const bytes = new Float32Array(buffer, 64, capacity * stride / 4);
  const u32 = new Uint32Array(buffer);
  return {
    feedId,
    stride,
    capacity,
    layout,
    count: () => Atomics.load(u32, 1),
    bytes: () => bytes,
    recycle: () => {}
  };
}
async function waitSlotChange(mirror, sab, names, name, timeoutMs = 1000) {
  if (typeof Atomics === "undefined" || typeof Atomics.waitAsync !== "function") {
    return false;
  }
  requireName(names, name);
  const probe = mirror.signal(name);
  const before = probe.version;
  const i32 = new Int32Array(sab);
  const index = versionWordIndex(names, name);
  const expected = i32[index];
  const res = Atomics.waitAsync(i32, index, expected, timeoutMs);
  if (res.async)
    await res.value;
  return probe.version !== before;
}
function versionWordIndex(names, name) {
  const at = names.indexOf(name);
  if (at < 0)
    throw new Error(`rune: signal "${name}" is not registered`);
  return 32 + at * 16 + 4 >> 2;
}
function createMsgState(names, feedMetas) {
  const slots = new Map;
  for (const name of names)
    slots.set(name, { value: 0, hash: nameHash(name), dirty: false });
  const state = { names, slots, feeds: new Map, mirrors: new Map, recycled: [], nextFeedId: 1 };
  for (const meta of feedMetas ?? []) {
    state.mirrors.set(meta.id, {
      mirror: new Float32Array(meta.capacity * feedStride(meta.layout) / 4),
      stride: feedStride(meta.layout),
      capacity: meta.capacity,
      layout: meta.layout,
      count: 0,
      pending: []
    });
  }
  return state;
}
function msgHost(state) {
  return {
    mode: "msg",
    share: (source, name) => {
      const slot = requireMsgSlot(state, name);
      slot.value = source.peek();
      slot.dirty = true;
      return source.subscribe((value) => {
        slot.value = value;
        slot.dirty = true;
      });
    },
    write: (name, value) => {
      const slot = requireMsgSlot(state, name);
      slot.value = value;
      slot.dirty = true;
    },
    createFeed: (feedOptions) => msgFeedFacade(state, feedOptions),
    flush: () => flushMsg(state),
    reclaim: (chunk) => {
      state.recycled.push(chunk);
    },
    describe: () => ({
      mode: "msg",
      names: state.names,
      feeds: [...state.feeds.entries()].map(([id, core]) => ({ id, layout: core.layout, capacity: core.capacity }))
    })
  };
}
function msgClient(state) {
  const cells = new Map;
  const versions = new Map;
  const hashIndex = new Map;
  for (const name of state.names) {
    const cell = signal(0);
    cells.set(name, cell);
    versions.set(name, 0);
    const hash = nameHash(name);
    const bucket = hashIndex.get(hash);
    if (bucket === undefined)
      hashIndex.set(hash, [cell]);
    else
      bucket.push(cell);
  }
  const views = new Map;
  for (const [id, entry] of state.mirrors)
    views.set(id, mirrorFeedView(state, id, entry));
  return {
    mode: "msg",
    shared: (name) => {
      const cell = cells.get(name);
      if (cell === undefined)
        throw new Error(`rune: signal "${name}" is not registered`);
      return cell;
    },
    sampleAll: () => {
      let changed = 0;
      for (const [name, cell] of cells) {
        const seen = versions.get(name);
        if (cell.version === seen)
          continue;
        versions.set(name, cell.version);
        changed++;
      }
      return changed;
    },
    apply: (message) => {
      if (message?.kind !== "rune.transport.frame")
        return;
      for (const [hash, value] of message.deltas) {
        const targets = hashIndex.get(hash);
        if (targets === undefined)
          continue;
        for (const cell of targets)
          cell.value = value;
      }
      for (const chunk of message.chunks) {
        const entry = state.mirrors.get(chunk.feedId);
        if (entry === undefined)
          continue;
        applyChunkBytes(entry, chunk);
        entry.count = Math.max(entry.count, chunk.from + chunk.count);
        entry.pending.push(chunk);
      }
    },
    feed: (id) => views.get(id) ?? mirrorFromCore(state, id, views),
    takeRecycled: () => {
      const out = [...state.recycled];
      state.recycled.length = 0;
      return out;
    },
    attachFeed: (id, layout, capacity) => {
      const known = views.get(id);
      if (known !== undefined)
        return known;
      const stride = feedStride(layout);
      const entry = {
        mirror: new Float32Array(capacity * stride / 4),
        stride,
        capacity,
        layout,
        count: 0,
        pending: []
      };
      state.mirrors.set(id, entry);
      const view = mirrorFeedView(state, id, entry);
      views.set(id, view);
      return view;
    },
    waitForChange: () => Promise.resolve(false)
  };
}
function mirrorFromCore(state, id, views) {
  const core = state.feeds.get(id);
  if (core === undefined)
    return null;
  const entry = {
    mirror: new Float32Array(core.capacity * core.stride / 4),
    stride: core.stride,
    capacity: core.capacity,
    layout: core.layout,
    count: 0,
    pending: []
  };
  state.mirrors.set(id, entry);
  const view = mirrorFeedView(state, id, entry);
  views.set(id, view);
  return view;
}
function flushMsg(state) {
  for (const chunk of state.recycled) {
    const core = state.feeds.get(chunk.feedId);
    core?.pool.push(chunk.bytes);
  }
  state.recycled.length = 0;
  const deltas = [];
  for (const slot of state.slots.values()) {
    if (!slot.dirty)
      continue;
    deltas.push([slot.hash, slot.value]);
    slot.dirty = false;
  }
  const chunks = [];
  for (const [id, core] of state.feeds) {
    if (core.written === 0)
      continue;
    chunks.push({ feedId: id, from: core.base, count: core.written, bytes: core.current });
    core.current = core.pool.pop() ?? new ArrayBuffer(core.capacity * core.stride);
    core.f32 = new Float32Array(core.current);
    core.u8 = new Uint8Array(core.current);
    core.base += core.written;
    core.shipped += core.written;
    core.written = 0;
  }
  if (deltas.length === 0 && chunks.length === 0)
    return null;
  return { kind: "rune.transport.frame", deltas, chunks };
}
function msgFeedFacade(state, feedOptions, forcedId) {
  const id = forcedId ?? state.nextFeedId;
  if (forcedId === undefined)
    state.nextFeedId++;
  else
    state.nextFeedId = Math.max(state.nextFeedId, forcedId + 1);
  const stride = feedStride(feedOptions.layout);
  const current = new ArrayBuffer(feedOptions.capacity * stride);
  const core = {
    layout: feedOptions.layout,
    offsets: byteOffsets(feedOptions.layout),
    capacity: feedOptions.capacity,
    stride,
    pool: [],
    current,
    f32: new Float32Array(current),
    u8: new Uint8Array(current),
    written: 0,
    base: 0,
    shipped: 0,
    published: 0
  };
  state.feeds.set(id, core);
  let wFrom = 0;
  const writer = {
    setFloat: (name, index, value) => {
      const c = core;
      const fieldAt = c.offsets.get(name);
      if (fieldAt === undefined)
        throw new Error(`rune: feed field "${name}" is not declared`);
      const local = wFrom + index - c.base;
      if (local < 0 || local >= c.capacity) {
        throw new Error(`rune: T3 feed is append-only — index ${wFrom + index} is outside the window [${c.base}, ${c.base + c.capacity})`);
      }
      c.f32[local * c.stride + fieldAt >> 2] = value;
    },
    setVec2: (name, index, x, y) => {
      const c = core;
      const fieldAt = c.offsets.get(name);
      if (fieldAt === undefined)
        throw new Error(`rune: feed field "${name}" is not declared`);
      const local = wFrom + index - c.base;
      if (local < 0 || local >= c.capacity) {
        throw new Error(`rune: T3 feed is append-only — index ${wFrom + index} is outside the window [${c.base}, ${c.base + c.capacity})`);
      }
      const f = local * c.stride + fieldAt >> 2;
      c.f32[f] = x;
      c.f32[f + 1] = y;
    },
    setVec3: (name, index, x, y, z) => {
      const c = core;
      const fieldAt = c.offsets.get(name);
      if (fieldAt === undefined)
        throw new Error(`rune: feed field "${name}" is not declared`);
      const local = wFrom + index - c.base;
      if (local < 0 || local >= c.capacity) {
        throw new Error(`rune: T3 feed is append-only — index ${wFrom + index} is outside the window [${c.base}, ${c.base + c.capacity})`);
      }
      const f = local * c.stride + fieldAt >> 2;
      c.f32[f] = x;
      c.f32[f + 1] = y;
      c.f32[f + 2] = z;
    },
    setVec4: (name, index, x, y, z, w) => {
      const c = core;
      const fieldAt = c.offsets.get(name);
      if (fieldAt === undefined)
        throw new Error(`rune: feed field "${name}" is not declared`);
      const local = wFrom + index - c.base;
      if (local < 0 || local >= c.capacity) {
        throw new Error(`rune: T3 feed is append-only — index ${wFrom + index} is outside the window [${c.base}, ${c.base + c.capacity})`);
      }
      const f = local * c.stride + fieldAt >> 2;
      c.f32[f] = x;
      c.f32[f + 1] = y;
      c.f32[f + 2] = z;
      c.f32[f + 3] = w;
    },
    setVec4Bytes: (name, index, r, g, b, a) => {
      const c = core;
      const fieldAt = c.offsets.get(name);
      if (fieldAt === undefined)
        throw new Error(`rune: feed field "${name}" is not declared`);
      const local = wFrom + index - c.base;
      if (local < 0 || local >= c.capacity) {
        throw new Error(`rune: T3 feed is append-only — index ${wFrom + index} is outside the window [${c.base}, ${c.base + c.capacity})`);
      }
      const at = local * c.stride + fieldAt;
      c.u8[at] = r;
      c.u8[at + 1] = g;
      c.u8[at + 2] = b;
      c.u8[at + 3] = a;
    }
  };
  return {
    get buffer() {
      return core.current;
    },
    get capacity() {
      return core.capacity;
    },
    get stride() {
      return stride;
    },
    view: (from, count) => {
      const local = from - core.base;
      if (local < 0 || from + count > core.base + core.capacity) {
        throw new Error(`rune: T3 feed is append-only — view(${from},${count}) is outside the window [${core.base}, ${core.base + core.capacity})`);
      }
      if (local + count > core.written)
        core.written = local + count;
      wFrom = from;
      return writer;
    },
    push: (count) => {
      const from = core.base + core.written;
      if (core.base + core.written + count > core.capacity) {
        wFrom = from;
        return writer;
      }
      core.written += count;
      wFrom = from;
      return writer;
    },
    publish: () => {
      core.published = core.base + core.written;
    },
    publishedCount: () => core.published
  };
}
function applyChunkBytes(entry, chunk) {
  const src = new Float32Array(chunk.bytes);
  const strideF = entry.stride / 4;
  const dstAt = chunk.from * strideF;
  const fitF = Math.min(chunk.count * strideF, src.length, Math.max(0, entry.mirror.length - dstAt));
  if (fitF > 0)
    entry.mirror.set(src.subarray(0, fitF), dstAt);
}
function byteOffsets(layout) {
  const cached = byteOffsetCache.get(layout);
  if (cached !== undefined)
    return cached;
  const offsets = new Map;
  let offset = 0;
  for (const [name, format] of Object.entries(layout)) {
    offsets.set(name, offset);
    offset += format === "float32x2" ? 8 : format === "float32x3" ? 12 : format === "float32x4" ? 16 : 4;
  }
  byteOffsetCache.set(layout, offsets);
  return offsets;
}
function mirrorFeedView(state, feedId, entry) {
  return {
    feedId,
    stride: entry.stride,
    capacity: entry.capacity,
    layout: entry.layout,
    count: () => entry.count,
    bytes: () => entry.mirror,
    recycle: () => {
      for (const chunk of entry.pending)
        state.recycled.push(chunk);
      entry.pending.length = 0;
    }
  };
}
function createMsgFeedWriter(feedId, options) {
  const state = createMsgState([]);
  const facade = msgFeedFacade(state, options, feedId);
  return {
    feed: facade,
    ship: () => {
      const message = flushMsg(state);
      return message === null ? [] : [...message.chunks];
    },
    reclaim: (chunks) => {
      for (const chunk of chunks)
        state.recycled.push(chunk);
    }
  };
}
function createMsgFeedReader(feedId, options) {
  const stride = feedStride(options.layout);
  const mirror = new Float32Array(options.capacity * stride / 4);
  const entry = { mirror, stride, capacity: options.capacity, count: 0, pending: [] };
  const state = { names: [], slots: new Map, feeds: new Map, mirrors: new Map([[feedId, entry]]), recycled: [], nextFeedId: feedId + 1 };
  const view = mirrorFeedView(state, feedId, entry);
  return {
    view,
    apply: (chunks) => {
      for (const chunk of chunks) {
        if (chunk.feedId !== feedId)
          continue;
        applyChunkBytes(entry, chunk);
        entry.count = Math.min(Math.max(entry.count, chunk.from + chunk.count), options.capacity);
        entry.pending.push(chunk);
      }
    },
    takeRecycled: () => {
      const out = [...state.recycled];
      state.recycled.length = 0;
      return out;
    }
  };
}
function signalClient(mode, cells) {
  return {
    mode,
    shared: (name) => {
      const cell = cells.get(name);
      if (cell === undefined)
        throw new Error(`rune: signal "${name}" is not registered`);
      return cell;
    },
    sampleAll: () => 0,
    apply: () => {},
    takeRecycled: () => [],
    feed: () => null,
    attachFeed: () => {
      throw new Error("rune: T0 feeds are not registered by the transport — the channel is shared");
    },
    waitForChange: () => Promise.resolve(false)
  };
}
function requireCell(cells, name) {
  const cell = cells.get(name);
  if (cell === undefined)
    throw new Error(`rune: signal "${name}" is not registered`);
  return cell;
}
function requireName(names, name) {
  if (!names.includes(name))
    throw new Error(`rune: signal "${name}" is not registered`);
}
function requireMsgSlot(state, name) {
  const slot = state.slots.get(name);
  if (slot === undefined)
    throw new Error(`rune: signal "${name}" is not registered`);
  return slot;
}
var byteOffsetCache;
var init_transport = __esm(() => {
  init_signal();
  init_sharedRegistry();
  byteOffsetCache = new WeakMap;
});

// packages/core/src/streaming/uploadQueue.ts
function createUploadQueue() {
  const heap = [];
  return {
    get size() {
      return heap.length;
    },
    push: (job) => {
      heap.push(job);
      siftUp(heap, heap.length - 1);
    },
    pop: () => {
      if (heap.length === 0)
        return null;
      swap(heap, 0, heap.length - 1);
      const top = heap.pop();
      if (heap.length > 0)
        siftDown(heap, 0);
      return top;
    },
    clear: () => {
      heap.length = 0;
    }
  };
}
function less(a, b) {
  return a.priority < b.priority;
}
function swap(heap, i, j) {
  const tmp = heap[i];
  heap[i] = heap[j];
  heap[j] = tmp;
}
function siftUp(heap, at) {
  while (at > 0) {
    const parent = at - 1 >> 1;
    if (!less(heap[at], heap[parent]))
      return;
    swap(heap, at, parent);
    at = parent;
  }
}
function siftDown(heap, at) {
  for (;; ) {
    const left = at * 2 + 1;
    const right = left + 1;
    let smallest = at;
    if (left < heap.length && less(heap[left], heap[smallest]))
      smallest = left;
    if (right < heap.length && less(heap[right], heap[smallest]))
      smallest = right;
    if (smallest === at)
      return;
    swap(heap, at, smallest);
    at = smallest;
  }
}

// packages/core/src/uniforms/layout.ts
function isUniformType(text) {
  return text in TABLE;
}
var IVEC2, IVEC3, IVEC4, TABLE;
var init_layout = __esm(() => {
  IVEC2 = { align: 8, size: 8, kind: "i32" };
  IVEC3 = { align: 16, size: 12, kind: "i32" };
  IVEC4 = { align: 16, size: 16, kind: "i32" };
  TABLE = {
    float: { align: 4, size: 4, kind: "f32" },
    int: { align: 4, size: 4, kind: "i32" },
    uint: { align: 4, size: 4, kind: "i32" },
    bool: { align: 4, size: 4, kind: "i32" },
    vec2: { align: 8, size: 8, kind: "f32" },
    vec3: { align: 16, size: 12, kind: "f32" },
    vec4: { align: 16, size: 16, kind: "f32" },
    ivec2: IVEC2,
    ivec3: IVEC3,
    ivec4: IVEC4,
    uvec2: IVEC2,
    uvec3: IVEC3,
    uvec4: IVEC4,
    bvec2: IVEC2,
    bvec3: IVEC3,
    bvec4: IVEC4,
    mat2: { align: 16, size: 32, kind: "f32" },
    mat3: { align: 16, size: 48, kind: "f32" },
    mat4: { align: 16, size: 64, kind: "f32" },
    sampler2D: { align: 4, size: 4, kind: "i32" },
    samplerCube: { align: 4, size: 4, kind: "i32" },
    sampler2DArray: { align: 4, size: 4, kind: "i32" }
  };
});

// packages/core/src/shader/glslReflect.ts
function reflectGlsl(vertexSource, fragmentSource) {
  const key = `${vertexSource}\x00${fragmentSource}`;
  const cached = reflectionCache.get(key);
  if (cached !== undefined)
    return cached;
  const reflection = parseGlsl(vertexSource, fragmentSource);
  remember(key, reflection);
  return reflection;
}
function remember(key, reflection) {
  if (reflectionCache.size >= CACHE_LIMIT)
    return;
  reflectionCache.set(key, reflection);
}
function parseGlsl(vertexSource, fragmentSource) {
  const uniforms = new Map;
  collectUniforms(vertexSource, uniforms);
  collectUniforms(fragmentSource, uniforms);
  const scanned = collectAttributes(vertexSource);
  const pinned = resolveAttribLocations(scanned);
  return { uniforms: [...uniforms.values()], attributes: scanned.map((a, i) => ({ ...a, location: pinned[i] ?? a.location })) };
}
function collectUniforms(source, into) {
  const lines = stripComments(source).split(`
`);
  for (let i = 0;i < lines.length; i++) {
    const line = lines[i];
    if (isInterfaceBlock(line)) {
      i = skipBlock(lines, i);
      continue;
    }
    const found = matchUniform(line);
    if (found !== null && !into.has(found.name))
      into.set(found.name, found);
  }
}
function collectAttributes(source) {
  const found = [];
  for (const line of stripComments(source).split(`
`)) {
    const attribute = matchAttribute(line);
    if (attribute !== null)
      found.push(attribute);
  }
  return found;
}
function isInterfaceBlock(line) {
  return /^\s*uniform\s+\w+\s*\{/.test(line);
}
function skipBlock(lines, start) {
  let i = start;
  while (i < lines.length && !/\}\s*(\w+\s*)?;/.test(lines[i]))
    i++;
  return i;
}
function matchUniform(line) {
  const match = /^\s*uniform\s+(\w+)\s+(\w+)(?:\s*\[\s*(\d+)\s*\])?\s*;/.exec(line);
  if (match === null)
    return null;
  const type = match[1];
  if (!isUniformType(type))
    return null;
  return { name: match[2], type, arrayLength: match[3] !== undefined ? Number(match[3]) : 1 };
}
function resolveAttribLocations(attributes) {
  const resolved = attributes.map((a) => a.location);
  const taken = new Set;
  for (const l of resolved)
    if (l >= 0)
      taken.add(l);
  let next = 0;
  for (let i = 0;i < resolved.length; i++) {
    if ((resolved[i] ?? -1) >= 0)
      continue;
    while (taken.has(next))
      next++;
    resolved[i] = next;
    taken.add(next);
  }
  return resolved;
}
function matchAttribute(line) {
  const match = /^\s*(?:layout\(\s*location\s*=\s*(\d+)\s*\)\s*)?in\s+(\w+)\s+(\w+)\s*;/.exec(line);
  if (match !== null)
    return { name: match[3], location: match[1] !== undefined ? Number(match[1]) : -1 };
  const legacy = /^\s*attribute\s+(\w+)\s+(\w+)\s*;/.exec(line);
  if (legacy !== null)
    return { name: legacy[2], location: -1 };
  return null;
}
function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
}
var reflectionCache, CACHE_LIMIT = 512;
var init_glslReflect = __esm(() => {
  init_layout();
  reflectionCache = new Map;
});

// packages/core/src/shader/wgslReflect.ts
function reflectWgsl(source) {
  const cached = reflectionCache2.get(source);
  if (cached !== undefined)
    return cached;
  const reflection = parseWgsl(source);
  if (reflectionCache2.size < CACHE_LIMIT2)
    reflectionCache2.set(source, reflection);
  return reflection;
}
function parseWgsl(source) {
  const cleaned = stripComments2(source);
  const structs = collectStructs(cleaned);
  const vars = collectVars(cleaned);
  return {
    uniforms: expandUniformVars(vars, structs),
    textures: collectTextures(vars),
    attributes: collectAttributes2(cleaned),
    entries: collectEntries(cleaned)
  };
}
function stripComments2(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
}
function collectStructs(source) {
  const structs = new Map;
  for (const match of source.matchAll(/struct\s+(\w+)\s*\{([^}]*)\}/g)) {
    structs.set(match[1], parseStructFields(match[2]));
  }
  return structs;
}
function parseStructFields(body) {
  const fields = [];
  for (const raw of body.split(",")) {
    const field = matchField(raw.trim());
    if (field !== null)
      fields.push(field);
  }
  return fields;
}
function matchField(text) {
  const match = /^(\w+)\s*:\s*([\w<>]+)$/.exec(text);
  if (match === null)
    return null;
  const type = wgslTypeToAbi(match[2]);
  if (type === null)
    return null;
  return { name: match[1], type };
}
function wgslTypeToAbi(wgslType) {
  const mapped = WGSL_TYPE_MAP[wgslType];
  return mapped ?? null;
}
function collectVars(source) {
  const vars = [];
  const pattern = /@group\((\d+)\)\s*@binding\((\d+)\)\s*var(?:<(\w+)>)?\s+(\w+)\s*:\s*([\w<>]+)/g;
  for (const match of source.matchAll(pattern)) {
    vars.push({
      group: Number(match[1]),
      binding: Number(match[2]),
      isUniform: match[3] === "uniform",
      name: match[4],
      type: match[5]
    });
  }
  return vars;
}
function expandUniformVars(vars, structs) {
  const uniforms = [];
  for (const binding of vars) {
    if (!binding.isUniform)
      continue;
    const fields = structs.get(binding.type);
    if (fields === undefined)
      continue;
    pushStructFields(uniforms, fields, binding);
  }
  return uniforms;
}
function pushStructFields(out, fields, binding) {
  for (const field of fields) {
    out.push({ name: field.name, type: field.type, group: binding.group, binding: binding.binding });
  }
}
function collectTextures(vars) {
  const textures = [];
  for (const binding of vars) {
    if (binding.isUniform)
      continue;
    const type = wgslTypeToAbi(binding.type);
    if (type === null || !isTextureType(type))
      continue;
    textures.push({ name: binding.name, type, group: binding.group, binding: binding.binding });
  }
  return textures;
}
function isTextureType(type) {
  return type === "sampler2D" || type === "samplerCube" || type === "sampler2DArray";
}
function collectAttributes2(source) {
  const attributes = [];
  const vertexFn = matchVertexFn(source);
  if (vertexFn === null)
    return attributes;
  for (const param of splitParams(vertexFn)) {
    const attribute = matchLocationParam(param);
    if (attribute !== null)
      attributes.push(attribute);
  }
  return attributes;
}
function matchVertexFn(source) {
  const match = /@vertex\s+fn\s+\w+\s*\(([\s\S]*?)\)\s*(?:->|\{)/.exec(source);
  return match === null ? null : match[1];
}
function splitParams(params) {
  return params.split(",").map((part) => part.trim()).filter((part) => part.length > 0);
}
function matchLocationParam(param) {
  const match = /^@location\((\d+)\)\s+(\w+)\s*:/.exec(param);
  if (match === null)
    return null;
  return { name: match[2], location: Number(match[1]) };
}
function collectEntries(source) {
  return {
    vertex: matchEntry(source, "vertex"),
    fragment: matchEntry(source, "fragment"),
    compute: matchEntry(source, "compute")
  };
}
function matchEntry(source, stage) {
  const match = new RegExp(`@${stage}[\\s\\S]{0,80}?fn\\s+(\\w+)`).exec(source);
  return match === null ? null : match[1];
}
var reflectionCache2, CACHE_LIMIT2 = 512, WGSL_TYPE_MAP;
var init_wgslReflect = __esm(() => {
  reflectionCache2 = new Map;
  WGSL_TYPE_MAP = {
    f32: "float",
    i32: "int",
    u32: "uint",
    bool: "bool",
    "vec2<f32>": "vec2",
    "vec3<f32>": "vec3",
    "vec4<f32>": "vec4",
    "vec2<i32>": "ivec2",
    "vec3<i32>": "ivec3",
    "vec4<i32>": "ivec4",
    "vec2<u32>": "uvec2",
    "vec3<u32>": "uvec3",
    "vec4<u32>": "uvec4",
    "vec2<bool>": "bvec2",
    "vec3<bool>": "bvec3",
    "vec4<bool>": "bvec4",
    "mat2x2<f32>": "mat2",
    "mat3x3<f32>": "mat3",
    "mat4x4<f32>": "mat4",
    "texture_2d<f32>": "sampler2D",
    "texture_cube<f32>": "samplerCube",
    "texture_2d_array<f32>": "sampler2DArray",
    texture_depth_2d: "sampler2D",
    texture_external: "sampler2D"
  };
});

// packages/core/src/journal/journal.ts
function createJournal() {
  const ops = [];
  return {
    record(op) {
      ops.push(op.kind === "createBuffer" && !(op.data instanceof Float32Array) && !(op.data instanceof Int16Array) && !(op.data instanceof Int8Array) ? { ...op, data: toFloat32Array(op.data) } : op);
    },
    replay(apply) {
      for (const op of ops)
        apply(op);
    },
    entries() {
      return ops.slice();
    },
    compact() {
      const destroyedTextures = new Set;
      const destroyedPrograms = new Set;
      const destroyedBuffers = new Set;
      const destroyedTargets = new Set;
      const destroyedTextureViews = new Set;
      const lastTexLifecycle = new Map;
      const lastTexCreateIdx = new Map;
      for (let i = 0;i < ops.length; i++) {
        const op = ops[i];
        if (op.kind === "createTexture") {
          lastTexLifecycle.set(op.id, "create");
          lastTexCreateIdx.set(op.id, i);
        } else if (op.kind === "destroyTexture") {
          lastTexLifecycle.set(op.id, "destroy");
        }
      }
      const runningState = new Map;
      const aliveAt = new Map;
      for (let i = 0;i < ops.length; i++) {
        const op = ops[i];
        if (op.kind === "texImage2DFromSource" || op.kind === "createTextureView" || op.kind === "createTarget") {
          aliveAt.set(i, runningState.get(op.textureId) === "create");
        } else if (op.kind === "createTexture") {
          runningState.set(op.id, "create");
        } else if (op.kind === "destroyTexture") {
          runningState.set(op.id, "destroy");
        }
      }
      const texAliveAt = (i, textureId) => lastTexLifecycle.get(textureId) === "create" && (lastTexCreateIdx.get(textureId) ?? -1) < i && aliveAt.get(i) === true;
      for (const op of ops) {
        if (op.kind === "destroyTexture")
          destroyedTextures.add(op.id);
        else if (op.kind === "destroyProgram")
          destroyedPrograms.add(op.id);
        else if (op.kind === "destroyBuffer")
          destroyedBuffers.add(op.id);
        else if (op.kind === "destroyTarget")
          destroyedTargets.add(op.id);
        else if (op.kind === "destroyTextureView")
          destroyedTextureViews.add(op.id);
      }
      const keep = [];
      const seenDestroy = {
        tex: new Set,
        prog: new Set,
        buf: new Set,
        tgt: new Set,
        view: new Set
      };
      const prunedViewIds = new Set;
      const prunedTargetIds = new Set;
      for (let i = 0;i < ops.length; i++) {
        const op = ops[i];
        switch (op.kind) {
          case "createTexture":
            if (destroyedTextures.has(op.id) && !seenDestroy.tex.has(op.id)) {
              seenDestroy.tex.add(op.id);
            } else {
              keep.push(op);
            }
            break;
          case "destroyTexture":
            if (seenDestroy.tex.has(op.id))
              continue;
            keep.push(op);
            break;
          case "createProgram":
            if (destroyedPrograms.has(op.id) && !seenDestroy.prog.has(op.id)) {
              seenDestroy.prog.add(op.id);
            } else {
              keep.push(op);
            }
            break;
          case "destroyProgram":
            if (seenDestroy.prog.has(op.id))
              continue;
            keep.push(op);
            break;
          case "createBuffer":
            if (destroyedBuffers.has(op.id) && !seenDestroy.buf.has(op.id)) {
              seenDestroy.buf.add(op.id);
            } else {
              keep.push(op);
            }
            break;
          case "destroyBuffer":
            if (seenDestroy.buf.has(op.id))
              continue;
            keep.push(op);
            break;
          case "createTarget":
            if (!texAliveAt(i, op.textureId)) {
              prunedTargetIds.add(op.id);
              continue;
            }
            if (destroyedTargets.has(op.id) && !seenDestroy.tgt.has(op.id)) {
              seenDestroy.tgt.add(op.id);
            } else {
              keep.push(op);
            }
            break;
          case "destroyTarget":
            if (prunedTargetIds.has(op.id))
              continue;
            if (seenDestroy.tgt.has(op.id))
              continue;
            keep.push(op);
            break;
          case "createTextureView":
            if (!texAliveAt(i, op.textureId)) {
              prunedViewIds.add(op.id);
              continue;
            }
            if (destroyedTextureViews.has(op.id) && !seenDestroy.view.has(op.id)) {
              seenDestroy.view.add(op.id);
            } else {
              keep.push(op);
            }
            break;
          case "destroyTextureView":
            if (prunedViewIds.has(op.id))
              continue;
            if (seenDestroy.view.has(op.id))
              continue;
            keep.push(op);
            break;
          case "texImage2DFromSource":
            if (!texAliveAt(i, op.textureId))
              continue;
            keep.push(op);
            break;
          default:
            keep.push(op);
        }
      }
      ops.length = 0;
      ops.push(...keep);
    },
    snapshot() {
      const copy = ops.map(cloneOp);
      return { ops: copy };
    },
    evict(predicate) {
      for (let i = ops.length - 1;i >= 0; i--) {
        if (predicate(ops[i]))
          ops.splice(i, 1);
      }
    },
    reset() {
      ops.length = 0;
    },
    get size() {
      return ops.length;
    }
  };
}
function cloneOp(op) {
  if (op.kind === "createBuffer") {
    if (op.data instanceof Int16Array || op.data instanceof Int8Array) {
      return { ...op, data: op.data.slice() };
    }
    return { ...op, data: toFloat32Array(op.data).slice() };
  }
  return op;
}
function toFloat32Array(data) {
  if (data instanceof Float32Array)
    return data;
  if (Array.isArray(data))
    return new Float32Array(data);
  if (typeof data === "object" && data !== null) {
    const values = Object.values(data);
    return new Float32Array(values.filter((v) => typeof v === "number"));
  }
  return new Float32Array(0);
}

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
function textureFormatInfo(format) {
  if (format === "canvas")
    return TEXTURE_FORMATS.rgba8unorm;
  return TEXTURE_FORMATS[format];
}
function normalizeTextureFormat(name) {
  const legacy = LEGACY_ALIASES[name];
  if (legacy !== undefined)
    return legacy;
  if (name === "canvas")
    return "canvas";
  if (Object.prototype.hasOwnProperty.call(TEXTURE_FORMATS, name))
    return name;
  return;
}
var LEGACY_ALIASES, TEXTURE_FORMATS, TEXTURE_FORMAT_IDS;
var init_formats = __esm(() => {
  LEGACY_ALIASES = {
    rgba8: "rgba8unorm",
    rgba16f: "rgba16float",
    rgba32f: "rgba32float"
  };
  TEXTURE_FORMATS = {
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
  TEXTURE_FORMAT_IDS = Object.keys(TEXTURE_FORMATS);
});

// packages/core/src/journal/resourceJournal.ts
function textureFormatBytesPerPixel(format) {
  if (format === undefined)
    return 4;
  const info = TEXTURE_FORMATS[format];
  if (info === undefined)
    return 4;
  if (info.blockWidth > 1 || info.blockHeight > 1) {
    return info.blockBytes / (info.blockWidth * info.blockHeight);
  }
  return info.texelBytes;
}
function selectResidentOps(ops, keep) {
  const lastTexLifecycle = new Map;
  const lastViewLifecycle = new Map;
  const lastTargetLifecycle = new Map;
  const viewParent = new Map;
  const targetParent = new Map;
  const lastTexCreateIdx = new Map;
  const lastViewCreateIdx = new Map;
  const lastTargetCreateIdx = new Map;
  for (let i = 0;i < ops.length; i++) {
    const op = ops[i];
    if (op.kind === "texture.create") {
      lastTexLifecycle.set(op.id, "create");
      lastTexCreateIdx.set(op.id, i);
    } else if (op.kind === "texture.destroy")
      lastTexLifecycle.set(op.id, "destroy");
    else if (op.kind === "view.create") {
      lastViewLifecycle.set(op.id, "create");
      lastViewCreateIdx.set(op.id, i);
      viewParent.set(op.id, op.textureId);
    } else if (op.kind === "view.destroy")
      lastViewLifecycle.set(op.id, "destroy");
    else if (op.kind === "target.create") {
      lastTargetLifecycle.set(op.id, "create");
      lastTargetCreateIdx.set(op.id, i);
      targetParent.set(op.id, op.textureId);
    } else if (op.kind === "target.destroy")
      lastTargetLifecycle.set(op.id, "destroy");
  }
  const texKeep = new Set(keep.textureIds ?? []);
  const viewKeep = new Set(keep.viewIds ?? []);
  const targetKeep = new Set(keep.targetIds ?? []);
  for (const viewId of viewKeep) {
    const parent = viewParent.get(viewId);
    if (parent !== undefined)
      texKeep.add(parent);
  }
  for (const targetId of targetKeep) {
    const parent = targetParent.get(targetId);
    if (parent !== undefined)
      texKeep.add(parent);
  }
  const texNeedsContent = new Set(keep.textureIds ?? []);
  for (const viewId of viewKeep) {
    const parent = viewParent.get(viewId);
    if (parent !== undefined)
      texNeedsContent.add(parent);
  }
  const selected = [];
  for (let i = 0;i < ops.length; i++) {
    const op = ops[i];
    switch (op.kind) {
      case "texture.create": {
        if (texKeep.has(op.id) && lastTexCreateIdx.get(op.id) === i)
          selected.push(op);
        break;
      }
      case "texture.destroy": {
        break;
      }
      case "texture.write":
      case "texture.update":
      case "texture.writeMip": {
        if (texKeep.has(op.id) && texNeedsContent.has(op.id) && lastTexLifecycle.get(op.id) === "create" && (lastTexCreateIdx.get(op.id) ?? -1) < i) {
          selected.push(op);
        }
        break;
      }
      case "view.create": {
        if (viewKeep.has(op.id) && lastViewCreateIdx.get(op.id) === i)
          selected.push(op);
        break;
      }
      case "target.create": {
        if (targetKeep.has(op.id) && lastTargetCreateIdx.get(op.id) === i)
          selected.push(op);
        break;
      }
      default:
        break;
    }
  }
  const deferredTextures = [];
  for (const [id, lifecycle] of lastTexLifecycle) {
    if (lifecycle === "create" && !texKeep.has(id))
      deferredTextures.push(id);
  }
  const deferredViews = [];
  for (const [id, lifecycle] of lastViewLifecycle) {
    if (lifecycle === "create" && !viewKeep.has(id))
      deferredViews.push(id);
  }
  const deferredTargets = [];
  for (const [id, lifecycle] of lastTargetLifecycle) {
    if (lifecycle === "create" && !targetKeep.has(id))
      deferredTargets.push(id);
  }
  return { ops: selected, deferredTextures, deferredViews, deferredTargets };
}
function sourceIsDead(source) {
  if (source === null || source === undefined)
    return true;
  if (typeof ImageBitmap !== "undefined" && source instanceof ImageBitmap) {
    return source.width === 0 || source.height === 0;
  }
  return false;
}
function createResourceJournal() {
  const ops = [];
  const sources = new Map;
  let nextRef = 1;
  function storeSource(source, kind, width, height) {
    const ref = nextRef++;
    sources.set(ref, source);
    return { ref, kind, width, height };
  }
  function pruneSources() {
    const used = new Set;
    for (const op of ops) {
      if (op.kind === "texture.write" || op.kind === "texture.update" || op.kind === "texture.writeMip") {
        used.add(op.content.ref);
      }
    }
    let pruned = 0;
    for (const ref of [...sources.keys()]) {
      if (!used.has(ref)) {
        sources.delete(ref);
        pruned++;
      }
    }
    return pruned;
  }
  return {
    record(op) {
      ops.push(op);
    },
    replay(apply) {
      for (const op of ops)
        apply(op);
    },
    entries() {
      return ops.slice();
    },
    compact() {
      const lastTexLifecycle = new Map;
      const lastTexCreateIdx = new Map;
      for (let i = 0;i < ops.length; i++) {
        const op = ops[i];
        if (op.kind === "texture.create") {
          lastTexLifecycle.set(op.id, "create");
          lastTexCreateIdx.set(op.id, i);
        } else if (op.kind === "texture.destroy") {
          lastTexLifecycle.set(op.id, "destroy");
        }
      }
      const running = new Map;
      const aliveAt = new Map;
      const opTextureId = (op) => op.kind === "texture.write" || op.kind === "texture.update" || op.kind === "texture.writeMip" ? op.id : op.kind === "view.create" || op.kind === "target.create" ? op.textureId : null;
      for (let i = 0;i < ops.length; i++) {
        const op = ops[i];
        const dep = opTextureId(op);
        if (dep !== null) {
          aliveAt.set(i, running.get(dep) === "create");
        } else if (op.kind === "texture.create") {
          running.set(op.id, "create");
        } else if (op.kind === "texture.destroy") {
          running.set(op.id, "destroy");
        }
      }
      const texAliveAt = (i, textureId) => lastTexLifecycle.get(textureId) === "create" && (lastTexCreateIdx.get(textureId) ?? -1) < i && aliveAt.get(i) === true;
      const seenTexDestroy = new Set;
      const seenViewDestroy = new Set;
      const seenTargetDestroy = new Set;
      for (const op of ops) {
        if (op.kind === "texture.destroy")
          seenTexDestroy.add(op.id);
        else if (op.kind === "view.destroy")
          seenViewDestroy.add(op.id);
        else if (op.kind === "target.destroy")
          seenTargetDestroy.add(op.id);
      }
      const prunedViews = new Set;
      const prunedTargets = new Set;
      const keep = [];
      const pairedTexCreateDropped = new Set;
      const pairedViewCreateDropped = new Set;
      const pairedTargetCreateDropped = new Set;
      for (let i = 0;i < ops.length; i++) {
        const op = ops[i];
        switch (op.kind) {
          case "texture.create":
            if (seenTexDestroy.has(op.id) && !pairedTexCreateDropped.has(op.id)) {
              pairedTexCreateDropped.add(op.id);
            } else {
              keep.push(op);
            }
            break;
          case "texture.destroy":
            if (pairedTexCreateDropped.has(op.id))
              continue;
            keep.push(op);
            break;
          case "view.create":
            if (seenViewDestroy.has(op.id) && !pairedViewCreateDropped.has(op.id)) {
              pairedViewCreateDropped.add(op.id);
              continue;
            }
            if (!texAliveAt(i, op.textureId)) {
              prunedViews.add(op.id);
              continue;
            }
            keep.push(op);
            break;
          case "view.destroy":
            if (pairedViewCreateDropped.has(op.id))
              continue;
            if (prunedViews.has(op.id))
              continue;
            keep.push(op);
            break;
          case "target.create":
            if (seenTargetDestroy.has(op.id) && !pairedTargetCreateDropped.has(op.id)) {
              pairedTargetCreateDropped.add(op.id);
              continue;
            }
            if (!texAliveAt(i, op.textureId)) {
              prunedTargets.add(op.id);
              continue;
            }
            keep.push(op);
            break;
          case "target.destroy":
            if (pairedTargetCreateDropped.has(op.id))
              continue;
            if (prunedTargets.has(op.id))
              continue;
            keep.push(op);
            break;
          case "texture.write":
          case "texture.update":
          case "texture.writeMip":
            if (!texAliveAt(i, op.id))
              continue;
            keep.push(op);
            break;
          default:
            keep.push(op);
        }
      }
      ops.length = 0;
      ops.push(...keep);
      const contentKeep = [];
      const absorbed = new Set;
      for (let i = 0;i < ops.length; i++) {
        const op = ops[i];
        if (op.kind === "texture.write") {
          for (let j = 0;j < contentKeep.length; j++) {
            const prev = contentKeep[j];
            if (prev.id === op.id && (prev.kind === "texture.write" || prev.kind === "texture.update")) {
              absorbed.add(j);
            }
          }
          contentKeep.push(op);
        } else if (op.kind === "texture.update") {
          for (let j = 0;j < contentKeep.length; j++) {
            const prev = contentKeep[j];
            if (prev.id === op.id && prev.kind === "texture.update" && prev.x === op.x && prev.y === op.y && prev.w === op.w && prev.h === op.h) {
              absorbed.add(j);
            }
          }
          contentKeep.push(op);
        } else if (op.kind === "texture.writeMip") {
          for (let j = 0;j < contentKeep.length; j++) {
            const prev = contentKeep[j];
            if (prev.id === op.id && prev.kind === "texture.writeMip" && prev.level === op.level) {
              absorbed.add(j);
            }
          }
          contentKeep.push(op);
        } else {
          contentKeep.push(op);
        }
      }
      const coalesced = contentKeep.filter((_, j) => !absorbed.has(j));
      ops.length = 0;
      ops.push(...coalesced);
      pruneSources();
    },
    snapshot() {
      const manifest = [];
      for (const [ref, source] of sources) {
        const meta = opContentByRef(ops, ref);
        manifest.push({ ref, kind: meta.kind, width: meta.width, height: meta.height });
      }
      return { ops: ops.map(cloneResOp), content: manifest };
    },
    evict(predicate) {
      for (let i = ops.length - 1;i >= 0; i--) {
        if (predicate(ops[i]))
          ops.splice(i, 1);
      }
    },
    reset() {
      ops.length = 0;
    },
    get size() {
      return ops.length;
    },
    storeSource,
    getSource(ref) {
      return sources.get(ref) ?? null;
    },
    attachSource(ref, source) {
      sources.set(ref, source);
    },
    isSourceAlive(ref) {
      return !sourceIsDead(sources.get(ref) ?? null);
    },
    maxTextureId() {
      let max = 0;
      for (const op of ops)
        if (op.kind === "texture.create" && op.id > max)
          max = op.id;
      return max;
    },
    maxViewId() {
      let max = 1e6 - 1;
      for (const op of ops)
        if (op.kind === "view.create" && op.id > max)
          max = op.id;
      return max;
    },
    maxTargetId() {
      let max = 0;
      for (const op of ops)
        if (op.kind === "target.create" && op.id > max)
          max = op.id;
      return max;
    }
  };
}
function opContentByRef(ops, ref) {
  for (const op of ops) {
    if (op.kind === "texture.write" || op.kind === "texture.update" || op.kind === "texture.writeMip") {
      if (op.content.ref === ref)
        return { ref, kind: op.content.kind, width: op.content.width, height: op.content.height };
    }
  }
  return { ref, kind: "unknown", width: 0, height: 0 };
}
function cloneResOp(op) {
  if (op.kind === "texture.write" || op.kind === "texture.update" || op.kind === "texture.writeMip") {
    return { ...op, content: { ...op.content } };
  }
  return op;
}
var init_resourceJournal = __esm(() => {
  init_formats();
});

// packages/core/src/journal/lossPolicy.ts
function decideRecovery(event, history = []) {
  const recent = [...history, event].filter((e) => event.at - e.at <= LOSS_STORM_WINDOW_MS);
  if (recent.length >= LOSS_STORM_MAX) {
    return {
      recover: false,
      strategy: "abort",
      kind: "loss-storm",
      message: `Loss storm: ${recent.length} losses within ${LOSS_STORM_WINDOW_MS / 1000} s — ` + `the system has degraded (driver/GPU/memory). Recovery would mask the problem and loop forever. ` + `We stop rendering; restart the page or free up memory.`
    };
  }
  switch (event.kind) {
    case "out-of-memory":
      return {
        recover: true,
        strategy: "soft",
        kind: event.kind,
        message: "The context was lost due to a GPU memory shortage (out-of-memory). " + "A full replay would repeat the same allocations — instead we do a SOFT RESET: " + "restoring only the scene working set, the remaining resources " + "stay in the journal and will return to GPU memory lazily on demand " + "(ensureResident). If memory is not enough even for the scene — reduce the size of " + "textures/atlas pages, the number of render targets, or the canvas resolution."
      };
    case "shader-compile":
      return {
        recover: false,
        strategy: "abort",
        kind: event.kind,
        message: "The context was killed, apparently by compiling an ultra-heavy shader " + "(driver watchdog / overflow). Lazy recovery will not help: " + "the very first draw will recompile the same shader — the loss will repeat. " + "Simplify the shader (fewer instructions/loops/samples) and restart."
      };
    case "context-lost":
      return {
        recover: true,
        strategy: "full",
        kind: event.kind,
        message: "The WebGL2 context was lost (an ordinary loss). Recovering: a replay of the journal " + "of primary resources will restore textures/targets/views and their content."
      };
    case "device-destroyed":
      return {
        recover: true,
        strategy: "full",
        kind: event.kind,
        message: "The GPU device was destroyed (expected on backend switch/dispose). " + "Recovering by replaying the journal on the new device."
      };
    case "device-unknown":
      return {
        recover: true,
        strategy: "full",
        kind: event.kind,
        message: "The GPU device was lost for an unknown reason (driver/OS/reset). " + "We try to recover by replaying the journal; if it repeats, the storm budget will fire."
      };
    case "loss-storm":
      return {
        recover: false,
        strategy: "abort",
        kind: event.kind,
        message: "Device loss storm. Recovery cancelled."
      };
    default:
      return {
        recover: true,
        strategy: "full",
        kind: "unknown",
        message: "Device loss of an unknown type. We try to recover by replaying the journal."
      };
  }
}
function createLossBudget(windowMs = LOSS_STORM_WINDOW_MS, maxLosses = LOSS_STORM_MAX) {
  const events = [];
  return {
    note(event) {
      events.push(event);
      while (events.length > 0 && event.at - events[0].at > windowMs)
        events.shift();
    },
    storm() {
      return events.length >= maxLosses;
    },
    events() {
      return events.slice();
    },
    reset() {
      events.length = 0;
    }
  };
}
function classifyGpuError(error) {
  if (typeof GPUOutOfMemoryError !== "undefined" && error instanceof GPUOutOfMemoryError)
    return "out-of-memory";
  return "unknown";
}
function classifyDeviceLost(reason) {
  if (reason === "destroyed")
    return "device-destroyed";
  return "device-unknown";
}
var LOSS_STORM_WINDOW_MS = 1e4, LOSS_STORM_MAX = 3;

// packages/core/src/journal/residency.ts
function bytesPerPixel(format) {
  return textureFormatBytesPerPixel(format);
}
function estimateTextureBytes(width, height, mipLevels = 1, format) {
  const base = width * height * bytesPerPixel(format);
  if (mipLevels <= 1)
    return base;
  const levels = Math.min(mipLevels, 1 + Math.floor(Math.log2(Math.max(width, height))));
  const sum = base * (1 - Math.pow(4, -levels)) / 0.75;
  return Math.ceil(sum);
}
function selectLRUEvictions(entries, budgetBytes, pinned) {
  const pin = pinned ?? new Set;
  const unpinned = entries.filter((e) => !pin.has(e.id));
  const totalBytes = entries.reduce((sum, e) => sum + e.bytes, 0);
  if (totalBytes <= budgetBytes) {
    return { evictIds: [], freedBytes: 0, residentBytes: totalBytes };
  }
  const byLru = [...unpinned].sort((a, b) => a.lastUse - b.lastUse || a.id - b.id);
  const evictIds = [];
  let freed = 0;
  for (const e of byLru) {
    if (totalBytes - freed <= budgetBytes)
      break;
    evictIds.push(e.id);
    freed += e.bytes;
  }
  return { evictIds, freedBytes: freed, residentBytes: totalBytes - freed };
}
var init_residency = __esm(() => {
  init_resourceJournal();
});

// packages/core/src/caps.ts
function createCaps(query, statsProvider = null) {
  const snapshot = query;
  let statsRef = statsProvider;
  function formatKey(f, axis) {
    return `${f}|${axis}`;
  }
  return {
    has(f) {
      return snapshot.features.has(f);
    },
    format(f, axis) {
      return snapshot.formatMatrix.get(formatKey(f, axis)) ?? "none";
    },
    path(name) {
      return snapshot.paths.get(name) ?? "unknown";
    },
    ext(name) {
      return snapshot.extensions.get(name) ?? null;
    },
    stats() {
      if (!statsRef)
        return ZERO_STATS;
      return statsRef();
    },
    limit(name) {
      const v = snapshot.limits[name];
      return v === undefined ? null : v;
    },
    get backend() {
      return snapshot.backend;
    },
    invalidate() {
      statsRef = null;
    }
  };
}
function createStatsCollector(now = () => performance.now()) {
  let frameStart = 0;
  let cpuMs = 0;
  let drawCalls = 0;
  let memoryEstimate = 0;
  let frameCount = 0;
  let gpuTimer = null;
  let gpuMs = null;
  return {
    beginFrame() {
      frameStart = now();
      drawCalls = 0;
      cpuMs = 0;
      frameCount++;
      if (gpuTimer !== null) {
        const prev = gpuTimer.result();
        gpuMs = prev;
        gpuTimer.begin();
      }
    },
    endFrame() {
      cpuMs = now() - frameStart;
      if (gpuTimer !== null) {
        gpuTimer.end();
      }
    },
    addDrawCall() {
      drawCalls++;
    },
    addMemory(bytes) {
      memoryEstimate += bytes;
    },
    subMemory(bytes) {
      memoryEstimate = Math.max(0, memoryEstimate - bytes);
    },
    snapshot() {
      return {
        cpuMs,
        gpuMs: gpuTimer === null ? null : gpuMs,
        memoryEstimate,
        drawCalls,
        frameCount,
        hitRate: 1
      };
    },
    resetForFrame() {
      drawCalls = 0;
    },
    setGpuTimer(timer) {
      gpuTimer = timer;
      gpuMs = timer === null ? null : gpuMs;
    }
  };
}
var ZERO_STATS;
var init_caps = __esm(() => {
  ZERO_STATS = {
    cpuMs: 0,
    gpuMs: null,
    memoryEstimate: 0,
    drawCalls: 0,
    frameCount: 0,
    hitRate: 1
  };
});

// packages/core/src/samples.ts
function glSampleCountLadder(maxSamples) {
  const counts = [1];
  for (let s = 2;s <= maxSamples; s *= 2)
    counts.push(s);
  return counts;
}
function pickSampleCount(requested, supported) {
  const want = requested > 1 ? Math.floor(requested) : 1;
  let best = 1;
  for (const s of supported) {
    if (s <= want && s > best)
      best = s;
  }
  return best;
}
var WEBGPU_SAMPLE_COUNTS;
var init_samples = __esm(() => {
  WEBGPU_SAMPLE_COUNTS = [1, 4];
});

// packages/core/src/halfFloat.ts
function floatToHalfBits(value) {
  const f32 = new Float32Array(1);
  const i32 = new Int32Array(f32.buffer);
  f32[0] = value;
  const x = i32[0];
  let bits = x >> 16 & 32768;
  let m = x >> 12 & 2047;
  const e = x >> 23 & 255;
  if (e < 103)
    return bits;
  if (e > 142) {
    if (e === 255) {
      const fullMantissa = x & 8388607;
      if (fullMantissa !== 0) {
        const top = x >> 13 & 1023;
        bits |= 31744 | (top !== 0 ? top : 512);
      } else {
        bits |= 31744;
      }
    } else {
      bits |= 31744;
    }
    return bits;
  }
  if (e < 113) {
    m |= 2048;
    bits |= (m >> 114 - e) + (m >> 113 - e & 1);
    return bits;
  }
  bits |= e - 112 << 10 | m >> 1;
  bits += m & 1;
  return bits;
}
function halfBitsToFloat(bits) {
  const s = (bits & 32768) >> 15;
  const e = (bits & 31744) >> 10;
  const m = bits & 1023;
  let out;
  if (e === 0) {
    out = m === 0 ? 0 : Math.pow(2, -24) * m;
  } else if (e === 31) {
    out = m === 0 ? Infinity : NaN;
  } else {
    out = Math.pow(2, e - 15) * (1 + m / 1024);
  }
  return s === 1 ? -out : out;
}
function float32ToHalf16(values) {
  const out = new Uint16Array(values.length);
  for (let i = 0;i < values.length; i++) {
    out[i] = floatToHalfBits(values[i]);
  }
  return out;
}
function half16ToFloat32(bits) {
  const out = new Float32Array(bits.length);
  for (let i = 0;i < bits.length; i++) {
    out[i] = halfBitsToFloat(bits[i]);
  }
  return out;
}

// packages/core/src/gpgpu.ts
function createGpuScratch(floats) {
  if (!Number.isInteger(floats) || floats <= 0) {
    throw new Error(`rune/core: createGpuScratch — floats must be a positive integer (got ${floats})`);
  }
  const bytes = new ArrayBuffer(floats * 4);
  return { bytes, f32: new Float32Array(bytes), u32: new Uint32Array(bytes) };
}
function createResourceSet() {
  const disposers = [];
  let disposed = false;
  return {
    add(disposer) {
      if (!disposed)
        disposers.push(disposer);
    },
    dispose() {
      if (disposed)
        return;
      disposed = true;
      for (let i = disposers.length - 1;i >= 0; i--)
        disposers[i]();
      disposers.length = 0;
    }
  };
}
function createSsboTier(backend) {
  const resources = createResourceSet();
  return {
    kind: "ssbo",
    backend,
    createBuffer(byteLength, usage) {
      const id = backend.createExternalBuffer(byteLength, usage);
      resources.add(() => backend.deleteExternalBuffer(id));
      return id;
    },
    writeBuffer(bufferId, data, byteOffset, byteLength) {
      backend.writeExternalBuffer(bufferId, data, byteOffset, byteLength);
    },
    createKernel(wgsl, uniformBytes, bufferIds) {
      const id = backend.createCompute(wgsl, uniformBytes, bufferIds);
      resources.add(() => backend.deleteCompute(id));
      return id;
    },
    runKernel(computeId, entry, uniformData, workgroups) {
      backend.runCompute(computeId, entry, uniformData, workgroups);
    },
    scratch: createGpuScratch,
    dispose() {
      resources.dispose();
    }
  };
}
function createTfTier(backend) {
  const resources = createResourceSet();
  return {
    kind: "transform-feedback",
    backend,
    createBuffer(init, usage) {
      const id = backend.createBuffer(init, usage);
      resources.add(() => backend.deleteBuffer(id));
      return id;
    },
    readBuffer(bufferId, dst) {
      return backend.readBuffer(bufferId, dst);
    },
    updateBuffer(bufferId, data, byteOffset) {
      backend.updateBuffer(bufferId, data, byteOffset);
    },
    createTexture(width, height, options) {
      const id = backend.createTexture(width, height, options);
      resources.add(() => backend.deleteTexture(id));
      return id;
    },
    texSubImage2D(textureId, x, y, width, height, bytes) {
      backend.texSubImage2D(textureId, x, y, width, height, bytes);
    },
    texSubImage2DBuffer(textureId, x, y, width, height, bufferId, byteOffset) {
      backend.texSubImage2DBuffer(textureId, x, y, width, height, bufferId, byteOffset);
    },
    createPass(desc) {
      const id = backend.createTransformPass(desc);
      resources.add(() => backend.deleteTransformPass(id));
      return id;
    },
    runPass(passId, vertexCount, bindings) {
      backend.runTransformPass(passId, vertexCount, bindings);
    },
    scratch: createGpuScratch,
    dispose() {
      resources.dispose();
    }
  };
}
function createGpgpu(backend) {
  if (typeof backend.createCompute === "function") {
    return createSsboTier(backend);
  }
  if (typeof backend.createTransformPass === "function") {
    return createTfTier(backend);
  }
  throw new Error("rune/core: createGpgpu needs a WebGPU compute facade (createCompute) or a WebGL2 transform-feedback facade (createTransformPass)");
}
var GPU_BUFFER_USAGE;
var init_gpgpu = __esm(() => {
  GPU_BUFFER_USAGE = {
    MAP_READ: 1,
    MAP_WRITE: 2,
    COPY_SRC: 4,
    COPY_DST: 8,
    INDEX: 16,
    VERTEX: 32,
    UNIFORM: 64,
    STORAGE: 128,
    INDIRECT: 256
  };
});

// packages/core/src/noise.ts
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
function simplex3(x, y, z) {
  const s = (x + y + z) * F3;
  const i = Math.floor(x + s), j = Math.floor(y + s), k = Math.floor(z + s);
  const t = (i + j + k) * G3;
  const x0 = x - (i - t), y0 = y - (j - t), z0 = z - (k - t);
  let i1, j1, k1, i2, j2, k2;
  if (x0 >= y0) {
    if (y0 >= z0) {
      i1 = 1;
      j1 = 0;
      k1 = 0;
      i2 = 1;
      j2 = 1;
      k2 = 0;
    } else if (x0 >= z0) {
      i1 = 1;
      j1 = 0;
      k1 = 0;
      i2 = 1;
      j2 = 0;
      k2 = 1;
    } else {
      i1 = 0;
      j1 = 0;
      k1 = 1;
      i2 = 1;
      j2 = 0;
      k2 = 1;
    }
  } else {
    if (y0 < z0) {
      i1 = 0;
      j1 = 0;
      k1 = 1;
      i2 = 0;
      j2 = 1;
      k2 = 1;
    } else if (x0 < z0) {
      i1 = 0;
      j1 = 1;
      k1 = 0;
      i2 = 0;
      j2 = 1;
      k2 = 1;
    } else {
      i1 = 0;
      j1 = 1;
      k1 = 0;
      i2 = 1;
      j2 = 1;
      k2 = 0;
    }
  }
  const x1 = x0 - i1 + G3, y1 = y0 - j1 + G3, z1 = z0 - k1 + G3;
  const x2 = x0 - i2 + 2 * G3, y2 = y0 - j2 + 2 * G3, z2 = z0 - k2 + 2 * G3;
  const x3 = x0 - 1 + 3 * G3, y3 = y0 - 1 + 3 * G3, z3 = z0 - 1 + 3 * G3;
  const ii = i & 255, jj = j & 255, kk = k & 255;
  let n = 0;
  let t0 = 0.6 - x0 * x0 - y0 * y0 - z0 * z0;
  if (t0 > 0) {
    const g = GRAD_OFF[ii + PERM[jj + PERM[kk]]];
    t0 *= t0;
    n += t0 * t0 * (GRAD3[g] * x0 + GRAD3[g + 1] * y0 + GRAD3[g + 2] * z0);
  }
  let t1 = 0.6 - x1 * x1 - y1 * y1 - z1 * z1;
  if (t1 > 0) {
    const g = GRAD_OFF[ii + i1 + PERM[jj + j1 + PERM[kk + k1]]];
    t1 *= t1;
    n += t1 * t1 * (GRAD3[g] * x1 + GRAD3[g + 1] * y1 + GRAD3[g + 2] * z1);
  }
  let t2 = 0.6 - x2 * x2 - y2 * y2 - z2 * z2;
  if (t2 > 0) {
    const g = GRAD_OFF[ii + i2 + PERM[jj + j2 + PERM[kk + k2]]];
    t2 *= t2;
    n += t2 * t2 * (GRAD3[g] * x2 + GRAD3[g + 1] * y2 + GRAD3[g + 2] * z2);
  }
  let t3 = 0.6 - x3 * x3 - y3 * y3 - z3 * z3;
  if (t3 > 0) {
    const g = GRAD_OFF[ii + 1 + PERM[jj + 1 + PERM[kk + 1]]];
    t3 *= t3;
    n += t3 * t3 * (GRAD3[g] * x3 + GRAD3[g + 1] * y3 + GRAD3[g + 2] * z3);
  }
  return 32 * n;
}
var F3, G3, PERM, GRAD3, GRAD_OFF;
var init_noise = __esm(() => {
  F3 = 1 / 3;
  G3 = 1 / 6;
  PERM = buildPerm();
  GRAD3 = new Int8Array([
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
  GRAD_OFF = new Uint8Array(512);
  for (let i = 0;i < 512; i++)
    GRAD_OFF[i] = PERM[i] % 12 * 3;
});

// packages/core/src/random.ts
function hash01(seed, index, salt) {
  let h = Math.imul(seed | 0, 374761393) + Math.imul(index | 0, 668265263) + Math.imul(salt | 0, 2246822519) | 0;
  h = Math.imul(h ^ h >>> 13, 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

// packages/core/src/frustum.ts
function frustumPlanes(viewProj, out) {
  if (viewProj.length !== 16) {
    throw new Error(`rune/core: frustumPlanes — the view-projection is 16 numbers, column-major (got ${viewProj.length})`);
  }
  const o = out ?? new Float32Array(24);
  for (let p = 0;p < 6; p++) {
    const axis = p >> 1;
    const sign = (p & 1) === 0 ? 1 : -1;
    const nx = viewProj[3] + sign * viewProj[axis];
    const ny = viewProj[7] + sign * viewProj[4 + axis];
    const nz = viewProj[11] + sign * viewProj[8 + axis];
    const d = viewProj[15] + sign * viewProj[12 + axis];
    const len = Math.sqrt(nx * nx + ny * ny + nz * nz);
    const inv = len > 0.000000000001 ? 1 / len : 0;
    o[p * 4] = nx * inv;
    o[p * 4 + 1] = ny * inv;
    o[p * 4 + 2] = nz * inv;
    o[p * 4 + 3] = d * inv;
  }
  return o;
}
function classifySphere(planes, cx, cy, cz, radius) {
  let insideAll = true;
  for (let i = 0;i < 6; i++) {
    const o = i * 4;
    const d = planes[o] * cx + planes[o + 1] * cy + planes[o + 2] * cz + planes[o + 3];
    if (d < -radius)
      return SPHERE_OUTSIDE;
    if (d < radius)
      insideAll = false;
  }
  return insideAll ? SPHERE_INSIDE : SPHERE_INTERSECT;
}
function sphereOutsideFrustum(planes, cx, cy, cz, radius) {
  for (let i = 0;i < 6; i++) {
    const o = i * 4;
    if (planes[o] * cx + planes[o + 1] * cy + planes[o + 2] * cz + planes[o + 3] <= -radius) {
      return true;
    }
  }
  return false;
}
var SPHERE_OUTSIDE = 0, SPHERE_INTERSECT = 1, SPHERE_INSIDE = 2, FRUSTUM_PLANE_COUNT = 6;

// packages/core/src/spatial.ts
function aabbOutsideFrustum(planes, cx, cy, cz, hx, hy, hz) {
  for (let i = 0;i < FRUSTUM_PLANE_COUNT; i++) {
    const o = i * 4;
    const reach = Math.abs(planes[o]) * hx + Math.abs(planes[o + 1]) * hy + Math.abs(planes[o + 2]) * hz;
    if (planes[o] * cx + planes[o + 1] * cy + planes[o + 2] * cz + planes[o + 3] < -reach) {
      return true;
    }
  }
  return false;
}
function aabbInsideFrustum(planes, cx, cy, cz, hx, hy, hz) {
  for (let i = 0;i < FRUSTUM_PLANE_COUNT; i++) {
    const o = i * 4;
    const reach = Math.abs(planes[o]) * hx + Math.abs(planes[o + 1]) * hy + Math.abs(planes[o + 2]) * hz;
    if (planes[o] * cx + planes[o + 1] * cy + planes[o + 2] * cz + planes[o + 3] < reach) {
      return false;
    }
  }
  return true;
}
function boundsOverlap(b, min, max) {
  return b.minx < max[0] && b.maxx > min[0] && b.miny < max[1] && b.maxy > min[1] && b.minz < max[2] && b.maxz > min[2];
}
function boxReachesSphere(b, cx, cy, cz, radius) {
  const dx = Math.max(b.minx - cx, 0, cx - b.maxx);
  const dy = Math.max(b.miny - cy, 0, cy - b.maxy);
  const dz = Math.max(b.minz - cz, 0, cz - b.maxz);
  return dx * dx + dy * dy + dz * dz <= radius * radius;
}
function slabEnter(ox, oy, oz, ix, iy, iz, minx, miny, minz, maxx, maxy, maxz, t0, t1) {
  let en = t0;
  let ex = t1;
  if (ix === Infinity || ix === -Infinity) {
    if (ox < minx || ox > maxx)
      return -1;
  } else {
    let ta = (minx - ox) * ix;
    let tb = (maxx - ox) * ix;
    if (ta > tb) {
      const s = ta;
      ta = tb;
      tb = s;
    }
    if (ta > en)
      en = ta;
    if (tb < ex)
      ex = tb;
    if (en > ex)
      return -1;
  }
  if (iy === Infinity || iy === -Infinity) {
    if (oy < miny || oy > maxy)
      return -1;
  } else {
    let ta = (miny - oy) * iy;
    let tb = (maxy - oy) * iy;
    if (ta > tb) {
      const s = ta;
      ta = tb;
      tb = s;
    }
    if (ta > en)
      en = ta;
    if (tb < ex)
      ex = tb;
    if (en > ex)
      return -1;
  }
  if (iz === Infinity || iz === -Infinity) {
    if (oz < minz || oz > maxz)
      return -1;
  } else {
    let ta = (minz - oz) * iz;
    let tb = (maxz - oz) * iz;
    if (ta > tb) {
      const s = ta;
      ta = tb;
      tb = s;
    }
    if (ta > en)
      en = ta;
    if (tb < ex)
      ex = tb;
    if (en > ex)
      return -1;
  }
  slabExit = ex;
  return en;
}
function kitRows(cap) {
  const c = Math.max(16, cap);
  return { cap: c, n: 0, geo: new Float64Array(c * 6), ids: new Int32Array(c) };
}
function growRows(rows, need) {
  if (need <= rows.cap)
    return;
  let cap = rows.cap * 2;
  while (cap < need)
    cap *= 2;
  const geo = new Float64Array(cap * 6);
  geo.set(rows.geo);
  const ids = new Int32Array(cap);
  ids.set(rows.ids);
  rows.cap = cap;
  rows.geo = geo;
  rows.ids = ids;
}
function allocRow(rows, id) {
  growRows(rows, rows.n + 1);
  const row = rows.n++;
  rows.ids[row] = id;
  return row;
}
function assertKitId(id) {
  if (!Number.isInteger(id) || id < 0 || id > 2147483647) {
    throw new Error(`spatial kit: box id must be a non-negative int32 (got ${id})`);
  }
}
function unionRows(rows, list) {
  const geo = rows.geo;
  let minx = Infinity, miny = Infinity, minz = Infinity;
  let maxx = -Infinity, maxy = -Infinity, maxz = -Infinity;
  for (let i = 0;i < list.length; i++) {
    const o = list[i] * 6;
    if (geo[o] - geo[o + 3] < minx)
      minx = geo[o] - geo[o + 3];
    if (geo[o + 1] - geo[o + 4] < miny)
      miny = geo[o + 1] - geo[o + 4];
    if (geo[o + 2] - geo[o + 5] < minz)
      minz = geo[o + 2] - geo[o + 5];
    if (geo[o] + geo[o + 3] > maxx)
      maxx = geo[o] + geo[o + 3];
    if (geo[o + 1] + geo[o + 4] > maxy)
      maxy = geo[o + 1] + geo[o + 4];
    if (geo[o + 2] + geo[o + 5] > maxz)
      maxz = geo[o + 2] + geo[o + 5];
  }
  return { minx, miny, minz, maxx, maxy, maxz };
}
function buildOctree(items, options) {
  const rows = kitRows(items.length);
  for (let i = 0;i < items.length; i++) {
    const it = items[i];
    assertKitId(it.id);
    const row = allocRow(rows, it.id);
    const o = row * 6;
    rows.geo[o] = it.cx;
    rows.geo[o + 1] = it.cy;
    rows.geo[o + 2] = it.cz;
    rows.geo[o + 3] = it.hx;
    rows.geo[o + 4] = it.hy;
    rows.geo[o + 5] = it.hz;
  }
  return octreeFromRows(rows, items.length, options);
}
function buildOctreeRecords(view, options) {
  const rows = kitRows(view.count);
  const w = view.words;
  const cOff = view.base + view.center;
  const hOff = view.base + view.half;
  const stride = view.stride;
  const geo = rows.geo;
  for (let i = 0;i < view.count; i++) {
    const co = cOff + i * stride;
    const ho = hOff + i * stride;
    rows.ids[i] = i;
    const o = i * 6;
    geo[o] = w[co];
    geo[o + 1] = w[co + 1];
    geo[o + 2] = w[co + 2];
    geo[o + 3] = w[ho];
    geo[o + 4] = w[ho + 1];
    geo[o + 5] = w[ho + 2];
  }
  rows.n = view.count;
  return octreeFromRows(rows, view.count, options);
}
function octreeFromRows(rows, count, options) {
  const capacity = Math.max(1, options?.capacity ?? 8);
  const maxDepth = Math.max(1, options?.maxDepth ?? 12);
  const planeMask = options?.planeMask ?? true;
  let nodes = 0;
  let leaves = 0;
  let depth2 = 0;
  function cellDegenerate(cell) {
    return cell.maxx - cell.minx <= 0.000000001 || cell.maxy - cell.miny <= 0.000000001 || cell.maxz - cell.minz <= 0.000000001;
  }
  function octantMask(row, cell) {
    const g = rows.geo;
    const o = row * 6;
    const mx = (cell.minx + cell.maxx) * 0.5;
    const my = (cell.miny + cell.maxy) * 0.5;
    const mz = (cell.minz + cell.maxz) * 0.5;
    const lox = g[o] - g[o + 3], hix = g[o] + g[o + 3];
    const loy = g[o + 1] - g[o + 4], hiy = g[o + 1] + g[o + 4];
    const loz = g[o + 2] - g[o + 5], hiz = g[o + 2] + g[o + 5];
    let mask = 0;
    for (let x = 0;x < 2; x++) {
      if (x === 0 ? lox >= mx : hix <= mx)
        continue;
      for (let y = 0;y < 2; y++) {
        if (y === 0 ? loy >= my : hiy <= my)
          continue;
        for (let z = 0;z < 2; z++) {
          if (z === 0 ? loz >= mz : hiz <= mz)
            continue;
          mask |= 1 << y * 4 + z * 2 + x;
        }
      }
    }
    return mask;
  }
  function childCell(cell, k) {
    const mx = (cell.minx + cell.maxx) * 0.5;
    const my = (cell.miny + cell.maxy) * 0.5;
    const mz = (cell.minz + cell.maxz) * 0.5;
    const x = k & 1, z = k >> 1 & 1, y = k >> 2;
    return {
      minx: x === 0 ? cell.minx : mx,
      maxx: x === 0 ? mx : cell.maxx,
      miny: y === 0 ? cell.miny : my,
      maxy: y === 0 ? my : cell.maxy,
      minz: z === 0 ? cell.minz : mz,
      maxz: z === 0 ? mz : cell.maxz
    };
  }
  function makeLeaf(itemsAt, cell, level) {
    nodes++;
    if (level > depth2)
      depth2 = level;
    leaves++;
    return { b: cell, items: itemsAt, kids: null, level };
  }
  function buildNode(itemsAt, cell, level) {
    if (itemsAt.length <= capacity || level >= maxDepth || cellDegenerate(cell)) {
      return makeLeaf(itemsAt, cell, level);
    }
    return splitOrLeaf(itemsAt, cell, level);
  }
  function splitOrLeaf(itemsAt, cell, level) {
    nodes++;
    if (level > depth2)
      depth2 = level;
    const octants = Array.from({ length: 8 }, () => []);
    for (let i = 0;i < itemsAt.length; i++) {
      const hit = octantMask(itemsAt[i], cell);
      if (hit === 0)
        continue;
      for (let k = 0;k < 8; k++)
        if (hit & 1 << k)
          octants[k].push(itemsAt[i]);
    }
    let progress = false;
    for (const o of octants) {
      if (o.length > 0 && o.length < itemsAt.length) {
        progress = true;
        break;
      }
    }
    if (!progress) {
      return makeLeaf(itemsAt, cell, level);
    }
    const kids = octants.map((o, k) => o.length === 0 ? null : buildNode(o, childCell(cell, k), level + 1));
    return { b: cell, items: null, kids, level };
  }
  function growLeaf(n) {
    if (n.items === null)
      return;
    const itemsAt = n.items;
    if (n.level >= maxDepth || cellDegenerate(n.b))
      return;
    const octants = Array.from({ length: 8 }, () => []);
    for (let i = 0;i < itemsAt.length; i++) {
      const hit = octantMask(itemsAt[i], n.b);
      if (hit === 0)
        continue;
      for (let k = 0;k < 8; k++)
        if (hit & 1 << k)
          octants[k].push(itemsAt[i]);
    }
    let progress = false;
    for (const o of octants) {
      if (o.length > 0 && o.length < itemsAt.length) {
        progress = true;
        break;
      }
    }
    if (!progress)
      return;
    leaves--;
    const kids = octants.map((o, k) => o.length === 0 ? null : buildNode(o, childCell(n.b, k), n.level + 1));
    n.items = null;
    n.kids = kids;
  }
  const initial = new Array(count);
  for (let i = 0;i < count; i++)
    initial[i] = i;
  let root = buildNode(initial, unionRows(rows, initial), 1);
  const rowOf = new Map;
  for (let i = 0;i < count; i++)
    rowOf.set(rows.ids[i], i);
  const moved = new Map;
  const removed = new Set;
  let maxId = 0;
  for (let i = 0;i < count; i++)
    if (rows.ids[i] > maxId)
      maxId = rows.ids[i];
  let seen = new Uint8Array(maxId + 1);
  let stamp = 0;
  const out = [];
  const hits = [];
  function beginQuery() {
    out.length = 0;
    stamp++;
    if (stamp >= 255) {
      seen.fill(0);
      stamp = 1;
    }
  }
  function ensureCapacity(id) {
    if (id < seen.length)
      return;
    const grown = new Uint8Array(Math.max(seen.length * 2, id + 1));
    grown.set(seen);
    seen = grown;
  }
  let planeTests = 0;
  function maskedPlanes(planes, cx, cy, cz, hx, hy, hz, mask, full) {
    let m = full ? 63 : mask;
    for (let i = 0;i < 6; i++) {
      const bit = 1 << i;
      if ((m & bit) === 0)
        continue;
      planeTests++;
      const o = i * 4;
      const ax = planes[o], ay = planes[o + 1], az = planes[o + 2];
      const reach = Math.abs(ax) * hx + Math.abs(ay) * hy + Math.abs(az) * hz;
      const d = ax * cx + ay * cy + az * cz + planes[o + 3];
      if (d < -reach)
        return FRUSTUM_PRUNED;
      if (d >= reach)
        m &= ~bit;
    }
    return m;
  }
  function walkFrustum(n, planes, mask) {
    if (mask !== 0) {
      const cx = (n.b.minx + n.b.maxx) * 0.5;
      const cy = (n.b.miny + n.b.maxy) * 0.5;
      const cz = (n.b.minz + n.b.maxz) * 0.5;
      const hx = (n.b.maxx - n.b.minx) * 0.5;
      const hy = (n.b.maxy - n.b.miny) * 0.5;
      const hz = (n.b.maxz - n.b.minz) * 0.5;
      const r = maskedPlanes(planes, cx, cy, cz, hx, hy, hz, mask, !planeMask);
      if (r === FRUSTUM_PRUNED)
        return;
      mask = r;
    }
    if (n.items !== null) {
      const g = rows.geo;
      const ids = rows.ids;
      const items = n.items;
      if (mask === 0) {
        for (let i = 0;i < items.length; i++) {
          const row = items[i];
          const id = ids[row];
          if (removed.has(id) || moved.has(id))
            continue;
          if (seen[id] !== stamp) {
            seen[id] = stamp;
            out.push(id);
          }
        }
      } else {
        for (let i = 0;i < items.length; i++) {
          const row = items[i];
          const id = ids[row];
          if (removed.has(id) || moved.has(id))
            continue;
          if (seen[id] === stamp)
            continue;
          seen[id] = stamp;
          const o = row * 6;
          if (!aabbOutsideFrustum(planes, g[o], g[o + 1], g[o + 2], g[o + 3], g[o + 4], g[o + 5]))
            out.push(id);
        }
      }
      return;
    }
    const kids = n.kids;
    if (kids !== null) {
      for (const k of kids) {
        if (k !== null)
          walkFrustum(k, planes, mask);
      }
    }
  }
  function walkBox(n, min, max) {
    if (!boundsOverlap(n.b, min, max))
      return;
    if (n.items !== null) {
      const g = rows.geo;
      const ids = rows.ids;
      const items = n.items;
      for (let i = 0;i < items.length; i++) {
        const row = items[i];
        const id = ids[row];
        if (removed.has(id) || moved.has(id))
          continue;
        if (seen[id] === stamp)
          continue;
        seen[id] = stamp;
        const o = row * 6;
        if (g[o] + g[o + 3] > min[0] && g[o] - g[o + 3] < max[0] && g[o + 1] + g[o + 4] > min[1] && g[o + 1] - g[o + 4] < max[1] && g[o + 2] + g[o + 5] > min[2] && g[o + 2] - g[o + 5] < max[2]) {
          out.push(id);
        }
      }
      return;
    }
    const kids = n.kids;
    if (kids !== null) {
      for (const k of kids) {
        if (k !== null)
          walkBox(k, min, max);
      }
    }
  }
  function walkSphere(n, cx, cy, cz, radius) {
    if (!boxReachesSphere(n.b, cx, cy, cz, radius))
      return;
    if (n.items !== null) {
      const g = rows.geo;
      const ids = rows.ids;
      const items = n.items;
      for (let i = 0;i < items.length; i++) {
        const row = items[i];
        const id = ids[row];
        if (removed.has(id) || moved.has(id))
          continue;
        if (seen[id] === stamp)
          continue;
        seen[id] = stamp;
        const o = row * 6;
        const dx = Math.max(g[o] - g[o + 3] - cx, 0, cx - (g[o] + g[o + 3]));
        const dy = Math.max(g[o + 1] - g[o + 4] - cy, 0, cy - (g[o + 1] + g[o + 4]));
        const dz = Math.max(g[o + 2] - g[o + 5] - cz, 0, cz - (g[o + 2] + g[o + 5]));
        if (dx * dx + dy * dy + dz * dz <= radius * radius)
          out.push(id);
      }
      return;
    }
    const kids = n.kids;
    if (kids !== null) {
      for (const k of kids) {
        if (k !== null)
          walkSphere(k, cx, cy, cz, radius);
      }
    }
  }
  function walkPoint(n, x, y, z) {
    if (x < n.b.minx || x > n.b.maxx || y < n.b.miny || y > n.b.maxy || z < n.b.minz || z > n.b.maxz)
      return;
    if (n.items !== null) {
      const g = rows.geo;
      const ids = rows.ids;
      const items = n.items;
      for (let i = 0;i < items.length; i++) {
        const row = items[i];
        const id = ids[row];
        if (removed.has(id) || moved.has(id))
          continue;
        if (seen[id] === stamp)
          continue;
        seen[id] = stamp;
        const o = row * 6;
        if (Math.abs(x - g[o]) <= g[o + 3] && Math.abs(y - g[o + 1]) <= g[o + 4] && Math.abs(z - g[o + 2]) <= g[o + 5]) {
          out.push(id);
        }
      }
      return;
    }
    const kids = n.kids;
    if (kids !== null) {
      for (const k of kids) {
        if (k !== null)
          walkPoint(k, x, y, z);
      }
    }
  }
  function walkRay(n, ox, oy, oz, ix, iy, iz, t0, t1) {
    const en = slabEnter(ox, oy, oz, ix, iy, iz, n.b.minx, n.b.miny, n.b.minz, n.b.maxx, n.b.maxy, n.b.maxz, t0, t1);
    if (en < 0)
      return;
    const ex = slabExit;
    if (n.items !== null) {
      const g = rows.geo;
      const ids = rows.ids;
      const items = n.items;
      for (let i = 0;i < items.length; i++) {
        const row = items[i];
        const id = ids[row];
        if (removed.has(id) || moved.has(id))
          continue;
        if (seen[id] === stamp)
          continue;
        seen[id] = stamp;
        const o = row * 6;
        const hit = slabEnter(ox, oy, oz, ix, iy, iz, g[o] - g[o + 3], g[o + 1] - g[o + 4], g[o + 2] - g[o + 5], g[o] + g[o + 3], g[o + 1] + g[o + 4], g[o + 2] + g[o + 5], 0, Infinity);
        if (hit >= 0)
          hits.push({ id, t: hit });
      }
      return;
    }
    const kids = n.kids;
    if (kids !== null) {
      for (const k of kids) {
        if (k !== null)
          walkRay(k, ox, oy, oz, ix, iy, iz, en, ex);
      }
    }
  }
  function walkRayFirst(n, ox, oy, oz, ix, iy, iz, t0, t1, best) {
    if (t0 > best.t)
      return;
    const en = slabEnter(ox, oy, oz, ix, iy, iz, n.b.minx, n.b.miny, n.b.minz, n.b.maxx, n.b.maxy, n.b.maxz, t0, t1);
    if (en < 0 || en > best.t)
      return;
    const ex = slabExit;
    if (n.items !== null) {
      const g = rows.geo;
      const ids = rows.ids;
      const items = n.items;
      for (let i = 0;i < items.length; i++) {
        const row = items[i];
        const id = ids[row];
        if (removed.has(id) || moved.has(id))
          continue;
        const o = row * 6;
        const hit = slabEnter(ox, oy, oz, ix, iy, iz, g[o] - g[o + 3], g[o + 1] - g[o + 4], g[o + 2] - g[o + 5], g[o] + g[o + 3], g[o + 1] + g[o + 4], g[o + 2] + g[o + 5], 0, best.t);
        if (hit >= 0 && hit < best.t) {
          best.t = hit;
          best.id = id;
        }
      }
      return;
    }
    const kids = n.kids;
    if (kids !== null) {
      for (const k of kids) {
        if (k !== null)
          walkRayFirst(k, ox, oy, oz, ix, iy, iz, en, ex, best);
      }
    }
  }
  function insertAt(n, row) {
    const g = rows.geo;
    const o = row * 6;
    if (g[o] - g[o + 3] < n.b.minx)
      n.b.minx = g[o] - g[o + 3];
    if (g[o + 1] - g[o + 4] < n.b.miny)
      n.b.miny = g[o + 1] - g[o + 4];
    if (g[o + 2] - g[o + 5] < n.b.minz)
      n.b.minz = g[o + 2] - g[o + 5];
    if (g[o] + g[o + 3] > n.b.maxx)
      n.b.maxx = g[o] + g[o + 3];
    if (g[o + 1] + g[o + 4] > n.b.maxy)
      n.b.maxy = g[o + 1] + g[o + 4];
    if (g[o + 2] + g[o + 5] > n.b.maxz)
      n.b.maxz = g[o + 2] + g[o + 5];
    if (n.items !== null) {
      n.items.push(row);
      if (n.items.length > capacity)
        growLeaf(n);
      return;
    }
    const kids = n.kids;
    if (kids === null)
      return;
    const hit = octantMask(row, n.b);
    if (hit === 0)
      return;
    for (let k = 0;k < 8; k++) {
      if (hit & 1 << k) {
        const kid = kids[k];
        if (kid !== null)
          insertAt(kid, row);
      }
    }
  }
  function laneFrustum(planes) {
    const g = rows.geo;
    for (const row of moved.values()) {
      const id = rows.ids[row];
      if (seen[id] === stamp)
        continue;
      seen[id] = stamp;
      const o = row * 6;
      if (!aabbOutsideFrustum(planes, g[o], g[o + 1], g[o + 2], g[o + 3], g[o + 4], g[o + 5]))
        out.push(id);
    }
  }
  function laneBox(min, max) {
    const g = rows.geo;
    for (const row of moved.values()) {
      const id = rows.ids[row];
      if (seen[id] === stamp)
        continue;
      seen[id] = stamp;
      const o = row * 6;
      if (g[o] + g[o + 3] > min[0] && g[o] - g[o + 3] < max[0] && g[o + 1] + g[o + 4] > min[1] && g[o + 1] - g[o + 4] < max[1] && g[o + 2] + g[o + 5] > min[2] && g[o + 2] - g[o + 5] < max[2])
        out.push(id);
    }
  }
  function laneSphere(cx, cy, cz, radius) {
    const g = rows.geo;
    for (const row of moved.values()) {
      const id = rows.ids[row];
      if (seen[id] === stamp)
        continue;
      seen[id] = stamp;
      const o = row * 6;
      const dx = Math.max(g[o] - g[o + 3] - cx, 0, cx - (g[o] + g[o + 3]));
      const dy = Math.max(g[o + 1] - g[o + 4] - cy, 0, cy - (g[o + 1] + g[o + 4]));
      const dz = Math.max(g[o + 2] - g[o + 5] - cz, 0, cz - (g[o + 2] + g[o + 5]));
      if (dx * dx + dy * dy + dz * dz <= radius * radius)
        out.push(id);
    }
  }
  function lanePoint(x, y, z) {
    const g = rows.geo;
    for (const row of moved.values()) {
      const id = rows.ids[row];
      if (seen[id] === stamp)
        continue;
      seen[id] = stamp;
      const o = row * 6;
      if (Math.abs(x - g[o]) <= g[o + 3] && Math.abs(y - g[o + 1]) <= g[o + 4] && Math.abs(z - g[o + 2]) <= g[o + 5])
        out.push(id);
    }
  }
  function laneRay(ox, oy, oz, ix, iy, iz) {
    const g = rows.geo;
    for (const row of moved.values()) {
      const id = rows.ids[row];
      if (seen[id] === stamp)
        continue;
      seen[id] = stamp;
      const o = row * 6;
      const hit = slabEnter(ox, oy, oz, ix, iy, iz, g[o] - g[o + 3], g[o + 1] - g[o + 4], g[o + 2] - g[o + 5], g[o] + g[o + 3], g[o + 1] + g[o + 4], g[o + 2] + g[o + 5], 0, Infinity);
      if (hit >= 0)
        hits.push({ id, t: hit });
    }
  }
  function laneRayFirst(ox, oy, oz, ix, iy, iz, best) {
    const g = rows.geo;
    for (const row of moved.values()) {
      const id = rows.ids[row];
      const o = row * 6;
      const hit = slabEnter(ox, oy, oz, ix, iy, iz, g[o] - g[o + 3], g[o + 1] - g[o + 4], g[o + 2] - g[o + 5], g[o] + g[o + 3], g[o + 1] + g[o + 4], g[o + 2] + g[o + 5], 0, best.t);
      if (hit >= 0 && hit < best.t) {
        best.t = hit;
        best.id = id;
      }
    }
  }
  function rebuild() {
    const live = [];
    for (const row of rowOf.values())
      live.push(row);
    const geo = rows.geo;
    const ids = rows.ids;
    for (let k = 0;k < live.length; k++) {
      const src = live[k];
      if (src !== k) {
        const so = src * 6, to = k * 6;
        for (let f = 0;f < 6; f++)
          geo[to + f] = geo[so + f];
        ids[k] = ids[src];
      }
      rowOf.set(ids[k], k);
    }
    rows.n = live.length;
    removed.clear();
    nodes = 0;
    leaves = 0;
    depth2 = 0;
    moved.clear();
    const fresh = new Array(live.length);
    for (let i = 0;i < live.length; i++)
      fresh[i] = i;
    root = buildNode(fresh, unionRows(rows, fresh), 1);
  }
  const index = {
    kind: "octree",
    count,
    get live() {
      return rowOf.size;
    },
    stats: {
      get nodes() {
        return nodes;
      },
      get leaves() {
        return leaves;
      },
      get depth() {
        return depth2;
      },
      get lane() {
        return moved.size;
      },
      items: count
    },
    get planeTests() {
      return planeTests;
    },
    queryFrustum(planes) {
      beginQuery();
      planeTests = 0;
      walkFrustum(root, planes, 63);
      laneFrustum(planes);
      return Uint32Array.from(out);
    },
    queryBox(min, max) {
      beginQuery();
      walkBox(root, min, max);
      laneBox(min, max);
      return Uint32Array.from(out);
    },
    querySphere(cx, cy, cz, radius) {
      beginQuery();
      walkSphere(root, cx, cy, cz, radius);
      laneSphere(cx, cy, cz, radius);
      return Uint32Array.from(out);
    },
    queryPoint(x, y, z) {
      beginQuery();
      walkPoint(root, x, y, z);
      lanePoint(x, y, z);
      return Uint32Array.from(out);
    },
    queryRay(ox, oy, oz, dx, dy, dz) {
      beginQuery();
      hits.length = 0;
      const ix = dx !== 0 ? 1 / dx : Infinity;
      const iy = dy !== 0 ? 1 / dy : Infinity;
      const iz = dz !== 0 ? 1 / dz : Infinity;
      walkRay(root, ox, oy, oz, ix, iy, iz, 0, Infinity);
      laneRay(ox, oy, oz, ix, iy, iz);
      hits.sort((a, b) => a.t - b.t);
      return hits.slice();
    },
    raycast(ox, oy, oz, dx, dy, dz) {
      const ix = dx !== 0 ? 1 / dx : Infinity;
      const iy = dy !== 0 ? 1 / dy : Infinity;
      const iz = dz !== 0 ? 1 / dz : Infinity;
      const best = { t: Infinity, id: -1 };
      walkRayFirst(root, ox, oy, oz, ix, iy, iz, 0, Infinity, best);
      laneRayFirst(ox, oy, oz, ix, iy, iz, best);
      return best.id >= 0 ? { id: best.id, t: best.t } : null;
    },
    insert(box) {
      this.insertBox(box.id, box.cx, box.cy, box.cz, box.hx, box.hy, box.hz);
    },
    insertBox(id, cx, cy, cz, hx, hy, hz) {
      assertKitId(id);
      maxId = Math.max(maxId, id);
      ensureCapacity(id);
      let row = rowOf.get(id);
      if (row === undefined)
        row = allocRow(rows, id);
      const known = removed.delete(id) || rowOf.has(id);
      const o = row * 6;
      rows.geo[o] = cx;
      rows.geo[o + 1] = cy;
      rows.geo[o + 2] = cz;
      rows.geo[o + 3] = hx;
      rows.geo[o + 4] = hy;
      rows.geo[o + 5] = hz;
      rowOf.set(id, row);
      if (known) {
        moved.set(id, row);
        return;
      }
      insertAt(root, row);
    },
    remove(id) {
      if (removed.has(id))
        return;
      removed.add(id);
      rowOf.delete(id);
      moved.delete(id);
    },
    update(box) {
      this.updateBox(box.id, box.cx, box.cy, box.cz, box.hx, box.hy, box.hz);
    },
    updateBox(id, cx, cy, cz, hx, hy, hz) {
      const row = rowOf.get(id);
      if (row !== undefined) {
        const o = row * 6;
        rows.geo[o] = cx;
        rows.geo[o + 1] = cy;
        rows.geo[o + 2] = cz;
        rows.geo[o + 3] = hx;
        rows.geo[o + 4] = hy;
        rows.geo[o + 5] = hz;
        moved.set(id, row);
        return;
      }
      this.insertBox(id, cx, cy, cz, hx, hy, hz);
    },
    rebuild
  };
  return index;
}
function buildBVH(items, options) {
  const rows = kitRows(items.length);
  for (let i = 0;i < items.length; i++) {
    const it = items[i];
    assertKitId(it.id);
    const row = allocRow(rows, it.id);
    const o = row * 6;
    rows.geo[o] = it.cx;
    rows.geo[o + 1] = it.cy;
    rows.geo[o + 2] = it.cz;
    rows.geo[o + 3] = it.hx;
    rows.geo[o + 4] = it.hy;
    rows.geo[o + 5] = it.hz;
  }
  return bvhFromRows(rows, items.length, options);
}
function buildBVHRecords(view, options) {
  const rows = kitRows(view.count);
  const w = view.words;
  const cOff = view.base + view.center;
  const hOff = view.base + view.half;
  const stride = view.stride;
  const geo = rows.geo;
  for (let i = 0;i < view.count; i++) {
    const co = cOff + i * stride;
    const ho = hOff + i * stride;
    rows.ids[i] = i;
    const o = i * 6;
    geo[o] = w[co];
    geo[o + 1] = w[co + 1];
    geo[o + 2] = w[co + 2];
    geo[o + 3] = w[ho];
    geo[o + 4] = w[ho + 1];
    geo[o + 5] = w[ho + 2];
  }
  rows.n = view.count;
  return bvhFromRows(rows, view.count, options);
}
function bvhFromRows(rows, count, options) {
  const capacity = Math.max(1, options?.capacity ?? 8);
  const planeMask = options?.planeMask ?? true;
  let layout = [];
  let overflow = [];
  const removed = new Set;
  const rowOf = new Map;
  for (let i = 0;i < count; i++)
    rowOf.set(rows.ids[i], i);
  const moved = new Map;
  let nodes = 0;
  let leaves = 0;
  let depth2 = 0;
  let root = null;
  function buildNode(from, to, level) {
    nodes++;
    if (level > depth2)
      depth2 = level;
    const g = rows.geo;
    let minx = Infinity, miny = Infinity, minz = Infinity;
    let maxx = -Infinity, maxy = -Infinity, maxz = -Infinity;
    for (let i = from;i < to; i++) {
      const o = layout[i] * 6;
      if (g[o] - g[o + 3] < minx)
        minx = g[o] - g[o + 3];
      if (g[o + 1] - g[o + 4] < miny)
        miny = g[o + 1] - g[o + 4];
      if (g[o + 2] - g[o + 5] < minz)
        minz = g[o + 2] - g[o + 5];
      if (g[o] + g[o + 3] > maxx)
        maxx = g[o] + g[o + 3];
      if (g[o + 1] + g[o + 4] > maxy)
        maxy = g[o + 1] + g[o + 4];
      if (g[o + 2] + g[o + 5] > maxz)
        maxz = g[o + 2] + g[o + 5];
    }
    const b = { minx, miny, minz, maxx, maxy, maxz };
    if (to - from <= capacity) {
      leaves++;
      return { b, from, to, left: null, right: null };
    }
    const ex = b.maxx - b.minx, ey = b.maxy - b.miny, ez = b.maxz - b.minz;
    const axis = ex >= ey && ex >= ez ? 0 : ey >= ez ? 1 : 2;
    const slice = layout.slice(from, to);
    const geo = rows.geo;
    slice.sort((a, b2) => geo[a * 6 + axis] - geo[b2 * 6 + axis]);
    for (let k = 0;k < slice.length; k++)
      layout[from + k] = slice[k];
    const mid = from + (to - from >> 1);
    return { b, from, to, left: buildNode(from, mid, level + 1), right: buildNode(mid, to, level + 1) };
  }
  function rebuild() {
    const live = [];
    for (const row of rowOf.values())
      live.push(row);
    const geo = rows.geo;
    const ids = rows.ids;
    for (let k = 0;k < live.length; k++) {
      const src = live[k];
      if (src !== k) {
        const so = src * 6, to = k * 6;
        for (let f = 0;f < 6; f++)
          geo[to + f] = geo[so + f];
        ids[k] = ids[src];
      }
      rowOf.set(ids[k], k);
    }
    rows.n = live.length;
    layout = [];
    for (let i = 0;i < live.length; i++)
      layout.push(i);
    overflow = [];
    removed.clear();
    moved.clear();
    nodes = 0;
    leaves = 0;
    depth2 = 0;
    root = layout.length === 0 ? null : buildNode(0, layout.length, 1);
  }
  rebuild();
  const out = [];
  const hits = [];
  let planeTests = 0;
  function maskedPlanes(planes, cx, cy, cz, hx, hy, hz, mask, full) {
    let m = full ? 63 : mask;
    for (let i = 0;i < 6; i++) {
      const bit = 1 << i;
      if ((m & bit) === 0)
        continue;
      planeTests++;
      const o = i * 4;
      const ax = planes[o], ay = planes[o + 1], az = planes[o + 2];
      const reach = Math.abs(ax) * hx + Math.abs(ay) * hy + Math.abs(az) * hz;
      const d = ax * cx + ay * cy + az * cz + planes[o + 3];
      if (d < -reach)
        return FRUSTUM_PRUNED;
      if (d >= reach)
        m &= ~bit;
    }
    return m;
  }
  function itemOutsideMasked(planes, cx, cy, cz, hx, hy, hz, mask) {
    const m = planeMask ? mask : 63;
    for (let i = 0;i < 6; i++) {
      const bit = 1 << i;
      if ((m & bit) === 0)
        continue;
      planeTests++;
      const o = i * 4;
      const ax = planes[o], ay = planes[o + 1], az = planes[o + 2];
      if (ax * cx + ay * cy + az * cz + planes[o + 3] < -(Math.abs(ax) * hx + Math.abs(ay) * hy + Math.abs(az) * hz))
        return true;
    }
    return false;
  }
  function walkFrustum(n, planes, mask) {
    if (mask !== 0) {
      const cx = (n.b.minx + n.b.maxx) * 0.5;
      const cy = (n.b.miny + n.b.maxy) * 0.5;
      const cz = (n.b.minz + n.b.maxz) * 0.5;
      const hx = (n.b.maxx - n.b.minx) * 0.5;
      const hy = (n.b.maxy - n.b.miny) * 0.5;
      const hz = (n.b.maxz - n.b.minz) * 0.5;
      const r2 = maskedPlanes(planes, cx, cy, cz, hx, hy, hz, mask, !planeMask);
      if (r2 === FRUSTUM_PRUNED)
        return;
      mask = r2;
    }
    const l = n.left;
    const r = n.right;
    if (l === null || r === null) {
      const g = rows.geo;
      const ids = rows.ids;
      for (let i = n.from;i < n.to; i++) {
        const row = layout[i];
        const id = ids[row];
        if (removed.has(id) || moved.has(id))
          continue;
        const o = row * 6;
        if (mask === 0 || !itemOutsideMasked(planes, g[o], g[o + 1], g[o + 2], g[o + 3], g[o + 4], g[o + 5], mask)) {
          out.push(id);
        }
      }
      return;
    }
    walkFrustum(l, planes, mask);
    walkFrustum(r, planes, mask);
  }
  function walkBox(n, min, max) {
    if (!boundsOverlap(n.b, min, max))
      return;
    const l = n.left;
    const r = n.right;
    if (l === null || r === null) {
      const g = rows.geo;
      const ids = rows.ids;
      for (let i = n.from;i < n.to; i++) {
        const row = layout[i];
        const id = ids[row];
        if (removed.has(id) || moved.has(id))
          continue;
        const o = row * 6;
        if (g[o] + g[o + 3] > min[0] && g[o] - g[o + 3] < max[0] && g[o + 1] + g[o + 4] > min[1] && g[o + 1] - g[o + 4] < max[1] && g[o + 2] + g[o + 5] > min[2] && g[o + 2] - g[o + 5] < max[2]) {
          out.push(id);
        }
      }
      return;
    }
    walkBox(l, min, max);
    walkBox(r, min, max);
  }
  function walkSphere(n, cx, cy, cz, radius) {
    if (!boxReachesSphere(n.b, cx, cy, cz, radius))
      return;
    const l = n.left;
    const r = n.right;
    if (l === null || r === null) {
      const g = rows.geo;
      const ids = rows.ids;
      for (let i = n.from;i < n.to; i++) {
        const row = layout[i];
        const id = ids[row];
        if (removed.has(id) || moved.has(id))
          continue;
        const o = row * 6;
        const dx = Math.max(g[o] - g[o + 3] - cx, 0, cx - (g[o] + g[o + 3]));
        const dy = Math.max(g[o + 1] - g[o + 4] - cy, 0, cy - (g[o + 1] + g[o + 4]));
        const dz = Math.max(g[o + 2] - g[o + 5] - cz, 0, cz - (g[o + 2] + g[o + 5]));
        if (dx * dx + dy * dy + dz * dz <= radius * radius)
          out.push(id);
      }
      return;
    }
    walkSphere(l, cx, cy, cz, radius);
    walkSphere(r, cx, cy, cz, radius);
  }
  function walkPoint(n, x, y, z) {
    if (x < n.b.minx || x > n.b.maxx || y < n.b.miny || y > n.b.maxy || z < n.b.minz || z > n.b.maxz)
      return;
    const l = n.left;
    const r = n.right;
    if (l === null || r === null) {
      const g = rows.geo;
      const ids = rows.ids;
      for (let i = n.from;i < n.to; i++) {
        const row = layout[i];
        const id = ids[row];
        if (removed.has(id) || moved.has(id))
          continue;
        const o = row * 6;
        if (Math.abs(x - g[o]) <= g[o + 3] && Math.abs(y - g[o + 1]) <= g[o + 4] && Math.abs(z - g[o + 2]) <= g[o + 5]) {
          out.push(id);
        }
      }
      return;
    }
    walkPoint(l, x, y, z);
    walkPoint(r, x, y, z);
  }
  function walkRay(n, ox, oy, oz, ix, iy, iz, t0, t1) {
    const en = slabEnter(ox, oy, oz, ix, iy, iz, n.b.minx, n.b.miny, n.b.minz, n.b.maxx, n.b.maxy, n.b.maxz, t0, t1);
    if (en < 0)
      return;
    const ex = slabExit;
    const l = n.left;
    const r = n.right;
    if (l === null || r === null) {
      const g = rows.geo;
      const ids = rows.ids;
      for (let i = n.from;i < n.to; i++) {
        const row = layout[i];
        const id = ids[row];
        if (removed.has(id) || moved.has(id))
          continue;
        const o = row * 6;
        const hit = slabEnter(ox, oy, oz, ix, iy, iz, g[o] - g[o + 3], g[o + 1] - g[o + 4], g[o + 2] - g[o + 5], g[o] + g[o + 3], g[o + 1] + g[o + 4], g[o + 2] + g[o + 5], 0, t1);
        if (hit >= 0)
          hits.push({ id, t: hit });
      }
      return;
    }
    const cl = slabEnter(ox, oy, oz, ix, iy, iz, l.b.minx, l.b.miny, l.b.minz, l.b.maxx, l.b.maxy, l.b.maxz, en, ex);
    const clEx = cl >= 0 ? slabExit : 0;
    const cr = slabEnter(ox, oy, oz, ix, iy, iz, r.b.minx, r.b.miny, r.b.minz, r.b.maxx, r.b.maxy, r.b.maxz, en, ex);
    const crEx = cr >= 0 ? slabExit : 0;
    if (cl >= 0 && (cr < 0 || cl <= cr)) {
      walkRay(l, ox, oy, oz, ix, iy, iz, cl, clEx);
      if (cr >= 0)
        walkRay(r, ox, oy, oz, ix, iy, iz, cr, crEx);
    } else if (cr >= 0) {
      walkRay(r, ox, oy, oz, ix, iy, iz, cr, crEx);
      if (cl >= 0)
        walkRay(l, ox, oy, oz, ix, iy, iz, cl, clEx);
    }
  }
  function walkRayFirst(n, ox, oy, oz, ix, iy, iz, t0, t1, best) {
    if (t0 > best.t)
      return;
    const en = slabEnter(ox, oy, oz, ix, iy, iz, n.b.minx, n.b.miny, n.b.minz, n.b.maxx, n.b.maxy, n.b.maxz, t0, t1);
    if (en < 0 || en > best.t)
      return;
    const ex = slabExit;
    const l = n.left;
    const r = n.right;
    if (l === null || r === null) {
      const g = rows.geo;
      const ids = rows.ids;
      for (let i = n.from;i < n.to; i++) {
        const row = layout[i];
        const id = ids[row];
        if (removed.has(id) || moved.has(id))
          continue;
        const o = row * 6;
        const hit = slabEnter(ox, oy, oz, ix, iy, iz, g[o] - g[o + 3], g[o + 1] - g[o + 4], g[o + 2] - g[o + 5], g[o] + g[o + 3], g[o + 1] + g[o + 4], g[o + 2] + g[o + 5], 0, best.t);
        if (hit >= 0 && hit < best.t) {
          best.t = hit;
          best.id = id;
        }
      }
      return;
    }
    const cl = slabEnter(ox, oy, oz, ix, iy, iz, l.b.minx, l.b.miny, l.b.minz, l.b.maxx, l.b.maxy, l.b.maxz, en, ex);
    const clEx = cl >= 0 ? slabExit : 0;
    const cr = slabEnter(ox, oy, oz, ix, iy, iz, r.b.minx, r.b.miny, r.b.minz, r.b.maxx, r.b.maxy, r.b.maxz, en, ex);
    const crEx = cr >= 0 ? slabExit : 0;
    const nearIsLeft = cl >= 0 && (cr < 0 || cl <= cr);
    const near = nearIsLeft ? l : r;
    const far = nearIsLeft ? r : l;
    const cn = nearIsLeft ? cl : cr;
    const cf = nearIsLeft ? cr : cl;
    const cnEx = nearIsLeft ? clEx : crEx;
    const cfEx = nearIsLeft ? crEx : clEx;
    if (cn >= 0)
      walkRayFirst(near, ox, oy, oz, ix, iy, iz, cn, cnEx, best);
    if (cf >= 0 && cf < best.t)
      walkRayFirst(far, ox, oy, oz, ix, iy, iz, cf, cfEx, best);
  }
  const index = {
    kind: "bvh",
    count,
    get live() {
      return rowOf.size;
    },
    stats: { get nodes() {
      return nodes;
    }, get leaves() {
      return leaves;
    }, get depth() {
      return depth2;
    }, get lane() {
      return moved.size;
    }, items: count },
    get planeTests() {
      return planeTests;
    },
    queryFrustum(planes) {
      out.length = 0;
      planeTests = 0;
      if (root !== null)
        walkFrustum(root, planes, 63);
      scanOverflowFrustum(planes);
      scanLaneFrustum(planes);
      return Uint32Array.from(out);
    },
    queryBox(min, max) {
      out.length = 0;
      if (root !== null)
        walkBox(root, min, max);
      const g = rows.geo;
      const ids = rows.ids;
      for (const row of overflow) {
        const id = ids[row];
        if (removed.has(id) || moved.has(id))
          continue;
        const o = row * 6;
        if (g[o] + g[o + 3] > min[0] && g[o] - g[o + 3] < max[0] && g[o + 1] + g[o + 4] > min[1] && g[o + 1] - g[o + 4] < max[1] && g[o + 2] + g[o + 5] > min[2] && g[o + 2] - g[o + 5] < max[2]) {
          out.push(id);
        }
      }
      for (const row of moved.values()) {
        const id = rows.ids[row];
        const o = row * 6;
        if (g[o] + g[o + 3] > min[0] && g[o] - g[o + 3] < max[0] && g[o + 1] + g[o + 4] > min[1] && g[o + 1] - g[o + 4] < max[1] && g[o + 2] + g[o + 5] > min[2] && g[o + 2] - g[o + 5] < max[2]) {
          out.push(id);
        }
      }
      return Uint32Array.from(out);
    },
    querySphere(cx, cy, cz, radius) {
      out.length = 0;
      if (root !== null)
        walkSphere(root, cx, cy, cz, radius);
      const g = rows.geo;
      const ids = rows.ids;
      for (const row of overflow) {
        const id = ids[row];
        if (removed.has(id) || moved.has(id))
          continue;
        const o = row * 6;
        const dx = Math.max(g[o] - g[o + 3] - cx, 0, cx - (g[o] + g[o + 3]));
        const dy = Math.max(g[o + 1] - g[o + 4] - cy, 0, cy - (g[o + 1] + g[o + 4]));
        const dz = Math.max(g[o + 2] - g[o + 5] - cz, 0, cz - (g[o + 2] + g[o + 5]));
        if (dx * dx + dy * dy + dz * dz <= radius * radius)
          out.push(id);
      }
      for (const row of moved.values()) {
        const id = rows.ids[row];
        const o = row * 6;
        const dx = Math.max(g[o] - g[o + 3] - cx, 0, cx - (g[o] + g[o + 3]));
        const dy = Math.max(g[o + 1] - g[o + 4] - cy, 0, cy - (g[o + 1] + g[o + 4]));
        const dz = Math.max(g[o + 2] - g[o + 5] - cz, 0, cz - (g[o + 2] + g[o + 5]));
        if (dx * dx + dy * dy + dz * dz <= radius * radius)
          out.push(id);
      }
      return Uint32Array.from(out);
    },
    queryPoint(x, y, z) {
      out.length = 0;
      if (root !== null)
        walkPoint(root, x, y, z);
      const g = rows.geo;
      const ids = rows.ids;
      for (const row of overflow) {
        const id = ids[row];
        if (removed.has(id) || moved.has(id))
          continue;
        const o = row * 6;
        if (Math.abs(x - g[o]) <= g[o + 3] && Math.abs(y - g[o + 1]) <= g[o + 4] && Math.abs(z - g[o + 2]) <= g[o + 5]) {
          out.push(id);
        }
      }
      for (const row of moved.values()) {
        const id = rows.ids[row];
        const o = row * 6;
        if (Math.abs(x - g[o]) <= g[o + 3] && Math.abs(y - g[o + 1]) <= g[o + 4] && Math.abs(z - g[o + 2]) <= g[o + 5]) {
          out.push(id);
        }
      }
      return Uint32Array.from(out);
    },
    queryRay(ox, oy, oz, dx, dy, dz) {
      out.length = 0;
      hits.length = 0;
      const ix = dx !== 0 ? 1 / dx : Infinity;
      const iy = dy !== 0 ? 1 / dy : Infinity;
      const iz = dz !== 0 ? 1 / dz : Infinity;
      if (root !== null)
        walkRay(root, ox, oy, oz, ix, iy, iz, 0, Infinity);
      const g = rows.geo;
      const ids = rows.ids;
      for (const row of overflow) {
        const id = ids[row];
        if (removed.has(id) || moved.has(id))
          continue;
        const o = row * 6;
        const hit = slabEnter(ox, oy, oz, ix, iy, iz, g[o] - g[o + 3], g[o + 1] - g[o + 4], g[o + 2] - g[o + 5], g[o] + g[o + 3], g[o + 1] + g[o + 4], g[o + 2] + g[o + 5], 0, Infinity);
        if (hit >= 0)
          hits.push({ id, t: hit });
      }
      for (const row of moved.values()) {
        const id = rows.ids[row];
        const o = row * 6;
        const hit = slabEnter(ox, oy, oz, ix, iy, iz, g[o] - g[o + 3], g[o + 1] - g[o + 4], g[o + 2] - g[o + 5], g[o] + g[o + 3], g[o + 1] + g[o + 4], g[o + 2] + g[o + 5], 0, Infinity);
        if (hit >= 0)
          hits.push({ id, t: hit });
      }
      hits.sort((a, b) => a.t - b.t);
      return hits.slice();
    },
    raycast(ox, oy, oz, dx, dy, dz) {
      const ix = dx !== 0 ? 1 / dx : Infinity;
      const iy = dy !== 0 ? 1 / dy : Infinity;
      const iz = dz !== 0 ? 1 / dz : Infinity;
      const best = { t: Infinity, id: -1 };
      if (root !== null)
        walkRayFirst(root, ox, oy, oz, ix, iy, iz, 0, Infinity, best);
      const g = rows.geo;
      const ids = rows.ids;
      for (const row of overflow) {
        const id = ids[row];
        if (removed.has(id) || moved.has(id))
          continue;
        const o = row * 6;
        const hit = slabEnter(ox, oy, oz, ix, iy, iz, g[o] - g[o + 3], g[o + 1] - g[o + 4], g[o + 2] - g[o + 5], g[o] + g[o + 3], g[o + 1] + g[o + 4], g[o + 2] + g[o + 5], 0, best.t);
        if (hit >= 0 && hit < best.t) {
          best.t = hit;
          best.id = id;
        }
      }
      for (const row of moved.values()) {
        const id = rows.ids[row];
        const o = row * 6;
        const hit = slabEnter(ox, oy, oz, ix, iy, iz, g[o] - g[o + 3], g[o + 1] - g[o + 4], g[o + 2] - g[o + 5], g[o] + g[o + 3], g[o + 1] + g[o + 4], g[o + 2] + g[o + 5], 0, best.t);
        if (hit >= 0 && hit < best.t) {
          best.t = hit;
          best.id = id;
        }
      }
      return best.id >= 0 ? { id: best.id, t: best.t } : null;
    },
    insert(box) {
      this.insertBox(box.id, box.cx, box.cy, box.cz, box.hx, box.hy, box.hz);
    },
    insertBox(id, cx, cy, cz, hx, hy, hz) {
      assertKitId(id);
      let row = rowOf.get(id);
      if (row === undefined)
        row = allocRow(rows, id);
      const known = removed.delete(id) || rowOf.has(id);
      const o = row * 6;
      rows.geo[o] = cx;
      rows.geo[o + 1] = cy;
      rows.geo[o + 2] = cz;
      rows.geo[o + 3] = hx;
      rows.geo[o + 4] = hy;
      rows.geo[o + 5] = hz;
      rowOf.set(id, row);
      if (known) {
        moved.set(id, row);
        return;
      }
      overflow.push(row);
    },
    remove(id) {
      removed.add(id);
      rowOf.delete(id);
      moved.delete(id);
    },
    update(box) {
      this.updateBox(box.id, box.cx, box.cy, box.cz, box.hx, box.hy, box.hz);
    },
    updateBox(id, cx, cy, cz, hx, hy, hz) {
      const row = rowOf.get(id);
      if (row !== undefined) {
        const o = row * 6;
        rows.geo[o] = cx;
        rows.geo[o + 1] = cy;
        rows.geo[o + 2] = cz;
        rows.geo[o + 3] = hx;
        rows.geo[o + 4] = hy;
        rows.geo[o + 5] = hz;
        moved.set(id, row);
        return;
      }
      this.insertBox(id, cx, cy, cz, hx, hy, hz);
    },
    rebuild
  };
  function scanLaneFrustum(planes) {
    const g = rows.geo;
    for (const row of moved.values()) {
      const id = rows.ids[row];
      const o = row * 6;
      if (!aabbOutsideFrustum(planes, g[o], g[o + 1], g[o + 2], g[o + 3], g[o + 4], g[o + 5]))
        out.push(id);
    }
  }
  function scanOverflowFrustum(planes) {
    const g = rows.geo;
    const ids = rows.ids;
    for (const row of overflow) {
      const id = ids[row];
      if (removed.has(id) || moved.has(id))
        continue;
      const o = row * 6;
      if (!aabbOutsideFrustum(planes, g[o], g[o + 1], g[o + 2], g[o + 3], g[o + 4], g[o + 5]))
        out.push(id);
    }
  }
  return index;
}
var slabExit = 0, FRUSTUM_PRUNED = -1;
var init_spatial = () => {};

// packages/core/src/store.ts
function nowMs() {
  if (typeof performance !== "undefined" && typeof performance.now === "function")
    return performance.now();
  return Date.now();
}
function ladderMs(make, grow) {
  for (let w = 0;w < 2; w++) {
    make();
    let bytes = 4096;
    for (let s = 0;s < 10; s++) {
      bytes *= 2;
      grow(bytes);
    }
  }
  const t0 = nowMs();
  let runs = 0;
  for (;; ) {
    make();
    let bytes = 4096;
    for (let s = 0;s < 10; s++) {
      bytes *= 2;
      grow(bytes);
    }
    runs++;
    if (nowMs() - t0 >= 1.5 || runs >= 500)
      break;
  }
  return (nowMs() - t0) / Math.max(1, runs);
}
function growableSab() {
  try {
    const probe = new SharedArrayBuffer(16, { maxByteLength: 64 });
    probe.grow(32);
    return probe.byteLength === 32;
  } catch {
    return false;
  }
}
function detectAutoPolicy(shared) {
  if (shared)
    return growableSab() ? "rab" : "none";
  if (typeof ArrayBuffer.prototype.resize !== "function")
    return "copy";
  if (autoPolicy !== null)
    return autoPolicy;
  let rab = null;
  const rabMs = ladderMs(() => {
    rab = new ArrayBuffer(4096, { maxByteLength: 1 << 26 });
  }, (bytes) => {
    rab.resize(bytes);
  });
  let view = null;
  const copyMs = ladderMs(() => {
    view = new Uint8Array(new ArrayBuffer(4096));
  }, (bytes) => {
    const next = new Uint8Array(new ArrayBuffer(bytes));
    next.set(view);
    view = next;
  });
  autoPolicy = rabMs * 1.5 <= copyMs ? "rab" : "copy";
  return autoPolicy;
}
function rabMaxBytes(bytes) {
  return Math.min(1 << 30, Math.max(1 << 26, bytes * 16));
}
function makeView(buffer, kind, byteOffset, length) {
  if (kind === "f32")
    return new Float32Array(buffer, byteOffset, length);
  if (kind === "i32")
    return new Int32Array(buffer, byteOffset, length);
  return new Uint32Array(buffer, byteOffset, length);
}
function strideOf(columns) {
  let s = 0;
  for (const c of columns)
    s += c.width;
  return s;
}
function rebuildViews(st) {
  st.views = new Map;
  st.offsets = new Map;
  let byte = 0;
  for (const c of st.columns) {
    st.offsets.set(c.name, byte);
    st.views.set(c.name, makeView(st.buffer, c.kind, byte, c.width * st.capacity));
    byte += c.width * st.capacity * KIND_BYTES;
  }
  st.epoch++;
}
function tryGrowInPlace(st, targetBytes) {
  if (st.shared) {
    const sab = st.buffer;
    if (targetBytes > (sab.growable ? sab.maxByteLength : sab.byteLength))
      return false;
    sab.grow(targetBytes);
    return true;
  }
  const ab = st.buffer;
  if (!ab.resizable || targetBytes > ab.maxByteLength)
    return false;
  ab.resize(targetBytes);
  return true;
}
function reallocate(st, nextCapacity, maxBytes) {
  const bytes = strideOf(st.columns) * nextCapacity * KIND_BYTES;
  const next = st.shared ? maxBytes !== null ? new SharedArrayBuffer(bytes, { maxByteLength: maxBytes }) : new SharedArrayBuffer(bytes) : maxBytes !== null ? new ArrayBuffer(bytes, { maxByteLength: maxBytes }) : new ArrayBuffer(bytes);
  let byte = 0;
  for (const c of st.columns) {
    const src = st.views.get(c.name);
    const len = c.width * st.capacity;
    const dst = makeView(next, c.kind, byte, c.width * nextCapacity);
    dst.set(src.subarray(0, len), 0);
    byte += c.width * nextCapacity * KIND_BYTES;
  }
  st.buffer = next;
  st.capacity = nextCapacity;
  rebuildViews(st);
}
function reserveImpl(st, n) {
  const next = Math.max(n, st.capacity * 2, 16);
  const targetBytes = strideOf(st.columns) * next * KIND_BYTES;
  if (st.growth === "none") {
    throw new Error(`store: the fixed-capacity contract (${st.capacity} records) refuses ${n} — adopt a bigger buffer or declare a growth policy`);
  }
  if (st.growth === "rab" && tryGrowInPlace(st, targetBytes)) {
    st.capacity = next;
    st.dirty = createMarkSetFrom(st.dirty.words(), next);
    rebuildViews(st);
    return;
  }
  const curBytes = strideOf(st.columns) * st.capacity * KIND_BYTES;
  reallocate(st, next, st.growth === "rab" ? Math.max(rabMaxBytes(curBytes), targetBytes) : null);
  st.dirty = createMarkSetFrom(st.dirty.words(), next);
}
function makeStore(st) {
  return {
    get buffer() {
      return st.buffer;
    },
    get capacity() {
      return st.capacity;
    },
    get count() {
      return st.count;
    },
    get growth() {
      return st.growth;
    },
    get epoch() {
      return st.epoch;
    },
    get clock() {
      return st.clock;
    },
    get stride() {
      return strideOf(st.columns);
    },
    get dirtyBytes() {
      return st.dirtyBytes;
    },
    get dirtyCount() {
      return st.dirty.count();
    },
    column(name) {
      const v = st.views.get(name);
      if (v === undefined) {
        throw new Error(`store: no column '${name}' (declared: ${st.columns.map((c) => c.name).join(", ")})`);
      }
      return v;
    },
    columnBytes(name) {
      const off = st.offsets.get(name);
      if (off === undefined)
        throw new Error(`store: no column '${name}'`);
      const c = st.columns.find((x) => x.name === name);
      return { start: off, end: off + c.width * st.capacity * KIND_BYTES };
    },
    recordBytes(name, i0, i1) {
      const off = st.offsets.get(name);
      if (off === undefined)
        throw new Error(`store: no column '${name}'`);
      const c = st.columns.find((x) => x.name === name);
      const hi = Math.max(i0, i1);
      return { start: off + i0 * c.width * KIND_BYTES, end: off + hi * c.width * KIND_BYTES };
    },
    reserve(n) {
      if (n > st.capacity) {
        reserveImpl(st, n);
        st.clock++;
      }
    },
    resize(n) {
      if (n > st.capacity)
        reserveImpl(st, n);
      if (n !== st.count)
        st.clock++;
      st.count = n;
    },
    append() {
      if (st.count >= st.capacity)
        reserveImpl(st, st.count + 1);
      const i = st.count;
      st.count = i + 1;
      st.clock++;
      return i;
    },
    copyRecords(dst, src, n) {
      if (n <= 0 || dst === src)
        return;
      if (dst < 0 || src < 0 || Math.max(dst, src) + n > st.count) {
        throw new Error(`store: copyRecords(dst=${dst}, src=${src}, n=${n}) outruns the live count ${st.count}`);
      }
      for (const c of st.columns) {
        const v = st.views.get(c.name);
        const w = c.width;
        v.set(v.subarray(src * w, (src + n) * w), dst * w);
      }
      st.clock++;
    },
    swapRemove(i) {
      if (i < 0 || i >= st.count)
        throw new Error(`store: swapRemove(${i}) — not a live record (${st.count} live)`);
      const last = st.count - 1;
      if (i !== last) {
        for (const c of st.columns) {
          const v = st.views.get(c.name);
          const w = c.width;
          v.set(v.subarray(last * w, (last + 1) * w), i * w);
        }
      }
      st.count = last;
      st.clock++;
    },
    markRecordDirty(i) {
      if (i < 0 || i >= st.count)
        return;
      if (st.dirty.add(i))
        st.dirtyBytes += strideOf(st.columns) * KIND_BYTES;
    },
    markRecordsDirty(i0, i1) {
      const lo = Math.max(0, i0);
      const hi = Math.min(st.count, i1);
      const per = strideOf(st.columns) * KIND_BYTES;
      for (let i = lo;i < hi; i++) {
        if (st.dirty.add(i))
          st.dirtyBytes += per;
      }
    },
    touchAll() {
      st.dirtyBytes = 0;
      st.dirty.clearAll();
      const per = strideOf(st.columns) * KIND_BYTES;
      for (let i = 0;i < st.count; i++) {
        if (st.dirty.add(i))
          st.dirtyBytes += per;
      }
    },
    takeUploadRanges() {
      return takeRangesImpl(st);
    },
    clearDirty() {
      st.dirty.clearAll();
      st.dirtyBytes = 0;
    },
    bump() {
      st.clock++;
    }
  };
}
function takeRangesImpl(st) {
  const out = [];
  if (strideOf(st.columns) === 0 || st.dirty.count() === 0)
    return out;
  const emit = (i0, i1) => {
    for (const c of st.columns) {
      const off = st.offsets.get(c.name);
      out.push({ start: off + i0 * c.width * KIND_BYTES, end: off + i1 * c.width * KIND_BYTES });
    }
  };
  let runStart = -1;
  let runEnd = -1;
  st.dirty.forEachSparse((i) => {
    if (runStart < 0) {
      runStart = i;
      runEnd = i + 1;
      return;
    }
    if (i - runEnd <= MERGE_GAP) {
      runEnd = i + 1;
      return;
    }
    emit(runStart, runEnd);
    runStart = i;
    runEnd = i + 1;
  });
  if (runStart >= 0)
    emit(runStart, runEnd);
  return out;
}
function validateColumns(columns) {
  if (columns.length === 0)
    throw new Error("store: no columns declared");
  const seen = new Set;
  for (const c of columns) {
    if (c.width < 1)
      throw new Error(`store: column '${c.name}' — width must be ≥ 1`);
    if (seen.has(c.name))
      throw new Error(`store: duplicate column '${c.name}'`);
    seen.add(c.name);
  }
}
function createStore(columns, options = {}) {
  validateColumns(columns);
  const shared = options.shared === true;
  let growth;
  if (options.growth === undefined || options.growth === "auto") {
    growth = detectAutoPolicy(shared);
  } else {
    growth = options.growth;
  }
  if (shared && growth === "copy") {
    throw new Error("store: a shared store refuses the copy lane — a reallocated SAB strands every other thread's views (grow in place or stay fixed)");
  }
  if (shared && growth === "rab" && !growableSab()) {
    growth = "none";
  }
  const capacity = Math.max(1, options.capacity ?? 1024);
  const bytes = strideOf(columns) * capacity * KIND_BYTES;
  const st = {
    columns,
    capacity,
    count: 0,
    growth,
    epoch: 0,
    clock: 0,
    buffer: shared ? new SharedArrayBuffer(bytes) : new ArrayBuffer(bytes),
    views: new Map,
    offsets: new Map,
    dirty: createMarkSet(capacity),
    dirtyBytes: 0,
    shared
  };
  if (growth === "rab") {
    const max = rabMaxBytes(bytes);
    try {
      st.buffer = shared ? new SharedArrayBuffer(bytes, { maxByteLength: max }) : new ArrayBuffer(bytes, { maxByteLength: max });
    } catch {
      st.growth = "copy";
      st.buffer = shared ? new SharedArrayBuffer(bytes) : new ArrayBuffer(bytes);
    }
  }
  rebuildViews(st);
  return makeStore(st);
}
function adoptStore(buffer, columns, count, byteOffset = 0, regionBytes) {
  validateColumns(columns);
  const stride = strideOf(columns);
  const available = regionBytes !== undefined ? Math.min(regionBytes, buffer.byteLength - byteOffset) : buffer.byteLength - byteOffset;
  const capacity = available / (stride * KIND_BYTES) | 0;
  if (capacity < 1 || byteOffset + capacity * stride * KIND_BYTES > buffer.byteLength) {
    throw new Error(`store: the buffer (${buffer.byteLength}B @${byteOffset}${regionBytes !== undefined ? `, region ${regionBytes}B` : ""}) cannot hold one ${stride}-element record`);
  }
  if (count < 0 || count > capacity) {
    throw new Error(`store: count ${count} outruns the adopted capacity ${capacity}`);
  }
  const st = {
    columns,
    capacity,
    count,
    growth: "none",
    epoch: 0,
    clock: 0,
    buffer,
    views: new Map,
    offsets: new Map,
    dirty: createMarkSet(capacity),
    dirtyBytes: 0,
    shared: typeof SharedArrayBuffer !== "undefined" && buffer instanceof SharedArrayBuffer
  };
  let byte = byteOffset;
  for (const c of columns) {
    st.offsets.set(c.name, byte);
    st.views.set(c.name, makeView(buffer, c.kind, byte, c.width * capacity));
    byte += c.width * capacity * KIND_BYTES;
  }
  st.epoch++;
  return makeStore(st);
}
function createMarkSet(capacity) {
  const cap = Math.max(1, capacity | 0);
  const bits = new Uint32Array(cap + 31 >> 5);
  return makeMarkSet(cap, bits);
}
function createMarkSetFrom(words, capacity) {
  const cap = Math.max(1, capacity | 0);
  const need = cap + 31 >> 5;
  const bits = new Uint32Array(need);
  bits.set(words.subarray(0, Math.min(need, words.length)));
  return makeMarkSet(cap, bits);
}
function makeMarkSet(cap, bits) {
  let live = 0;
  for (let w = 0;w < bits.length; w++) {
    let v = bits[w];
    if (v === 0)
      continue;
    v = v - (v >>> 1 & 1431655765);
    v = (v & 858993459) + (v >>> 2 & 858993459);
    v = v + (v >>> 4) & 252645135;
    live += v * 16843009 >>> 24;
  }
  return {
    get capacity() {
      return cap;
    },
    add(i) {
      if (i < 0 || i >= cap)
        return false;
      const w = i >>> 5;
      const m = 1 << (i & 31);
      if ((bits[w] & m) !== 0)
        return false;
      bits[w] |= m;
      live++;
      return true;
    },
    remove(i) {
      if (i < 0 || i >= cap)
        return false;
      const w = i >>> 5;
      const m = 1 << (i & 31);
      if ((bits[w] & m) === 0)
        return false;
      bits[w] &= ~m;
      live--;
      return true;
    },
    has(i) {
      if (i < 0 || i >= cap)
        return false;
      return (bits[i >>> 5] & 1 << (i & 31)) !== 0;
    },
    clearAll() {
      bits.fill(0);
      live = 0;
    },
    count() {
      return live;
    },
    density() {
      return live / cap;
    },
    forEachSparse(cb) {
      const words = bits.length;
      for (let w = 0;w < words; w++) {
        let word = bits[w];
        if (word === 0)
          continue;
        const base = w << 5;
        while (word !== 0) {
          const lb = word & -word;
          word ^= lb;
          const i = base + 31 - Math.clz32(lb);
          if (i < cap)
            cb(i);
        }
      }
    },
    forEachDense(cb) {
      for (let i = 0;i < cap; i++) {
        if ((bits[i >>> 5] & 1 << (i & 31)) !== 0)
          cb(i);
      }
    },
    forEach(cb) {
      if (live * 8 < cap)
        this.forEachSparse(cb);
      else
        this.forEachDense(cb);
    },
    words() {
      return bits;
    }
  };
}
function packKey(hi, lo, loBits) {
  if (!Number.isInteger(loBits) || loBits < 0 || loBits > 32) {
    throw new Error(`store: packKey — loBits must be an integer 0..32, got ${loBits}`);
  }
  if (!Number.isInteger(lo) || !Number.isInteger(hi)) {
    throw new Error(`store: packKey — hi and lo must be integers (${hi}, ${lo})`);
  }
  if (loBits === 0)
    return hi >>> 0;
  const loMask = loBits === 32 ? -1 : (1 << loBits) - 1;
  if ((lo & ~loMask) !== 0)
    throw new Error(`store: packKey — lo ${lo} does not fit ${loBits} bits`);
  if (loBits < 32 && (hi < 0 || hi > -1 >>> loBits)) {
    throw new Error(`store: packKey — hi ${hi} does not fit ${32 - loBits} bits`);
  }
  return (hi << loBits | lo & loMask) >>> 0;
}
function unpackKeyHi(key, loBits) {
  return loBits === 0 ? key >>> 0 : key >>> loBits;
}
function unpackKeyLo(key, loBits) {
  if (loBits === 0)
    return 0;
  return loBits === 32 ? key >>> 0 : key & (1 << loBits) - 1;
}
var autoPolicy = null, KIND_BYTES = 4, MERGE_GAP = 8;

// packages/core/src/culling.ts
function recordView(words, base, count, stride, fields) {
  const cOff = base + fields.center;
  const hOff = base + fields.half;
  return {
    count,
    stride,
    words,
    base,
    center: fields.center,
    half: fields.half,
    cx: (i) => words[cOff + i * stride],
    cy: (i) => words[cOff + i * stride + 1],
    cz: (i) => words[cOff + i * stride + 2],
    hx: (i) => words[hOff + i * stride],
    hy: (i) => words[hOff + i * stride + 1],
    hz: (i) => words[hOff + i * stride + 2]
  };
}
function projectBox(mvp, cx, cy, cz, hx, hy, hz, out, tileW, tileH, zMap = 0) {
  const m0 = mvp[0], m1 = mvp[1], m2 = mvp[2], m3 = mvp[3];
  const m4 = mvp[4], m5 = mvp[5], m6 = mvp[6], m7 = mvp[7];
  const m8 = mvp[8], m9 = mvp[9], m10 = mvp[10], m11 = mvp[11];
  const m12 = mvp[12], m13 = mvp[13], m14 = mvp[14], m15 = mvp[15];
  const nxC = m0 * cx + m4 * cy + m8 * cz + m12;
  const nyC = m1 * cx + m5 * cy + m9 * cz + m13;
  const nzC = m2 * cx + m6 * cy + m10 * cz + m14;
  const wC = m3 * cx + m7 * cy + m11 * cz + m15;
  const r0x = m0 * hx, r0y = m4 * hy, r0z = m8 * hz;
  const r1x = m1 * hx, r1y = m5 * hy, r1z = m9 * hz;
  const r2x = m2 * hx, r2y = m6 * hy, r2z = m10 * hz;
  const r3x = m3 * hx, r3y = m7 * hy, r3z = m11 * hz;
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  let minZ = Infinity, minW = Infinity, anyFinite = 0;
  const zm = zMap === 1;
  {
    const w = wC - r3x - r3y - r3z;
    if (w < minW)
      minW = w;
    if (w > 0.0001) {
      anyFinite = 1;
      const px = ((nxC - r0x - r0y - r0z) / w * 0.5 + 0.5) * tileW;
      const py = ((nyC - r1x - r1y - r1z) / w * 0.5 + 0.5) * tileH;
      let d = (nzC - r2x - r2y - r2z) / w;
      if (zm)
        d = (d + 1) * 0.5;
      if (px < x0)
        x0 = px;
      if (px > x1)
        x1 = px;
      if (py < y0)
        y0 = py;
      if (py > y1)
        y1 = py;
      if (d < minZ)
        minZ = d;
    }
  }
  {
    const w = wC + r3x - r3y - r3z;
    if (w < minW)
      minW = w;
    if (w > 0.0001) {
      anyFinite = 1;
      const px = ((nxC + r0x - r0y - r0z) / w * 0.5 + 0.5) * tileW;
      const py = ((nyC + r1x - r1y - r1z) / w * 0.5 + 0.5) * tileH;
      let d = (nzC + r2x - r2y - r2z) / w;
      if (zm)
        d = (d + 1) * 0.5;
      if (px < x0)
        x0 = px;
      if (px > x1)
        x1 = px;
      if (py < y0)
        y0 = py;
      if (py > y1)
        y1 = py;
      if (d < minZ)
        minZ = d;
    }
  }
  {
    const w = wC - r3x + r3y - r3z;
    if (w < minW)
      minW = w;
    if (w > 0.0001) {
      anyFinite = 1;
      const px = ((nxC - r0x + r0y - r0z) / w * 0.5 + 0.5) * tileW;
      const py = ((nyC - r1x + r1y - r1z) / w * 0.5 + 0.5) * tileH;
      let d = (nzC - r2x + r2y - r2z) / w;
      if (zm)
        d = (d + 1) * 0.5;
      if (px < x0)
        x0 = px;
      if (px > x1)
        x1 = px;
      if (py < y0)
        y0 = py;
      if (py > y1)
        y1 = py;
      if (d < minZ)
        minZ = d;
    }
  }
  {
    const w = wC + r3x + r3y - r3z;
    if (w < minW)
      minW = w;
    if (w > 0.0001) {
      anyFinite = 1;
      const px = ((nxC + r0x + r0y - r0z) / w * 0.5 + 0.5) * tileW;
      const py = ((nyC + r1x + r1y - r1z) / w * 0.5 + 0.5) * tileH;
      let d = (nzC + r2x + r2y - r2z) / w;
      if (zm)
        d = (d + 1) * 0.5;
      if (px < x0)
        x0 = px;
      if (px > x1)
        x1 = px;
      if (py < y0)
        y0 = py;
      if (py > y1)
        y1 = py;
      if (d < minZ)
        minZ = d;
    }
  }
  {
    const w = wC - r3x - r3y + r3z;
    if (w < minW)
      minW = w;
    if (w > 0.0001) {
      anyFinite = 1;
      const px = ((nxC - r0x - r0y + r0z) / w * 0.5 + 0.5) * tileW;
      const py = ((nyC - r1x - r1y + r1z) / w * 0.5 + 0.5) * tileH;
      let d = (nzC - r2x - r2y + r2z) / w;
      if (zm)
        d = (d + 1) * 0.5;
      if (px < x0)
        x0 = px;
      if (px > x1)
        x1 = px;
      if (py < y0)
        y0 = py;
      if (py > y1)
        y1 = py;
      if (d < minZ)
        minZ = d;
    }
  }
  {
    const w = wC + r3x - r3y + r3z;
    if (w < minW)
      minW = w;
    if (w > 0.0001) {
      anyFinite = 1;
      const px = ((nxC + r0x - r0y + r0z) / w * 0.5 + 0.5) * tileW;
      const py = ((nyC + r1x - r1y + r1z) / w * 0.5 + 0.5) * tileH;
      let d = (nzC + r2x - r2y + r2z) / w;
      if (zm)
        d = (d + 1) * 0.5;
      if (px < x0)
        x0 = px;
      if (px > x1)
        x1 = px;
      if (py < y0)
        y0 = py;
      if (py > y1)
        y1 = py;
      if (d < minZ)
        minZ = d;
    }
  }
  {
    const w = wC - r3x + r3y + r3z;
    if (w < minW)
      minW = w;
    if (w > 0.0001) {
      anyFinite = 1;
      const px = ((nxC - r0x + r0y + r0z) / w * 0.5 + 0.5) * tileW;
      const py = ((nyC - r1x + r1y + r1z) / w * 0.5 + 0.5) * tileH;
      let d = (nzC - r2x + r2y + r2z) / w;
      if (zm)
        d = (d + 1) * 0.5;
      if (px < x0)
        x0 = px;
      if (px > x1)
        x1 = px;
      if (py < y0)
        y0 = py;
      if (py > y1)
        y1 = py;
      if (d < minZ)
        minZ = d;
    }
  }
  {
    const w = wC + r3x + r3y + r3z;
    if (w < minW)
      minW = w;
    if (w > 0.0001) {
      anyFinite = 1;
      const px = ((nxC + r0x + r0y + r0z) / w * 0.5 + 0.5) * tileW;
      const py = ((nyC + r1x + r1y + r1z) / w * 0.5 + 0.5) * tileH;
      let d = (nzC + r2x + r2y + r2z) / w;
      if (zm)
        d = (d + 1) * 0.5;
      if (px < x0)
        x0 = px;
      if (px > x1)
        x1 = px;
      if (py < y0)
        y0 = py;
      if (py > y1)
        y1 = py;
      if (d < minZ)
        minZ = d;
    }
  }
  out[0] = x0;
  out[1] = x1;
  out[2] = y0;
  out[3] = y1;
  out[4] = minZ;
  out[5] = minW;
  out[6] = anyFinite;
  return out;
}
function projectBoxLegacy(mvp, cx, cy, cz, hx, hy, hz, out, tileW, tileH, zMap = 0) {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  let minZ = Infinity, minW = Infinity, anyFinite = 0;
  for (let k = 0;k < 8; k++) {
    const sx = (k & 1) * 2 - 1;
    const sy = (k >> 1 & 1) * 2 - 1;
    const sz = (k >> 2 & 1) * 2 - 1;
    const x = cx + sx * hx, y = cy + sy * hy, z = cz + sz * hz;
    const w = mvp[3] * x + mvp[7] * y + mvp[11] * z + mvp[15];
    if (w < minW)
      minW = w;
    if (w > 0.0001) {
      anyFinite = 1;
      const nx = (mvp[0] * x + mvp[4] * y + mvp[8] * z + mvp[12]) / w;
      const ny = (mvp[1] * x + mvp[5] * y + mvp[9] * z + mvp[13]) / w;
      const nz = (mvp[2] * x + mvp[6] * y + mvp[10] * z + mvp[14]) / w;
      const px = (nx * 0.5 + 0.5) * tileW;
      const py = (ny * 0.5 + 0.5) * tileH;
      const d = zMap === 1 ? (nz + 1) * 0.5 : nz;
      if (px < x0)
        x0 = px;
      if (px > x1)
        x1 = px;
      if (py < y0)
        y0 = py;
      if (py > y1)
        y1 = py;
      if (d < minZ)
        minZ = d;
    }
  }
  out[0] = x0;
  out[1] = x1;
  out[2] = y0;
  out[3] = y1;
  out[4] = minZ;
  out[5] = minW;
  out[6] = anyFinite;
  return out;
}
function frustumVerdicts(view, planes, out) {
  const v = out ?? new Uint8Array(view.count);
  for (let i = 0;i < view.count; i++) {
    let outside = false;
    for (let p = 0;p < 6 && !outside; p++) {
      const o = p * 4;
      const reach = Math.abs(planes[o]) * view.hx(i) + Math.abs(planes[o + 1]) * view.hy(i) + Math.abs(planes[o + 2]) * view.hz(i);
      if (planes[o] * view.cx(i) + planes[o + 1] * view.cy(i) + planes[o + 2] * view.cz(i) + planes[o + 3] < -reach)
        outside = true;
    }
    v[i] = outside ? 2 : 1;
  }
  return v;
}
function decodeVerdict(word) {
  return Math.floor(word);
}
function decodeStreak(word) {
  return (word - Math.floor(word)) * HYST_STREAK_SCALE;
}
function hysteresisPolicy(options) {
  const frames = Math.max(1, Math.min(15, options?.frames ?? 3));
  return {
    frames,
    apply(raw, state) {
      for (let i = 0;i < state.length; i++) {
        const r = Math.floor(raw[i]);
        const prev = state[i];
        const streak = (prev - Math.floor(prev)) * HYST_STREAK_SCALE;
        if (r === 3) {
          const s = Math.min(streak + 1, 15);
          state[i] = (s >= frames ? 3 : 1) + s / HYST_STREAK_SCALE;
        } else {
          state[i] = r;
        }
      }
      return state;
    },
    verdict(state, i) {
      return Math.floor(state[i]);
    }
  };
}
function flatCull(options) {
  const minTexels = Math.max(1, options.minTexels ?? 2);
  const tileW = options.tileW;
  const tileH = options.tileH;
  const scratch = new Float64Array(7);
  return {
    minTexels,
    test(view, mvp, out) {
      const v = out ?? new Uint8Array(view.count);
      for (let i = 0;i < view.count; i++) {
        const p = projectBox(mvp, view.cx(i), view.cy(i), view.cz(i), view.hx(i), view.hy(i), view.hz(i), scratch, tileW, tileH, 0);
        if (p[6] < 1 || p[5] <= 0.0001) {
          v[i] = 1;
          continue;
        }
        const w = p[1] - p[0];
        const h = p[3] - p[2];
        v[i] = w < minTexels || h < minTexels ? 5 : 1;
      }
      return v;
    }
  };
}
function layerPolicy(spec) {
  const table = new Map;
  for (const [name, v] of Object.entries(spec)) {
    table.set(name, { occluder: v.occluder ?? true, occludee: v.occludee ?? true });
  }
  const fallback = { occluder: true, occludee: true };
  return {
    of(name) {
      return table.get(name) ?? fallback;
    },
    masks(count, assign) {
      const occluder = new Uint8Array(count);
      const occludee = new Uint8Array(count);
      for (let i = 0;i < count; i++) {
        const v = table.get(assign(i)) ?? fallback;
        occluder[i] = v.occluder ? 1 : 0;
        occludee[i] = v.occludee ? 1 : 0;
      }
      return { occluder, occludee };
    }
  };
}
function clusterize(view, options) {
  const cell = Math.max(0.001, options?.cell ?? 8);
  const buckets = new Map;
  for (let i = 0;i < view.count; i++) {
    const gx = Math.floor(view.cx(i) / cell);
    const gz = Math.floor(view.cz(i) / cell);
    const key = (gx + 4096) * 8192 + (gz + 4096);
    let list = buckets.get(key);
    if (list === undefined) {
      list = [];
      buckets.set(key, list);
    }
    list.push(i);
  }
  const clusters = [];
  let maxSize = 0;
  for (const ids of buckets.values()) {
    let minx = Infinity, miny = Infinity, minz = Infinity;
    let maxx = -Infinity, maxy = -Infinity, maxz = -Infinity;
    for (const i of ids) {
      if (view.cx(i) - view.hx(i) < minx)
        minx = view.cx(i) - view.hx(i);
      if (view.cy(i) - view.hy(i) < miny)
        miny = view.cy(i) - view.hy(i);
      if (view.cz(i) - view.hz(i) < minz)
        minz = view.cz(i) - view.hz(i);
      if (view.cx(i) + view.hx(i) > maxx)
        maxx = view.cx(i) + view.hx(i);
      if (view.cy(i) + view.hy(i) > maxy)
        maxy = view.cy(i) + view.hy(i);
      if (view.cz(i) + view.hz(i) > maxz)
        maxz = view.cz(i) + view.hz(i);
    }
    if (ids.length > maxSize)
      maxSize = ids.length;
    clusters.push({ minx, miny, minz, maxx, maxy, maxz, ids: Uint32Array.from(ids) });
  }
  return {
    clusters,
    cell,
    stats: {
      clusters: clusters.length,
      avg: clusters.length === 0 ? 0 : view.count / clusters.length,
      max: maxSize
    }
  };
}
function softwareOccluder(options) {
  const width = Math.max(2, options?.width ?? 256);
  const height = Math.max(2, options?.height ?? 144);
  const zMap = options?.zMap ?? 0;
  const tiled = (options?.raster ?? "tiled") !== "legacy";
  const earlyOut = options?.earlyOut ?? true;
  const projectFn = (options?.project ?? "cse") === "legacy" ? projectBoxLegacy : projectBox;
  const dims = [{ w: width, h: height }];
  for (;; ) {
    const prev = dims[dims.length - 1];
    const w = Math.max(1, Math.ceil(prev.w / 2));
    const h = Math.max(1, Math.ceil(prev.h / 2));
    dims.push({ w, h });
    if (w === 1 && h === 1)
      break;
  }
  const levels = dims.length;
  const zbuf = new Float64Array(width * height);
  const mips = [zbuf];
  for (let L = 1;L < levels; L++) {
    mips.push(new Float64Array(dims[L].w * dims[L].h));
  }
  const proj = new Float64Array(7);
  let mvp = null;
  let reduced = false;
  const cornerPx = new Float64Array(8);
  const cornerPy = new Float64Array(8);
  const cornerZ = new Float64Array(8);
  function rasterTri(i0, i1, i2) {
    const x0 = cornerPx[i0], y0 = cornerPy[i0], z0 = cornerZ[i0];
    const x1 = cornerPx[i1], y1 = cornerPy[i1], z1 = cornerZ[i1];
    const x2 = cornerPx[i2], y2 = cornerPy[i2], z2 = cornerZ[i2];
    const area = (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0);
    if (Math.abs(area) < 0.000000000001)
      return;
    const sign = area > 0 ? 1 : -1;
    let minx = Math.floor(Math.min(x0, x1, x2)) - 1;
    let maxx = Math.ceil(Math.max(x0, x1, x2)) + 1;
    let miny = Math.floor(Math.min(y0, y1, y2)) - 1;
    let maxy = Math.ceil(Math.max(y0, y1, y2)) + 1;
    minx = Math.max(0, minx);
    miny = Math.max(0, miny);
    maxx = Math.min(width, maxx);
    maxy = Math.min(height, maxy);
    const inv = 1 / area;
    for (let py = miny;py < maxy; py++) {
      const row = py * width;
      for (let px = minx;px < maxx; px++) {
        const e0 = ((x2 - x1) * (py + 0.5 - y1) - (y2 - y1) * (px + 0.5 - x1)) * sign;
        const e1 = ((x0 - x2) * (py + 0.5 - y2) - (y0 - y2) * (px + 0.5 - x2)) * sign;
        const e2 = ((x1 - x0) * (py + 0.5 - y0) - (y1 - y0) * (px + 0.5 - x0)) * sign;
        if (e0 < 0 || e1 < 0 || e2 < 0)
          continue;
        const b0 = e0 * inv * sign;
        const b1 = e1 * inv * sign;
        const b2 = e2 * inv * sign;
        const z = b0 * z0 + b1 * z1 + b2 * z2;
        const idx = row + px;
        if (z < zbuf[idx])
          zbuf[idx] = z;
      }
    }
  }
  const TILE = 8;
  function rasterTriTiled(i0, i1, i2) {
    const x0 = cornerPx[i0], y0 = cornerPy[i0], z0 = cornerZ[i0];
    const x1 = cornerPx[i1], y1 = cornerPy[i1], z1 = cornerZ[i1];
    const x2 = cornerPx[i2], y2 = cornerPy[i2], z2 = cornerZ[i2];
    const area = (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0);
    if (Math.abs(area) < 0.000000000001)
      return;
    const sign = area > 0 ? 1 : -1;
    let minx = Math.floor(Math.min(x0, x1, x2)) - 1;
    let maxx = Math.ceil(Math.max(x0, x1, x2)) + 1;
    let miny = Math.floor(Math.min(y0, y1, y2)) - 1;
    let maxy = Math.ceil(Math.max(y0, y1, y2)) + 1;
    minx = Math.max(0, minx);
    miny = Math.max(0, miny);
    maxx = Math.min(width, maxx);
    maxy = Math.min(height, maxy);
    if (minx >= maxx || miny >= maxy)
      return;
    const A0 = -(y2 - y1) * sign, B0 = (x2 - x1) * sign, C0 = ((y2 - y1) * x1 - (x2 - x1) * y1) * sign;
    const A1 = -(y0 - y2) * sign, B1 = (x0 - x2) * sign, C1 = ((y0 - y2) * x2 - (x0 - x2) * y2) * sign;
    const A2 = -(y1 - y0) * sign, B2 = (x1 - x0) * sign, C2 = ((y1 - y0) * x0 - (x1 - x0) * y0) * sign;
    const dx10 = x1 - x0, dy10 = y1 - y0, dz10 = z1 - z0;
    const dx20 = x2 - x0, dy20 = y2 - y0, dz20 = z2 - z0;
    const zx = (dz10 * dy20 - dy10 * dz20) / area;
    const zy = (dx10 * dz20 - dz10 * dx20) / area;
    const reach0 = (Math.abs(A0) + Math.abs(B0)) * (TILE - 1);
    const reach1 = (Math.abs(A1) + Math.abs(B1)) * (TILE - 1);
    const reach2 = (Math.abs(A2) + Math.abs(B2)) * (TILE - 1);
    const tilesX = maxx + TILE - 1 >> 3;
    const tilesY = maxy + TILE - 1 >> 3;
    for (let ty = miny >> 3;ty < tilesY; ty++) {
      const py0 = ty * TILE;
      const pyLo = Math.max(py0, miny);
      const pyHi = Math.min(py0 + TILE, maxy);
      for (let tx = minx >> 3;tx < tilesX; tx++) {
        const px0 = tx * TILE;
        const ex0 = px0 + 0.5, ey0 = py0 + 0.5;
        const e0 = A0 * ex0 + B0 * ey0 + C0;
        const e1 = A1 * ex0 + B1 * ey0 + C1;
        const e2 = A2 * ex0 + B2 * ey0 + C2;
        if (e0 + reach0 < 0 || e1 + reach1 < 0 || e2 + reach2 < 0)
          continue;
        if (e0 - reach0 >= 0 && e1 - reach1 >= 0 && e2 - reach2 >= 0) {
          const pxLo2 = Math.max(px0, minx);
          const pxHi2 = Math.min(px0 + TILE, maxx);
          for (let py = pyLo;py < pyHi; py++) {
            let z = z0 + zx * (pxLo2 + 0.5 - x0) + zy * (py + 0.5 - y0);
            let idx = py * width + pxLo2;
            for (let px = pxLo2;px < pxHi2; px++) {
              if (z < zbuf[idx])
                zbuf[idx] = z;
              z += zx;
              idx++;
            }
          }
          continue;
        }
        const pxLo = Math.max(px0, minx);
        const pxHi = Math.min(px0 + TILE, maxx);
        const dpx = pxLo - px0;
        for (let py = pyLo;py < pyHi; py++) {
          const dpy = py - py0;
          let r0 = A0 * dpx + B0 * dpy + e0;
          let r1 = A1 * dpx + B1 * dpy + e1;
          let r2 = A2 * dpx + B2 * dpy + e2;
          let z = z0 + zx * (pxLo + 0.5 - x0) + zy * (py + 0.5 - y0);
          let idx = py * width + pxLo;
          for (let px = pxLo;px < pxHi; px++) {
            if (r0 >= 0 && r1 >= 0 && r2 >= 0 && z < zbuf[idx])
              zbuf[idx] = z;
            r0 += A0;
            r1 += A1;
            r2 += A2;
            z += zx;
            idx++;
          }
        }
      }
    }
  }
  function rasterQuad(a, b, c, d) {
    if (tiled) {
      rasterTriTiled(a, b, c);
      rasterTriTiled(a, c, d);
    } else {
      rasterTri(a, b, c);
      rasterTri(a, c, d);
    }
  }
  function mipOf(size) {
    let L = 0;
    while (1 << L < size)
      L++;
    return Math.min(L, mips.length - 1);
  }
  return {
    width,
    height,
    get levels() {
      return levels;
    },
    begin(nextMvp) {
      mvp = nextMvp;
      reduced = false;
      zbuf.fill(1);
      for (let L = 1;L < mips.length; L++)
        mips[L].fill(-1);
    },
    writeBox(cx, cy, cz, hx, hy, hz) {
      if (mvp === null)
        throw new Error("rune/core: softwareOccluder.writeBox — begin(mvp) first (the tile is per-camera)");
      for (let k = 0;k < 8; k++) {
        const sx = (k & 1) * 2 - 1;
        const sy = (k >> 1 & 1) * 2 - 1;
        const sz = (k >> 2 & 1) * 2 - 1;
        const x = cx + sx * hx, y = cy + sy * hy, z = cz + sz * hz;
        const w = mvp[3] * x + mvp[7] * y + mvp[11] * z + mvp[15];
        if (w <= 0.0001)
          return;
        const nx = (mvp[0] * x + mvp[4] * y + mvp[8] * z + mvp[12]) / w;
        const ny = (mvp[1] * x + mvp[5] * y + mvp[9] * z + mvp[13]) / w;
        let nz = (mvp[2] * x + mvp[6] * y + mvp[10] * z + mvp[14]) / w;
        if (zMap === 1)
          nz = (nz + 1) * 0.5;
        cornerPx[k] = (nx * 0.5 + 0.5) * width;
        cornerPy[k] = (ny * 0.5 + 0.5) * height;
        cornerZ[k] = nz;
      }
      const m = mvp;
      const faceNear = (axis) => {
        const half = axis === 0 ? hx : axis === 1 ? hy : hz;
        const c = axis === 0 ? cx : axis === 1 ? cy : cz;
        let dFront = 0, dBack = 0;
        for (const sign of [-1, 1]) {
          const x = axis === 0 ? c + sign * half : cx;
          const y = axis === 1 ? c + sign * half : cy;
          const z = axis === 2 ? c + sign * half : cz;
          const w = m[3] * x + m[7] * y + m[11] * z + m[15];
          const d = (m[2] * x + m[6] * y + m[10] * z + m[14]) / (w !== 0 ? w : 1);
          if (sign < 0)
            dFront = d;
          else
            dBack = d;
        }
        return dFront <= dBack;
      };
      for (const axis of [0, 1, 2]) {
        const quad = FACE_QUADS[axis * 2 + (faceNear(axis) ? 0 : 1)];
        rasterQuad(quad[0], quad[1], quad[2], quad[3]);
      }
    },
    writeView(view, i) {
      this.writeBox(view.cx(i), view.cy(i), view.cz(i), view.hx(i), view.hy(i), view.hz(i));
    },
    reduce() {
      reduced = true;
      for (let L = 1;L < mips.length; L++) {
        const src = mips[L - 1];
        const dst = mips[L];
        const wi = dims[L - 1], wo = dims[L];
        const wLast = wi.w - 1, hLast = wi.h - 1, srcW = wi.w;
        for (let y = 0;y < wo.h; y++) {
          const r0 = Math.min(y * 2, hLast) * srcW;
          const r1 = Math.min(y * 2 + 1, hLast) * srcW;
          let t = y * wo.w;
          for (let x = 0;x < wo.w; x++, t++) {
            const x0 = Math.min(x * 2, wLast), x1 = Math.min(x * 2 + 1, wLast);
            dst[t] = Math.max(src[r0 + x0], src[r0 + x1], src[r1 + x0], src[r1 + x1]);
          }
        }
      }
    },
    hidden(cx, cy, cz, hx, hy, hz) {
      if (mvp === null)
        throw new Error("rune/core: softwareOccluder.hidden — begin(mvp) first");
      if (!reduced)
        throw new Error("rune/core: softwareOccluder.hidden — reduce() first (the mips are the test)");
      const p = projectFn(mvp, cx, cy, cz, hx, hy, hz, proj, width, height, zMap);
      if (p[6] < 1)
        return false;
      if (p[5] <= 0.0001)
        return false;
      let x0 = Math.max(0, Math.floor(p[0]));
      let x1 = Math.min(width, Math.ceil(p[1]));
      let y0 = Math.max(0, Math.floor(p[2]));
      let y1 = Math.min(height, Math.ceil(p[3]));
      x0 = Math.max(0, x0 - 2);
      y0 = Math.max(0, y0 - 2);
      x1 = Math.min(width, x1 + 2);
      y1 = Math.min(height, y1 + 2);
      if (x1 <= x0 || y1 <= y0)
        return false;
      const L = mipOf(Math.max(x1 - x0, y1 - y0));
      const lw = dims[L].w, lh = dims[L].h;
      const mip = mips[L];
      const tx0 = x0 >> L, tx1 = Math.min(x1 - 1 >> L, lw - 1);
      const ty0 = y0 >> L, ty1 = Math.min(y1 - 1 >> L, lh - 1);
      const near = p[4];
      let zmax = -Infinity;
      for (let ty = ty0;ty <= ty1; ty++) {
        for (let tx = tx0;tx <= tx1; tx++) {
          const z = mip[ty * lw + tx];
          if (z > zmax)
            zmax = z;
          if (earlyOut && zmax >= near - 0.00001)
            return false;
        }
      }
      return p[4] > zmax + 0.00001;
    },
    hiddenView(view, i) {
      return this.hidden(view.cx(i), view.cy(i), view.cz(i), view.hx(i), view.hy(i), view.hz(i));
    }
  };
}
function cameraRay(eye, fwd, right, up, fovY, aspect, nx, ny) {
  const tf = Math.tan(fovY / 2);
  let dx = fwd[0] + right[0] * nx * aspect * tf + up[0] * ny * tf;
  let dy = fwd[1] + right[1] * nx * aspect * tf + up[1] * ny * tf;
  let dz = fwd[2] + right[2] * nx * aspect * tf + up[2] * ny * tf;
  const l = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
  dx /= l;
  dy /= l;
  dz /= l;
  return { ox: eye[0], oy: eye[1], oz: eye[2], dx, dy, dz };
}
function rayBoxes(view, ox, oy, oz, dx, dy, dz) {
  const ix = dx !== 0 ? 1 / dx : Infinity;
  const iy = dy !== 0 ? 1 / dy : Infinity;
  const iz = dz !== 0 ? 1 / dz : Infinity;
  const hits = [];
  for (let i = 0;i < view.count; i++) {
    const bx0 = view.cx(i) - view.hx(i), bx1 = view.cx(i) + view.hx(i);
    const by0 = view.cy(i) - view.hy(i), by1 = view.cy(i) + view.hy(i);
    const bz0 = view.cz(i) - view.hz(i), bz1 = view.cz(i) + view.hz(i);
    let t0 = 0, t1 = Infinity, miss = false;
    if (ix === Infinity || ix === -Infinity) {
      if (ox < bx0 || ox > bx1)
        miss = true;
    } else {
      let ta = (bx0 - ox) * ix, tb = (bx1 - ox) * ix;
      if (ta > tb) {
        const s = ta;
        ta = tb;
        tb = s;
      }
      if (ta > t0)
        t0 = ta;
      if (tb < t1)
        t1 = tb;
      if (t0 > t1)
        miss = true;
    }
    if (!miss) {
      if (iy === Infinity || iy === -Infinity) {
        if (oy < by0 || oy > by1)
          miss = true;
      } else {
        let ta = (by0 - oy) * iy, tb = (by1 - oy) * iy;
        if (ta > tb) {
          const s = ta;
          ta = tb;
          tb = s;
        }
        if (ta > t0)
          t0 = ta;
        if (tb < t1)
          t1 = tb;
        if (t0 > t1)
          miss = true;
      }
    }
    if (!miss) {
      if (iz === Infinity || iz === -Infinity) {
        if (oz < bz0 || oz > bz1)
          miss = true;
      } else {
        let ta = (bz0 - oz) * iz, tb = (bz1 - oz) * iz;
        if (ta > tb) {
          const s = ta;
          ta = tb;
          tb = s;
        }
        if (ta > t0)
          t0 = ta;
        if (tb < t1)
          t1 = tb;
        if (t0 > t1)
          miss = true;
      }
    }
    if (!miss)
      hits.push({ id: i, t: t0 });
  }
  hits.sort((a, b) => a.t - b.t);
  return hits;
}
var HYST_STREAK_SCALE = 32, FACE_QUADS;
var init_culling = __esm(() => {
  FACE_QUADS = (() => {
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
});

// packages/core/src/framegraph.ts
function laneOf(kind) {
  if (kind === "compute")
    return "C";
  if (kind === "copy")
    return "T";
  return "G";
}
function recordPolicy(props) {
  const seen = new Map;
  const proxy = new Proxy(props, {
    get(target, prop, receiver) {
      if (typeof prop !== "string")
        return Reflect.get(target, prop, receiver);
      const v = target[prop];
      if (typeof v === "object" && v !== null || typeof v === "function") {
        throw new Error(`rune/framegraph: declarations must read only primitive policy props — '${prop}' is an object/function; move the per-frame data into the pass execute (the cache keys on the policy, the data rides the run)`);
      }
      if (!seen.has(prop))
        seen.set(prop, v);
      return v;
    }
  });
  const key = () => Array.from(seen.keys()).sort().map((k) => `${k}=${String(seen.get(k))}`).join("|");
  return { proxy, key };
}
function createFrameGraph(hooks = {}) {
  const resources = [];
  const resourceByName = new Map;
  const passes = [];
  const passNames = new Set;
  const writtenVersion = new Map;
  const writtenFrame = new Map;
  let frameNo = 0;
  let compiles = 0;
  let lastStale = {};
  const cache = new Map;
  function resource(desc) {
    if (resourceByName.has(desc.name)) {
      throw new Error(`rune/framegraph: resource '${desc.name}' is declared twice — one handle is one identity`);
    }
    const bytes = desc.bytes !== undefined ? desc.bytes : desc.width !== undefined && desc.height !== undefined ? desc.width * desc.height * 4 : 0;
    const res = {
      name: desc.name,
      kind: desc.kind,
      bytes,
      transient: desc.transient !== false,
      external: desc.external,
      exported: desc.exported === true,
      at(version) {
        if (version < 0 || !Number.isInteger(version)) {
          throw new Error(`rune/framegraph: at(${version}) — a pinned version is a non-negative integer`);
        }
        return { resource: res, pinned: version };
      }
    };
    resources.push(res);
    resourceByName.set(desc.name, res);
    return res;
  }
  function pass(desc) {
    if (passNames.has(desc.name)) {
      throw new Error(`rune/framegraph: pass '${desc.name}' is declared twice — one name is one node`);
    }
    passNames.add(desc.name);
    passes.push({ desc, index: passes.length });
    return api;
  }
  function resolveUsageList(list, props) {
    const value = typeof list === "function" ? list(props) : list;
    for (const item of value) {
      const res = "resource" in item ? item.resource : item;
      if (!resourceByName.has(res.name) || resourceByName.get(res.name) !== res) {
        throw new Error(`rune/framegraph: pass reads '${res.name}' — a handle from ANOTHER graph (handles are per-graph identities)`);
      }
    }
    return value;
  }
  function compile(props) {
    const { proxy, key } = recordPolicy(props);
    const enabled = [];
    const gated = [];
    for (const p of passes) {
      const on = p.desc.when === undefined ? true : p.desc.when(proxy);
      if (on)
        enabled.push(p);
      else
        gated.push(p.desc.name);
    }
    const pending2 = new Map;
    const usages = new Map;
    for (const r of resources) {
      if (!r.transient)
        pending2.set(r.name, writtenVersion.get(r.name) ?? 0);
    }
    for (const p of enabled) {
      const own = [];
      const readList = p.desc.reads === undefined ? [] : resolveUsageList(p.desc.reads, proxy);
      for (const item of readList) {
        const pinned = "pinned" in item;
        const res = pinned ? item.resource : item;
        const version = pinned ? item.pinned : pending2.get(res.name) ?? 0;
        own.push({ resource: res, version, access: "read", pinned });
      }
      const writeList = p.desc.writes === undefined ? [] : resolveUsageList(p.desc.writes, proxy);
      for (const item of writeList) {
        if ("pinned" in item) {
          throw new Error(`rune/framegraph: pass '${p.desc.name}' WRITES a pinned handle — pins are read-only views (res.at(v))`);
        }
        const res = item;
        const version = (pending2.get(res.name) ?? 0) + 1;
        pending2.set(res.name, version);
        own.push({ resource: res, version, access: "write", pinned: false });
      }
      usages.set(p.index, own);
    }
    const policyKey = key();
    const hit = cache.get(policyKey);
    if (hit !== undefined)
      return hit;
    compiles++;
    const writerOf = new Map;
    const readersOf = new Map;
    for (const p of enabled) {
      for (const u of usages.get(p.index) ?? []) {
        const k = `${u.resource.name}@${u.version}`;
        if (u.access === "write") {
          writerOf.set(k, p.index);
        } else {
          const arr = readersOf.get(k) ?? [];
          arr.push(p.index);
          readersOf.set(k, arr);
        }
      }
    }
    const liveSet = new Set;
    const stack = [];
    for (const p of enabled) {
      const writesNothing = (usages.get(p.index) ?? []).every((u) => u.access !== "write");
      if (p.desc.kind === "present" || p.desc.keep === true || p.desc.kind === "copy" && writesNothing) {
        liveSet.add(p.index);
        stack.push(p.index);
      }
    }
    const deps = new Map;
    for (const p of enabled)
      deps.set(p.index, []);
    for (const [k, readers] of readersOf) {
      const w = writerOf.get(k);
      if (w === undefined)
        continue;
      for (const r of readers) {
        if (r === w)
          continue;
        deps.get(r)?.push(w);
      }
    }
    while (stack.length > 0) {
      const cur = stack.pop();
      for (const d of deps.get(cur) ?? []) {
        if (!liveSet.has(d)) {
          liveSet.add(d);
          stack.push(d);
        }
      }
    }
    const live = enabled.filter((p) => liveSet.has(p.index));
    const culled = enabled.filter((p) => !liveSet.has(p.index)).map((p) => p.desc.name);
    const edges = [];
    for (const [k, readers] of readersOf) {
      const [resName, vRaw] = k.split("@");
      const w = writerOf.get(k);
      for (const r of readers) {
        if (w === r)
          continue;
        if (!liveSet.has(r) || w !== undefined && !liveSet.has(w))
          continue;
        edges.push({ from: w === undefined ? null : passes[w].desc.name, to: passes[r].desc.name, resource: resName, version: Number(vRaw), lane: w === undefined ? null : laneOf(passes[w].desc.kind) });
      }
    }
    for (const p of live) {
      for (const u of usages.get(p.index) ?? []) {
        if (u.access !== "read" || !u.resource.transient)
          continue;
        const k = `${u.resource.name}@${u.version}`;
        const w = writerOf.get(k);
        if (w === undefined || !liveSet.has(w)) {
          const writerNote = w === undefined ? `no pass writes it this frame` : `its writer '${passes[w].desc.name}' left the frame (gated off or culled)`;
          throw new Error(`rune/framegraph: pass '${p.desc.name}' reads '${k}' but ${writerNote} — a transient's content exists only inside its frame; gate the READER too, or keep the writer (this is the shadows-off class: the consumer must die with the producer)`);
        }
      }
    }
    const order = live.map((p) => p.index);
    const topoIndex = new Map;
    order.forEach((passIdx, i) => topoIndex.set(passIdx, i));
    {
      const rank = new Map;
      for (const passIdx of order) {
        let r = 0;
        for (const d of deps.get(passIdx) ?? []) {
          const dr = rank.get(d);
          if (dr === undefined) {
            throw new Error(`rune/framegraph: the frame graph is not a DAG ('${passes[passIdx].desc.name}' precedes its producer) — declaration order must write before it reads`);
          }
          r = Math.max(r, dr + 1);
        }
        rank.set(passIdx, r);
      }
    }
    const lifetimesRaw = [];
    for (const [k, readers] of readersOf) {
      const w = writerOf.get(k);
      if (w === undefined || !liveSet.has(w))
        continue;
      const resName = k.split("@")[0];
      const res = resourceByName.get(resName);
      if (res === undefined || !res.transient)
        continue;
      let last = topoIndex.get(w);
      for (const r of readers) {
        if (!liveSet.has(r) || r === w)
          continue;
        last = Math.max(last, topoIndex.get(r));
      }
      lifetimesRaw.push({
        resource: resName,
        version: Number(k.split("@")[1]),
        from: topoIndex.get(w),
        to: last,
        bytes: res.bytes
      });
    }
    for (const p of live) {
      for (const u of usages.get(p.index) ?? []) {
        if (u.access !== "write" || !u.resource.transient)
          continue;
        const k = `${u.resource.name}@${u.version}`;
        if (readersOf.has(k))
          continue;
        lifetimesRaw.push({ resource: u.resource.name, version: u.version, from: topoIndex.get(p.index), to: topoIndex.get(p.index), bytes: u.resource.bytes });
      }
    }
    lifetimesRaw.sort((a, b) => a.from - b.from || a.to - b.to || a.bytes - b.bytes);
    const slotEnds = [];
    const slotIntervals = [];
    const slotExternal = [];
    const lifetimes = lifetimesRaw.map((iv) => {
      const res = resourceByName.get(iv.resource);
      const external = res?.external !== undefined;
      let slot;
      if (external) {
        slot = slotEnds.length;
        slotEnds.push(iv.to);
        slotIntervals.push([]);
        slotExternal.push(true);
      } else {
        slot = slotEnds.findIndex((end) => end < iv.from);
        if (slot === -1 || slotExternal[slot]) {
          slot = slotEnds.length;
          slotEnds.push(iv.to);
          slotIntervals.push([]);
          slotExternal.push(false);
        } else {
          slotEnds[slot] = iv.to;
        }
      }
      const withSlot = { ...iv, slot };
      slotIntervals[slot].push(withSlot);
      return withSlot;
    });
    const slots = slotIntervals.map((intervals, index) => ({
      index,
      intervals,
      peakBytes: intervals.reduce((m, iv) => Math.max(m, iv.bytes), 0),
      external: slotExternal[index]
    }));
    const naiveBytes = lifetimes.reduce((s, iv) => s + iv.bytes, 0);
    const peakBytes = slots.reduce((s, slot) => s + slot.peakBytes, 0);
    const barriers = [];
    {
      const barrierKeys = new Set;
      const kindByName = new Map;
      for (const passIdx of order)
        kindByName.set(passes[passIdx].desc.name, passes[passIdx].desc.kind);
      const topoOfName = new Map;
      order.forEach((passIdx, i) => topoOfName.set(passes[passIdx].desc.name, i));
      const emit = (after, before, resource2, cls, lanes) => {
        const k = `${after}|${before}|${resource2}|${cls}|${lanes}`;
        if (barrierKeys.has(k))
          return;
        barrierKeys.add(k);
        barriers.push({ after, before, resource: resource2, class: cls, lanes });
      };
      for (const e of edges) {
        if (e.from === null || e.lane === null)
          continue;
        const consumerKind = kindByName.get(e.to);
        if (consumerKind === undefined)
          continue;
        const consumerLane = laneOf(consumerKind);
        if (consumerLane !== e.lane)
          emit(e.from, e.to, e.resource, "RAW", `${e.lane}->${consumerLane}`);
      }
      const lastBefore = new Map;
      for (const passIdx of order) {
        const p = passes[passIdx];
        const own = new Map;
        for (const u of usages.get(passIdx) ?? []) {
          own.set(u.resource.name, own.get(u.resource.name) === "write" || u.access === "write" ? "write" : "read");
        }
        for (const [name, access] of own) {
          const prev = lastBefore.get(name);
          if (prev !== undefined && prev.pass !== p.desc.name) {
            const hazard = prev.access === "write" || access === "write";
            if (hazard && laneOf(prev.kind) !== laneOf(p.desc.kind)) {
              const cls = prev.access === "write" && access === "read" ? "RAW" : prev.access === "read" && access === "write" ? "WAR" : "WAW";
              emit(prev.pass, p.desc.name, name, cls, `${laneOf(prev.kind)}->${laneOf(p.desc.kind)}`);
            }
          }
          lastBefore.set(name, { pass: p.desc.name, kind: p.desc.kind, access });
        }
      }
      barriers.sort((a, b) => (topoOfName.get(a.before) ?? 0) - (topoOfName.get(b.before) ?? 0) || (topoOfName.get(a.after) ?? 0) - (topoOfName.get(b.after) ?? 0));
    }
    const finishOf = new Map;
    const busy = { G: 0, C: 0, T: 0 };
    const parallel = [];
    let overlapUnits = 0;
    for (const passIdx of order) {
      const p = passes[passIdx];
      const lane = laneOf(p.desc.kind);
      const cost = p.desc.cost ?? 1;
      let ready = 0;
      for (const d of deps.get(passIdx) ?? []) {
        const f = finishOf.get(d);
        if (f !== undefined)
          ready = Math.max(ready, f);
      }
      const othersBusy = ["G", "C", "T"].filter((l) => l !== lane && busy[l] > ready);
      const start = Math.max(ready, busy[lane]);
      const finish = start + cost;
      busy[lane] = finish;
      finishOf.set(passIdx, finish);
      if ((lane === "C" || lane === "T") && othersBusy.length > 0) {
        const until = Math.min(...othersBusy.map((l) => busy[l]), finish);
        const units = Math.max(0, until - start);
        if (units > 0) {
          parallel.push({ pass: p.desc.name, lane, units });
          overlapUnits += units;
        }
      }
    }
    const criticalPath = Math.max(busy.G, busy.C, busy.T);
    const statsSnapshot = {
      declared: passes.length,
      live: live.length,
      gated: gated.length,
      culled: culled.length,
      barriers: barriers.length,
      slots: slots.length,
      naiveBytes,
      peakBytes,
      savedBytes: Math.max(0, naiveBytes - peakBytes),
      savedPct: naiveBytes > 0 ? 100 * (naiveBytes - peakBytes) / naiveBytes : 0,
      overlapUnits
    };
    const frame = {
      key: policyKey,
      passes: live.map((p) => ({ name: p.desc.name, kind: p.desc.kind, execute: p.desc.execute })),
      gated,
      culled,
      edges,
      barriers,
      lifetimes,
      slots,
      overlap: { busy, criticalPath, parallel, overlapUnits },
      get stats() {
        return { ...statsSnapshot, compiles };
      },
      run(runProps) {
        const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
        const executed = [];
        const slotFirstStart = new Map;
        const slotLastEnd = new Map;
        for (const iv of lifetimes) {
          slotFirstStart.set(iv.slot, Math.min(slotFirstStart.get(iv.slot) ?? Infinity, iv.from));
          slotLastEnd.set(iv.slot, Math.max(slotLastEnd.get(iv.slot) ?? -1, iv.to));
        }
        const slotBacking = new Map;
        const ctx = {
          props: runProps,
          frame: frameNo,
          graph: api,
          view(name) {
            const res = resourceByName.get(name);
            if (res === undefined)
              throw new Error(`rune/framegraph: view('${name}') — no such resource`);
            const ver = pending2.get(name) ?? writtenVersion.get(name) ?? 0;
            const wf = writtenFrame.get(name);
            const iv = lifetimes.find((l) => l.resource === name && l.version === ver);
            return {
              name,
              version: ver,
              stale: wf === undefined ? -1 : frameNo - wf,
              slot: iv?.slot ?? -1,
              external: res.external,
              object: slotBacking.get(iv?.slot ?? -1) ?? res.external
            };
          }
        };
        for (let i = 0;i < order.length; i++) {
          const passIdx = order[i];
          const p = passes[passIdx];
          if (hooks.acquire !== undefined) {
            for (const [slot, start] of slotFirstStart) {
              if (start === i && !slotBacking.has(slot) && !slots[slot]?.external) {
                slotBacking.set(slot, hooks.acquire(slot, lifetimes.find((l) => l.slot === slot && l.from === start)));
              }
            }
          }
          p.desc.execute(ctx);
          executed.push(p.desc.name);
          for (const u of usages.get(passIdx) ?? []) {
            if (u.access === "write" && !u.resource.transient) {
              writtenVersion.set(u.resource.name, u.version);
              writtenFrame.set(u.resource.name, frameNo);
            }
          }
          if (hooks.release !== undefined) {
            for (const [slot, end] of slotLastEnd) {
              if (end === i && slotBacking.has(slot)) {
                hooks.release(slot, slotBacking.get(slot));
                slotBacking.delete(slot);
              }
            }
          }
        }
        if (hooks.release !== undefined) {
          for (const [slot, backing] of slotBacking)
            hooks.release(slot, backing);
        }
        frameNo++;
        const stale = {};
        for (const r of resources) {
          if (r.transient)
            continue;
          const wf = writtenFrame.get(r.name);
          stale[r.name] = wf === undefined ? -1 : frameNo - 1 - wf;
        }
        lastStale = stale;
        const t1 = typeof performance !== "undefined" ? performance.now() : Date.now();
        return { executed, stale, ms: t1 - t0 };
      }
    };
    cache.set(policyKey, frame);
    return frame;
  }
  const api = {
    resource,
    pass,
    compile,
    get lastStale() {
      return lastStale;
    },
    get declaredResources() {
      return resources;
    },
    reset() {
      writtenVersion.clear();
      writtenFrame.clear();
      cache.clear();
      frameNo = 0;
    }
  };
  return api;
}

// packages/core/src/gpu/bitonic.ts
function bitonicPadCount(count) {
  if (!Number.isFinite(count) || count < 0) {
    throw new Error(`rune/core: bitonicPadCount — count must be a finite number ≥ 0 (got ${count})`);
  }
  if (count <= 1)
    return 1;
  return 1 << Math.ceil(Math.log2(count));
}
function bitonicPassSequence(padN, run) {
  for (let k = 2;k <= padN; k <<= 1) {
    for (let j = k >> 1;j > 0; j >>= 1)
      run(k, j);
  }
}
var BITONIC_PAD_KEY = 1000000000000000000000000000000, BITONIC_SENTINEL = 33554432;

// packages/core/src/sort.ts
function sortBackToFront(px, py, pz, count, forward, indices, keys, aux) {
  if (count <= 0)
    return 0;
  const fx = forward[0], fy = forward[1], fz = forward[2];
  if (count === 1) {
    keys[0] = fx * px[0] + fy * py[0] + fz * pz[0];
    indices[0] = 0;
    return 1;
  }
  if (aux !== undefined && aux.k.length >= count && aux.kAlt.length >= count && aux.iAlt.length >= count) {
    const k = aux.k;
    const kAlt = aux.kAlt;
    const iAlt = aux.iAlt;
    for (let i = count - 1, j = 0;i >= 0; i--, j++) {
      const t = fx * px[i] + fy * py[i] + fz * pz[i];
      keys[i] = t;
      BIT_F32[0] = t;
      let bits = BIT_U32[0];
      if (bits === 2147483648)
        bits = 0;
      bits = (bits & 2147483648) !== 0 ? ~bits : bits | 2147483648;
      k[j] = ~bits >>> 0;
      indices[j] = i;
    }
    if (count >= RADIX_16BIT_MIN) {
      HIST16.fill(0);
      for (let i = 0;i < count; i++)
        HIST16[k[i] & 65535]++;
      let sum = 0;
      for (let b = 0;b < 65536; b++) {
        const h = HIST16[b];
        HIST16[b] = sum;
        sum += h;
      }
      for (let i = 0;i < count; i++) {
        const key = k[i];
        const at = HIST16[key & 65535]++;
        kAlt[at] = key;
        iAlt[at] = indices[i];
      }
      HIST16.fill(0);
      for (let i = 0;i < count; i++)
        HIST16[kAlt[i] >>> 16]++;
      sum = 0;
      for (let b = 0;b < 65536; b++) {
        const h = HIST16[b];
        HIST16[b] = sum;
        sum += h;
      }
      for (let i = 0;i < count; i++) {
        const key = kAlt[i];
        const at = HIST16[key >>> 16]++;
        k[at] = key;
        indices[at] = iAlt[i];
      }
      return count;
    }
    {
      let fromK = k;
      let toK = kAlt;
      let fromI = indices;
      let toI = iAlt;
      for (let pass = 0;pass < 3; pass++) {
        const shift = pass === 0 ? 0 : pass === 1 ? 11 : 22;
        const mask = pass === 2 ? 1023 : 2047;
        HIST11.fill(0);
        for (let i = 0;i < count; i++)
          HIST11[fromK[i] >>> shift & mask]++;
        let sum = 0;
        for (let b = 0;b < 2048; b++) {
          const h = HIST11[b];
          HIST11[b] = sum;
          sum += h;
        }
        for (let i = 0;i < count; i++) {
          const key = fromK[i];
          const at = HIST11[key >>> shift & mask]++;
          toK[at] = key;
          toI[at] = fromI[i];
        }
        const swapK = fromK;
        fromK = toK;
        toK = swapK;
        const swapI = fromI;
        fromI = toI;
        toI = swapI;
      }
      if (fromI !== indices)
        indices.set(fromI.subarray(0, count), 0);
      return count;
    }
  }
  for (let i = 0;i < count; i++) {
    indices[i] = i;
    keys[i] = fx * px[i] + fy * py[i] + fz * pz[i];
  }
  indices.subarray(0, count).sort((a, b) => keys[b] - keys[a] || b - a);
  return count;
}
var RADIX_16BIT_MIN = 8192, HIST16, HIST11, BIT_F32, BIT_U32;
var init_sort = __esm(() => {
  HIST16 = new Uint32Array(65536);
  HIST11 = new Uint32Array(2048);
  BIT_F32 = new Float32Array(1);
  BIT_U32 = new Uint32Array(BIT_F32.buffer);
});

// packages/core/src/character.ts
function createCharacter(spec, world, x0, y0, z0) {
  const contact = { top: 0, mover: -1, vx: 0, vy: 0, vz: 0 };
  const probe = { top: 0, mover: -1, vx: 0, vy: 0, vz: 0 };
  const ids = new Uint32Array(96);
  const box = new Float64Array(6);
  const state = {
    x: x0,
    y: y0,
    z: z0,
    vx: 0,
    vy: 0,
    vz: 0,
    grounded: false,
    ground: null,
    stepped: 0,
    owed: 0
  };
  let coyote = 0;
  let buffer = 0;
  let jumpWasHeld = false;
  function land(g) {
    state.grounded = true;
    state.vy = 0;
    contact.top = g.top;
    contact.mover = g.mover;
    contact.vx = g.vx;
    contact.vy = g.vy;
    contact.vz = g.vz;
    state.ground = contact;
  }
  function goAir() {
    state.grounded = false;
    state.ground = null;
  }
  function moveAxis(axis, delta) {
    if (delta === 0)
      return;
    const r = spec.radius;
    if (axis === "x")
      state.x += delta;
    else
      state.z += delta;
    const bound = state.grounded ? spec.stepHeight : spec.airStepUp ?? 0.35;
    let y02 = state.y + 0.0001;
    let n = world.boxesIn(state.x - r, y02, state.z - r, state.x + r, state.y + spec.height, state.z + r, ids);
    if (n === 0)
      return;
    if (bound > 0) {
      for (let rung = 0;rung < 4 && n > 0; rung++) {
        let stepTop = -Infinity;
        for (let k = 0;k < n; k++) {
          if (!world.boxAt(ids[k], box))
            continue;
          const top = box[1] + box[4];
          if (top - state.y > EPS && top - state.y <= bound && top > stepTop)
            stepTop = top;
        }
        if (stepTop === -Infinity)
          break;
        state.y = stepTop;
        contact.top = stepTop;
        contact.mover = -1;
        contact.vx = 0;
        contact.vy = 0;
        contact.vz = 0;
        state.ground = contact;
        state.grounded = true;
        y02 = state.y + 0.0001;
        n = world.boxesIn(state.x - r, y02, state.z - r, state.x + r, state.y + spec.height, state.z + r, ids);
      }
      if (n === 0)
        return;
    }
    for (let k = 0;k < n; k++) {
      if (!world.boxAt(ids[k], box))
        continue;
      const top = box[1] + box[4];
      const rise = top - state.y;
      if (rise > EPS && rise <= bound)
        continue;
      const c = axis === "x" ? box[0] : box[2];
      const h = axis === "x" ? box[3] : box[5];
      const lo = c - h;
      const hi = c + h;
      const pos = axis === "x" ? state.x : state.z;
      if (pos + r <= lo || pos - r >= hi)
        continue;
      const pre = pos - delta;
      let exitLeft;
      if (pre + r <= lo + EPS)
        exitLeft = true;
      else if (pre - r >= hi - EPS)
        exitLeft = false;
      else
        exitLeft = pos < c;
      if (exitLeft) {
        if (axis === "x") {
          state.x = lo - r - EPS;
          if (state.vx > 0)
            state.vx = 0;
        } else {
          state.z = lo - r - EPS;
          if (state.vz > 0)
            state.vz = 0;
        }
      } else {
        if (axis === "x") {
          state.x = hi + r + EPS;
          if (state.vx < 0)
            state.vx = 0;
        } else {
          state.z = hi + r + EPS;
          if (state.vz < 0)
            state.vz = 0;
        }
      }
    }
  }
  function substep(dt, input) {
    coyote = Math.max(0, coyote - dt);
    buffer = Math.max(0, buffer - dt);
    if (input.jumpHeld && !jumpWasHeld)
      buffer = spec.jumpBuffer;
    jumpWasHeld = input.jumpHeld;
    let dx = input.dirX;
    let dz = input.dirZ;
    const dl = Math.hypot(dx, dz);
    if (dl > 1) {
      dx /= dl;
      dz /= dl;
    }
    const wantX = dx * spec.walkSpeed;
    const wantZ = dz * spec.walkSpeed;
    if (state.grounded && world.groundBelow(state.x, state.z, state.y + CARRY_TOL, probe)) {
      state.x += probe.vx * dt;
      state.z += probe.vz * dt;
      state.y = Math.max(state.y + probe.vy * dt, probe.top);
    }
    const a = (state.grounded ? spec.accelGround : spec.accelAir) * dt;
    state.vx += Math.max(-a, Math.min(a, wantX - state.vx));
    state.vz += Math.max(-a, Math.min(a, wantZ - state.vz));
    state.vy -= spec.gravity * dt;
    if (state.vy < -spec.maxFall)
      state.vy = -spec.maxFall;
    if (buffer > 0 && (state.grounded || coyote > 0)) {
      state.vy = spec.jumpSpeed;
      goAir();
      coyote = 0;
      buffer = 0;
    }
    const feet = state.y;
    const newY = feet + state.vy * dt;
    if (state.vy <= 0) {
      if (world.groundBelow(state.x, state.z, feet + EPS, probe)) {
        const top = probe.top;
        if (newY <= top) {
          state.y = top;
          land(probe);
        } else if (state.grounded && feet - top <= Math.max(spec.stepHeight, spec.snapDown)) {
          state.y = top;
          land(probe);
        } else {
          state.y = newY;
          goAir();
        }
      } else {
        state.y = newY;
        goAir();
      }
    } else {
      const n = world.boxesIn(state.x - spec.radius, feet, state.z - spec.radius, state.x + spec.radius, newY + spec.height, state.z + spec.radius, ids);
      let ceiling = Infinity;
      for (let k = 0;k < n; k++) {
        if (!world.boxAt(ids[k], box))
          continue;
        const bottom = box[1] - box[4];
        if (bottom >= feet - EPS && bottom < ceiling)
          ceiling = bottom;
      }
      if (newY + spec.height > ceiling) {
        state.y = ceiling - spec.height;
        state.vy = 0;
        goAir();
      } else {
        state.y = newY;
        goAir();
      }
    }
    moveAxis("x", state.vx * dt);
    moveAxis("z", state.vz * dt);
    if (state.grounded)
      coyote = spec.coyoteTime;
  }
  return {
    state,
    step(dt, input) {
      let budget = state.owed + dt;
      let ran = 0;
      while (budget >= spec.fixedDt - 0.000000001 && ran < 64) {
        substep(spec.fixedDt, input);
        budget -= spec.fixedDt;
        ran++;
      }
      state.owed = ran === 64 ? 0 : budget;
      state.stepped = ran;
    },
    teleport(x, y, z) {
      state.x = x;
      state.y = y;
      state.z = z;
      state.vx = 0;
      state.vy = 0;
      state.vz = 0;
      state.grounded = false;
      state.ground = null;
      coyote = 0;
      buffer = 0;
    }
  };
}
var EPS = 0.000001, CARRY_TOL = 0.1;

// packages/core/src/scale.ts
function createScaleGovernor(spec) {
  const levels = Math.max(2, Math.floor(spec.levels));
  const target = spec.targetMs;
  const alpha = spec.emaAlpha ?? 0.2;
  const downNeed = Math.max(1, spec.downNeed ?? 8);
  const upNeed = Math.max(1, spec.upNeed ?? 30);
  const downMargin = spec.downMargin ?? 0.15;
  const upMargin = spec.upMargin ?? 0.25;
  const cooldownS = spec.cooldown ?? 2;
  let level = Math.min(levels - 1, Math.max(0, Math.floor(spec.startLevel ?? levels - 1)));
  let ema = Number.NaN;
  let over = 0;
  let under = 0;
  let cooldownLeft = 0;
  let clock = 0;
  let lastDt = 1 / 60;
  const verdict = (changed) => ({
    level,
    changed,
    ema: Number.isFinite(ema) ? ema : target,
    overStreak: over,
    underStreak: under,
    cooldownLeft
  });
  return {
    spec,
    observe(frameSeconds) {
      if (!(frameSeconds > 0) || !Number.isFinite(frameSeconds))
        return verdict(false);
      lastDt = frameSeconds;
      clock += frameSeconds;
      if (cooldownLeft > 0)
        cooldownLeft = Math.max(0, cooldownLeft - frameSeconds);
      ema = Number.isFinite(ema) ? ema + (frameSeconds - ema) * alpha : frameSeconds;
      const raw = frameSeconds;
      if (raw > target * (1 + downMargin) && ema > target * (1 + downMargin)) {
        over++;
        under = 0;
      } else if (raw < target * (1 - upMargin) && ema < target * (1 - upMargin)) {
        under++;
        over = 0;
      } else {
        over = 0;
        under = 0;
      }
      if (cooldownLeft <= 0) {
        if (over >= downNeed && level > 0) {
          level--;
          over = 0;
          under = 0;
          cooldownLeft = cooldownS;
          return verdict(true);
        }
        if (under >= upNeed && level < levels - 1) {
          level++;
          under = 0;
          over = 0;
          cooldownLeft = cooldownS;
          return verdict(true);
        }
      }
      return verdict(false);
    },
    peek() {
      return verdict(false);
    },
    setLevel(next) {
      level = Math.min(levels - 1, Math.max(0, Math.floor(next)));
      over = 0;
      under = 0;
      cooldownLeft = cooldownS;
    }
  };
}

// packages/core/src/index.ts
var exports_src = {};
__export(exports_src, {
  writerView: () => writerView,
  unpackKeyLo: () => unpackKeyLo,
  unpackKeyHi: () => unpackKeyHi,
  toFloat32Array: () => toFloat32Array,
  tileForBudget: () => tileForBudget,
  tileBytes: () => tileBytes,
  textureFormatInfo: () => textureFormatInfo,
  textureFormatBytesPerPixel: () => textureFormatBytesPerPixel,
  streamTexture: () => streamTexture,
  sphereOutsideFrustum: () => sphereOutsideFrustum,
  sortBackToFront: () => sortBackToFront,
  softwareOccluder: () => softwareOccluder,
  simplex3: () => simplex3,
  signal: () => signal,
  serializeTape: () => serializeTape,
  selectResidentOps: () => selectResidentOps,
  selectLRUEvictions: () => selectLRUEvictions,
  schemaHash: () => schemaHash,
  schedule: () => schedule,
  reflectWgsl: () => reflectWgsl,
  reflectGlsl: () => reflectGlsl,
  recordView: () => recordView,
  rayBoxes: () => rayBoxes,
  projectBox: () => projectBox,
  pickSampleCount: () => pickSampleCount,
  parseTape: () => parseTape,
  packKey: () => packKey,
  normalizeTextureFormat: () => normalizeTextureFormat,
  nameHash: () => nameHash,
  layerPolicy: () => layerPolicy,
  hysteresisPolicy: () => hysteresisPolicy,
  hash01: () => hash01,
  hasSharedArrayBuffer: () => hasSharedArrayBuffer,
  halfBitsToFloat: () => halfBitsToFloat,
  half16ToFloat32: () => half16ToFloat32,
  glSampleCountLadder: () => glSampleCountLadder,
  frustumVerdicts: () => frustumVerdicts,
  frustumPlanes: () => frustumPlanes,
  floatToHalfBits: () => floatToHalfBits,
  float32ToHalf16: () => float32ToHalf16,
  flatCull: () => flatCull,
  feedStride: () => feedStride,
  feedFieldSize: () => feedFieldSize,
  estimateTextureBytes: () => estimateTextureBytes,
  effect: () => effect,
  detectTransport: () => detectTransport,
  derive: () => derive,
  decodeVerdict: () => decodeVerdict,
  decodeStreak: () => decodeStreak,
  decideRecovery: () => decideRecovery,
  createUploadScheduler: () => createUploadScheduler,
  createUploadQueue: () => createUploadQueue,
  createUniformSet: () => createUniformSet,
  createUniformArena: () => createUniformArena,
  createTransportHost: () => createTransportHost,
  createTransport: () => createTransport,
  createTransientPool: () => createTransientPool,
  createTfTier: () => createTfTier,
  createTapeWriter: () => createTapeWriter,
  createStore: () => createStore,
  createStatsCollector: () => createStatsCollector,
  createSsboTier: () => createSsboTier,
  createSharedRegistry: () => createSharedRegistry,
  createSegmentStore: () => createSegmentStore,
  createScaleGovernor: () => createScaleGovernor,
  createResourceJournal: () => createResourceJournal,
  createMsgFeedWriter: () => createMsgFeedWriter,
  createMsgFeedReader: () => createMsgFeedReader,
  createMarkSetFrom: () => createMarkSetFrom,
  createMarkSet: () => createMarkSet,
  createLossBudget: () => createLossBudget,
  createLiveCommand: () => createLiveCommand,
  createLayoutGuard: () => createLayoutGuard,
  createJournal: () => createJournal,
  createGpuScratch: () => createGpuScratch,
  createGpgpu: () => createGpgpu,
  createFrequencyArena: () => createFrequencyArena,
  createFrameGraph: () => createFrameGraph,
  createFeed: () => createFeed,
  createEpoch: () => createEpoch,
  createCharacter: () => createCharacter,
  createCaps: () => createCaps,
  countTiles: () => countTiles,
  clusterize: () => clusterize,
  classifySphere: () => classifySphere,
  classifyGpuError: () => classifyGpuError,
  classifyDeviceLost: () => classifyDeviceLost,
  chunkRect: () => chunkRect,
  cameraRay: () => cameraRay,
  buildOctreeRecords: () => buildOctreeRecords,
  buildOctree: () => buildOctree,
  buildFrameReRecording: () => buildFrameReRecording,
  buildFrame: () => buildFrame,
  buildBVHRecords: () => buildBVHRecords,
  buildBVH: () => buildBVH,
  bitonicPassSequence: () => bitonicPassSequence,
  bitonicPadCount: () => bitonicPadCount,
  batch: () => batch,
  attachTransport: () => attachTransport,
  attachSharedRegistry: () => attachSharedRegistry,
  attachFeed: () => attachFeed,
  adoptStore: () => adoptStore,
  aabbOutsideFrustum: () => aabbOutsideFrustum,
  aabbInsideFrustum: () => aabbInsideFrustum,
  WEBGPU_SAMPLE_COUNTS: () => WEBGPU_SAMPLE_COUNTS,
  TEXTURE_FORMATS: () => TEXTURE_FORMATS,
  SPHERE_OUTSIDE: () => SPHERE_OUTSIDE,
  SPHERE_INTERSECT: () => SPHERE_INTERSECT,
  SPHERE_INSIDE: () => SPHERE_INSIDE,
  SHARED_MAGIC: () => SHARED_MAGIC,
  RADIX_16BIT_MIN: () => RADIX_16BIT_MIN,
  PERM: () => PERM,
  OpCode: () => OpCode,
  LOSS_STORM_WINDOW_MS: () => LOSS_STORM_WINDOW_MS,
  LOSS_STORM_MAX: () => LOSS_STORM_MAX,
  HYST_STREAK_SCALE: () => HYST_STREAK_SCALE,
  GRAD3: () => GRAD3,
  GPU_BUFFER_USAGE: () => GPU_BUFFER_USAGE,
  FRUSTUM_PLANE_COUNT: () => FRUSTUM_PLANE_COUNT,
  BITONIC_SENTINEL: () => BITONIC_SENTINEL,
  BITONIC_PAD_KEY: () => BITONIC_PAD_KEY
});
var init_src = __esm(() => {
  init_signal();
  init_derive();
  init_batch();
  init_effect();
  init_epoch();
  init_transientPool();
  init_opcodes();
  init_liveCommand();
  init_arena();
  init_frequencyArena();
  init_textureUpload();
  init_sharedRegistry();
  init_transport();
  init_glslReflect();
  init_wgslReflect();
  init_resourceJournal();
  init_residency();
  init_caps();
  init_formats();
  init_samples();
  init_gpgpu();
  init_noise();
  init_spatial();
  init_culling();
  init_sort();
});

// packages/gl/src/autoBackend.ts
function shaderCoverage(spec) {
  const glsl = spec.shader.glsl;
  const wgsl = spec.shader.wgsl;
  return {
    id: spec.id,
    hasGlsl: !!glsl && !!glsl.vertex && !!glsl.fragment,
    hasWgsl: !!wgsl
  };
}
function coversBackend(backend, coverage) {
  if (backend === "webgpu")
    return coverage.every((c) => c.hasWgsl);
  return coverage.every((c) => c.hasGlsl);
}
function missingSpecs(backend, coverage) {
  const field = backend === "webgpu" ? "hasWgsl" : "hasGlsl";
  const want = backend === "webgpu" ? "WGSL" : "GLSL";
  return coverage.filter((c) => !c[field]).map((c) => `"${c.id ?? "<no id>"}" (no ${want})`);
}
function resolveBackend(input) {
  const order = input.order ?? ["webgpu", "webgl2"];
  const specs = input.specs ?? [];
  const coverage = specs.map(shaderCoverage);
  const hardware = input.hardware;
  const invalid = coverage.filter((c) => !c.hasGlsl && !c.hasWgsl);
  if (invalid.length > 0) {
    const names = invalid.map((c) => `"${c.id ?? "<no id>"}"`).join(", ");
    return decision(null, order, coverage, hardware, {
      webgpu: { available: hardware.webgpu, covers: false, rejected: `invalid spec: ${names}` },
      webgl2: { available: hardware.webgl2, covers: false, rejected: `invalid spec: ${names}` }
    }, `Invalid spec (neither GLSL nor WGSL): ${names}. Add at least one shader variant.`);
  }
  const verdicts = {
    webgpu: verdictFor("webgpu", hardware.webgpu, coversBackend("webgpu", coverage), coverage),
    webgl2: verdictFor("webgl2", hardware.webgl2, coversBackend("webgl2", coverage), coverage)
  };
  const candidates = order.filter((b) => verdicts[b].available && verdicts[b].covers);
  const chosen = candidates.length > 0 ? candidates[0] : null;
  return decision(chosen, order, coverage, hardware, verdicts, messageFor(chosen, order, verdicts, coverage));
}
function verdictFor(backend, available, covers, coverage) {
  if (!available && !covers) {
    return { available: false, covers, rejected: `no adapter and coverage failed: ${missingSpecs(backend, coverage).join(", ")}` };
  }
  if (!available) {
    return { available: false, covers, rejected: "no adapter" };
  }
  if (!covers) {
    return { available, covers: false, rejected: `spec has no variant for ${backend === "webgpu" ? "WGSL" : "GLSL"}: ${missingSpecs(backend, coverage).join(", ")}` };
  }
  return { available: true, covers: true };
}
function decision(chosen, order, coverage, hardware, verdicts, message) {
  return { chosen, message, verdicts, coverage, order };
}
function label(b) {
  return b === "webgpu" ? "WebGPU" : "WebGL2";
}
function messageFor(chosen, order, verdicts, coverage) {
  if (order.length === 1) {
    const only = order[0];
    if (chosen === null) {
      const v = verdicts[only];
      if (!v.available) {
        return `Forced ${label(only)} unavailable: ${v.rejected}. Soften order=${JSON.stringify(["webgpu", "webgl2"])} to allow fallback.`;
      }
      return `Forced ${label(only)} does not cover the specs: ${v.rejected}. Add ${only === "webgpu" ? "WGSL" : "GLSL"} to the specs.`;
    }
    return `Forced choice (order=${JSON.stringify(order)})`;
  }
  if (chosen !== null) {
    const forcedBy = coverage.filter((c) => chosen === "webgpu" ? !c.hasGlsl : !c.hasWgsl);
    if (forcedBy.length > 0) {
      const names = forcedBy.map((c) => `"${c.id ?? "<no id>"}"`).join(", ");
      const other = order.filter((b) => b !== chosen)[0];
      const otherRejected = verdicts[other]?.rejected ?? "none";
      const missingVariant = chosen === "webgpu" ? "GLSL" : "WGSL";
      return `Chosen ${label(chosen)} — available; specs without ${missingVariant}: ${names} — fallback candidate ${label(other)} rejected (${otherRejected})`;
    }
    return `Chosen ${label(chosen)} — available and covers all specs`;
  }
  const rejections = order.map((b) => `${label(b)}: ${verdicts[b].rejected ?? "unknown"}`).join("; ");
  return `Conflict — no backend from order=${JSON.stringify(order)} passed. Verdicts: ${rejections}`;
}

// packages/gl/src/webgl2Renderer.ts
init_src();
init_src();

// packages/webgl2/src/glslReflect.ts
var SIZE = {
  mat4: 16,
  vec4: 4,
  vec3: 3,
  vec2: 2,
  float: 1,
  int: 1,
  sampler2D: 1,
  sampler2DArray: 1
};
function reflectGlsl2(vertex, fragment) {
  const scannedAttributes = [...scanAttributes(vertex)].sort(byLocation);
  const pinned = resolveAttribLocations2(scannedAttributes);
  return {
    uniforms: [...scanUniforms(vertex), ...scanUniforms(fragment)],
    attributes: scannedAttributes.map((attr, i) => ({ ...attr, location: pinned[i] ?? attr.location })),
    samplers: [...scanUniforms(vertex), ...scanUniforms(fragment)].filter((u) => u.type === "sampler2D" || u.type === "sampler2DArray").map((u) => u.name)
  };
}
function scanUniforms(source) {
  const found = [];
  const re = /uniform\s+(mat4|vec4|vec3|vec2|float|int|sampler2D|sampler2DArray)\s+(\w+)\s*(?:\[\s*(\d+)\s*\])?\s*;/g;
  for (const match of source.matchAll(re)) {
    const type = match[1];
    const count = match[3] !== undefined ? Number(match[3]) : 1;
    found.push({ name: match[2], type, size: SIZE[type] * count });
  }
  return found;
}
function scanAttributes(source) {
  const found = [];
  source = source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  const re = /(?:layout\s*\(\s*location\s*=\s*(\d+)\s*\)\s*)?\b(?:in|attribute)\s+(vec4|vec3|vec2|float)\s+(\w+)\s*;/g;
  for (const match of source.matchAll(re)) {
    found.push({ name: match[3], location: match[1] !== undefined ? Number(match[1]) : -1, size: vecSize(match[2]) });
  }
  return found;
}
function resolveAttribLocations2(attributes) {
  const resolved = attributes.map((a) => a.location);
  const taken = new Set;
  for (const l of resolved)
    if (l >= 0)
      taken.add(l);
  let next = 0;
  for (let i = 0;i < resolved.length; i++) {
    if ((resolved[i] ?? -1) >= 0)
      continue;
    while (taken.has(next))
      next++;
    resolved[i] = next;
    taken.add(next);
  }
  return resolved;
}
function vecSize(type) {
  if (type === "vec4")
    return 4;
  if (type === "vec3")
    return 3;
  if (type === "vec2")
    return 2;
  return 1;
}
function byLocation(a, b) {
  return a.location - b.location;
}
// packages/webgl2/src/command.ts
init_src();
function createCompileContext(arena, mode = "codegen", drawRing = 1) {
  return { arena, commands: [], mode, programs: new Map, drawRing: Math.max(1, Math.floor(drawRing)) };
}
function compileDrawSpec(spec, ctx) {
  const reflection = reflectCached(spec, ctx);
  const fields = reflection.uniforms.filter((u) => u.type !== "sampler2D" && u.type !== "sampler2DArray").map(toField);
  const samplers = bindSamplers(reflection, spec);
  const state = readState(spec);
  const attributes = reflection.attributes.map((attr) => ({
    location: attr.location,
    size: spec.attributes?.[attr.name]?.size ?? attr.size,
    data: spec.attributes?.[attr.name]?.data ?? empty(attr.size),
    stride: spec.attributes?.[attr.name]?.stride,
    offset: spec.attributes?.[attr.name]?.offset,
    bufferId: spec.attributes?.[attr.name]?.bufferId,
    instance: spec.attributes?.[attr.name]?.instance ?? spec.attributes?.[attr.name]?.step === "instance"
  }));
  const id = ctx.commands.length;
  const bindings = fields.map((field) => ({
    name: field.name,
    type: field.type,
    slot: { offset: field.slots[0].base * 4, size: field.slots[0].size * 4 }
  }));
  function toField(info) {
    const slots = [];
    for (let i = 0;i < ctx.drawRing; i++)
      slots.push(ctx.arena.alloc(info.size));
    const declared = spec.uniforms?.[info.name];
    const kind = declared === undefined ? "none" : typeof declared === "function" ? "fn" : typeof declared === "object" && declared !== null && ("peek" in declared) ? "signal" : "static";
    const kindCode = kind === "fn" ? 0 : kind === "signal" ? 1 : kind === "static" ? 2 : 3;
    const stableNames = spec.stableUniforms;
    const frozenNames = spec.frozenUniforms;
    const stable = stableNames?.includes(info.name) === true;
    const frozen = frozenNames?.includes(info.name) === true;
    return { name: info.name, type: info.type, slots, slot0: slots[0], declared, kind, kindCode, stable, frozen, lastRefs: new Array(ctx.drawRing) };
  }
  let recordCursor = 0;
  const countStatic = typeof spec.count === "number" ? spec.count : null;
  const instancesStatic = typeof spec.instances === "number" ? spec.instances : null;
  function recordSingleRing(props, frameCtx, writer) {
    const arena = ctx.arena;
    for (let fi = 0;fi < fields.length; fi++) {
      const field = fields[fi];
      let value;
      switch (field.kindCode) {
        case 0:
          value = field.declared(props, frameCtx);
          break;
        case 1:
          value = field.declared.peek();
          break;
        case 2:
          value = field.declared;
          break;
        default:
          continue;
      }
      if (value !== undefined) {
        if (field.stable || field.frozen) {
          const last = field.lastRefs[0];
          if (field.frozen ? last !== undefined : last === value)
            continue;
          if (value instanceof Float32Array)
            arena.writeF32(field.slot0, value);
          else
            arena.write(field.slot0, value);
          field.lastRefs[0] = value;
        } else if (value instanceof Float32Array)
          arena.writeF32(field.slot0, value);
        else
          arena.write(field.slot0, value);
      }
    }
    const count = countStatic !== null ? countStatic : resolveNumber(spec.count, props, frameCtx);
    const instances = instancesStatic !== null ? instancesStatic : spec.instances === undefined ? 1 : resolveNumber(spec.instances, props, frameCtx);
    writer.emit(OpCode.Draw, id, 0, count, instances);
  }
  function recordRing(props, frameCtx, writer) {
    const arena = ctx.arena;
    const ringIndex = recordCursor % ctx.drawRing;
    recordCursor = recordCursor + 1;
    for (let fi = 0;fi < fields.length; fi++) {
      const field = fields[fi];
      let value;
      switch (field.kindCode) {
        case 0:
          value = field.declared(props, frameCtx);
          break;
        case 1:
          value = field.declared.peek();
          break;
        case 2:
          value = field.declared;
          break;
        default:
          continue;
      }
      if (value !== undefined) {
        if (field.stable || field.frozen) {
          const last = field.lastRefs[ringIndex];
          if (field.frozen ? last !== undefined : last === value)
            continue;
          if (value instanceof Float32Array)
            arena.writeF32(field.slots[ringIndex], value);
          else
            arena.write(field.slots[ringIndex], value);
          field.lastRefs[ringIndex] = value;
        } else if (value instanceof Float32Array)
          arena.writeF32(field.slots[ringIndex], value);
        else
          arena.write(field.slots[ringIndex], value);
      }
    }
    const count = countStatic !== null ? countStatic : resolveNumber(spec.count, props, frameCtx);
    const instances = instancesStatic !== null ? instancesStatic : spec.instances === undefined ? 1 : resolveNumber(spec.instances, props, frameCtx);
    writer.emit(OpCode.Draw, id, ringIndex, count, instances);
  }
  const command = {
    id,
    record: ctx.drawRing === 1 ? recordSingleRing : recordRing,
    bindings
  };
  const rich = command;
  rich.state = state;
  rich.fields = fields;
  rich.samplers = samplers;
  rich.attributes = attributes;
  rich.glsl = spec.shader.glsl;
  rich.indices = spec.indices;
  ctx.commands.push(command);
  return command;
}
function bindSamplers(reflection, spec) {
  const bound = [];
  let unit = 0;
  for (const name of reflection.samplers) {
    const handle = spec.textures?.[name];
    if (handle === undefined)
      continue;
    bound.push({ name, unit: unit++, textureId: handle.textureId });
  }
  return bound;
}
function readState(spec) {
  const depth2 = spec.pipeline?.depth;
  const raster = spec.pipeline?.raster;
  const blend = spec.pipeline?.blend;
  const depthOff = depth2 === false;
  const b = blend === undefined || blend === false ? null : blend;
  return {
    depthTest: depthOff ? "always" : depth2?.test ?? "less",
    depthWrite: depthOff ? false : depth2?.write ?? true,
    cull: raster?.cull ?? "none",
    frontFace: raster?.frontFace === "cw" ? "cw" : "ccw",
    blend: b === null ? null : { src: b.src, dst: b.dst, equation: b.equation ?? "add" },
    depthKey: `${depthOff ? "always" : depth2?.test ?? "less"}/${depthOff ? false : depth2?.write ?? true}`,
    blendKey: b === null ? "off" : `${b.src}/${b.dst}/${b.equation ?? "add"}`
  };
}
function resolve(declared, props, frameCtx) {
  if (declared === undefined)
    return;
  if (typeof declared === "function")
    return declared(props, frameCtx);
  if (typeof declared === "object" && declared !== null && "peek" in declared) {
    return declared.peek();
  }
  return declared;
}
function resolveNumber(declared, props, frameCtx) {
  const value = resolve(declared, props, frameCtx);
  return typeof value === "number" ? value : 0;
}
function reflectCached(spec, ctx) {
  const key = `${spec.shader.glsl.vertex}\x00${spec.shader.glsl.fragment}`;
  const known = ctx.programs.get(key);
  if (known !== undefined)
    return known;
  const reflection = reflectGlsl2(spec.shader.glsl.vertex, spec.shader.glsl.fragment);
  ctx.programs.set(key, reflection);
  return reflection;
}
function empty(size) {
  return new Float32Array(size);
}
// packages/webgl2/src/executor.ts
var DEFAULT_CLEAR = { color: [0.07, 0.08, 0.11, 1], depth: 1 };
function createExecutor(options) {
  const gl = options.gl;
  const arena = options.arena;
  const commands = options.commands;
  const clears = options.clears;
  let lastProgram = -1;
  let samplerProgram = -1;
  const samplerAsserted = new Array(32).fill(false);
  const samplerTex = new Array(64).fill(-1);
  let seenCommandCount = 0;
  let lastDepthTest = "";
  let lastCull = "";
  let lastFrontFace = "";
  let lastBlend = "";
  const multiDrawFn = typeof gl.multiDrawArraysInstanced === "function" ? gl.multiDrawArraysInstanced.bind(gl) : undefined;
  const multiDraw = (options.multiDraw ?? true) && multiDrawFn !== undefined;
  const multiDrawElemsFn = typeof gl.multiDrawElementsInstanced === "function" ? gl.multiDrawElementsInstanced.bind(gl) : undefined;
  const MAX_BATCH = 512;
  const batchFirsts = new Int32Array(MAX_BATCH);
  const batchCounts = new Int32Array(MAX_BATCH);
  const batchInstances = new Int32Array(MAX_BATCH);
  let batchCommand;
  let batchLen = 0;
  let batchRing = 0;
  const batchElemsCounts = new Int32Array(MAX_BATCH);
  const batchElemsInstances = new Int32Array(MAX_BATCH);
  const batchElemsOffsets = new Int32Array(MAX_BATCH);
  let batchElemsCommand;
  let batchElemsLen = 0;
  let batchElemsTwoByte = false;
  let batchElemsRing = 0;
  function flushBatch() {
    if (batchLen === 0) {
      batchCommand = undefined;
      return;
    }
    if (batchLen === 1) {
      gl.drawArrays("triangles", batchFirsts[0], batchCounts[0], batchInstances[0]);
    } else {
      multiDrawFn?.("triangles", batchFirsts, batchCounts, batchInstances, batchLen);
    }
    batchLen = 0;
    batchCommand = undefined;
  }
  function flushBatchElems() {
    if (batchElemsLen === 0) {
      batchElemsCommand = undefined;
      return;
    }
    const command = batchElemsCommand;
    const elementId = command?.elementId;
    if (batchElemsLen === 1 || elementId === undefined) {
      if (elementId !== undefined) {
        gl.drawElements(elementId, batchElemsCounts[0], batchElemsInstances[0], batchElemsTwoByte);
      }
    } else {
      multiDrawElemsFn?.("triangles", elementId, batchElemsCounts, batchElemsInstances, batchElemsOffsets, batchElemsLen, batchElemsTwoByte);
    }
    batchElemsLen = 0;
    batchElemsCommand = undefined;
  }
  function run(view) {
    if (commands.length !== seenCommandCount) {
      for (let ci = 0;ci < commands.length; ci++)
        submitProgram(commands[ci]);
      seenCommandCount = commands.length;
    }
    for (let at = 0;at < view.count; at++) {
      const op = view.op[at];
      if (op === 2) {
        const command = commands[view.a[at]];
        const nextAt = at + 1;
        const nextIsSame = nextAt < view.count && view.op[nextAt] === 2 && commands[view.a[nextAt]] === command && view.b[nextAt] === view.b[at];
        drawCommand(command, view.c[at], view.d[at], view.b[at], nextIsSame);
      } else {
        flushBatchElems();
        flushBatch();
        if (op === 1)
          beginPass();
        else if (op === 4)
          gl.bindTarget(view.a[at], view.b[at] === 1);
      }
    }
    flushBatchElems();
    flushBatch();
  }
  function beginPass() {
    gl.bindTarget(0, false);
    const clear = clears[0] ?? DEFAULT_CLEAR;
    gl.clear(clear.color, clear.depth);
    lastProgram = -1;
    lastDepthTest = "";
    lastCull = "";
    lastFrontFace = "";
    lastBlend = "";
  }
  const programCache = new Map;
  function sharedProgram(vertex, fragment) {
    const key = vertex.length + ":" + vertex + fragment;
    let id = programCache.get(key);
    if (id === undefined) {
      id = gl.createProgram(vertex, fragment);
      programCache.set(key, id);
    }
    return id;
  }
  function drawCommand(command, count, instances, ringIndex = 0, nextIsSame = true) {
    if (command === undefined)
      return;
    const rich = command;
    const indexed = rich.indices !== undefined;
    let batched = false;
    if (multiDraw && count > 0 && instances > 0) {
      if (!indexed) {
        if (command === batchCommand && ringIndex === batchRing && batchLen < MAX_BATCH) {
          batchCounts[batchLen] = count;
          batchInstances[batchLen] = instances;
          batchLen++;
          return;
        }
        flushBatchElems();
        flushBatch();
        if (nextIsSame) {
          batchCommand = command;
          batchRing = ringIndex;
          batchCounts[0] = count;
          batchInstances[0] = instances;
          batchLen = 1;
          batched = true;
        }
      } else if (multiDrawElemsFn !== undefined && rich.indices !== undefined) {
        if (command === batchElemsCommand && ringIndex === batchElemsRing && batchElemsLen < MAX_BATCH) {
          batchElemsCounts[batchElemsLen] = count;
          batchElemsInstances[batchElemsLen] = instances;
          batchElemsLen++;
          return;
        }
        flushBatch();
        flushBatchElems();
        if (nextIsSame) {
          batchElemsCommand = command;
          batchElemsRing = ringIndex;
          batchElemsCounts[0] = count;
          batchElemsInstances[0] = instances;
          batchElemsLen = 1;
          batchElemsTwoByte = rich.indices.data instanceof Uint16Array;
          batched = true;
        }
      } else {
        flushBatchElems();
        flushBatch();
      }
    } else {
      flushBatchElems();
      flushBatch();
    }
    const richPrologue = rich;
    ensureProgram(richPrologue);
    if (richPrologue.programId !== lastProgram) {
      gl.useProgram(richPrologue.programId);
      lastProgram = richPrologue.programId;
    }
    applyState(richPrologue);
    uploadUniforms(richPrologue, ringIndex);
    if (richPrologue.samplers.length > 0) {
      if (richPrologue.programId !== samplerProgram) {
        samplerProgram = richPrologue.programId;
        samplerAsserted.fill(false);
      }
      for (let s = 0;s < richPrologue.samplers.length; s++) {
        const sampler = richPrologue.samplers[s];
        if (samplerTex[sampler.unit] !== sampler.textureId) {
          gl.bindTexture(sampler.textureId, sampler.unit);
          samplerTex[sampler.unit] = sampler.textureId;
        }
        if (sampler.unit < 32 && !samplerAsserted[sampler.unit]) {
          gl.setUniform1i(richPrologue.programId, sampler.name, sampler.unit);
          samplerAsserted[sampler.unit] = true;
        } else if (sampler.unit >= 32) {
          gl.setUniform1i(richPrologue.programId, sampler.name, sampler.unit);
        }
      }
    }
    for (let a = 0;a < richPrologue.attributes.length; a++) {
      const attribute = richPrologue.attributes[a];
      const divisor = attribute.instance === true ? 1 : 0;
      if (attribute.bufferId !== undefined) {
        gl.bindVertexBuffer(attribute.bufferId, attribute.location, attribute.size, attribute.stride, attribute.offset, divisor);
      } else {
        gl.bindVertexBuffer(richPrologue.bufferIds[a], attribute.location, attribute.size, undefined, undefined, divisor);
      }
    }
    const indices = rich.indices;
    if (indices !== undefined) {
      if (rich.elementId === undefined) {
        rich.elementId = gl.createElementBuffer(indices.data);
      }
      if (!batched)
        gl.drawElements(rich.elementId, count, instances, indices.data instanceof Uint16Array);
      return;
    }
    if (!batched)
      gl.drawArrays("triangles", 0, count, instances);
  }
  function ensureProgram(command) {
    const rich = command;
    if (rich.programId === undefined) {
      rich.programId = sharedProgram(rich.glsl.vertex, rich.glsl.fragment);
    }
    if (rich.bufferIds === undefined) {
      rich.bufferIds = rich.attributes.map((attribute) => attribute.bufferId !== undefined ? -1 : gl.createBuffer(attribute.data));
    }
  }
  function submitProgram(command) {
    if (command === undefined)
      return;
    const rich = command;
    if (rich.programId === undefined && rich.glsl !== undefined) {
      rich.programId = sharedProgram(rich.glsl.vertex, rich.glsl.fragment);
    }
  }
  function applyState(command) {
    const state = command.state;
    if (state.depthKey !== lastDepthTest) {
      gl.setDepthMode(state.depthTest, state.depthWrite);
      lastDepthTest = state.depthKey;
    }
    if (state.cull !== lastCull) {
      gl.setCull(state.cull);
      lastCull = state.cull;
    }
    if (state.frontFace !== lastFrontFace) {
      gl.setFrontFace(state.frontFace);
      lastFrontFace = state.frontFace;
    }
    if (state.blendKey !== lastBlend) {
      gl.setBlend(state.blend === null ? null : state.blend.src, state.blend === null ? null : state.blend.dst, state.blend === null ? undefined : state.blend.equation);
      lastBlend = state.blendKey;
    }
  }
  function uploadUniforms(command, ringIndex = 0) {
    const rich = command;
    for (let f = 0;f < rich.fields.length; f++) {
      const field = rich.fields[f];
      const slot = ringIndex === 0 ? field.slot0 : field.slots[ringIndex];
      if (!slot.dirty)
        continue;
      let view;
      if (ringIndex === 0) {
        view = field.view0;
        if (view === undefined)
          view = field.view0 = arena.buffer.subarray(slot.base, slot.base + slot.size);
      } else {
        if (field.views === undefined)
          field.views = new Array(field.slots.length);
        view = field.views[ringIndex];
        if (view === undefined)
          view = field.views[ringIndex] = arena.buffer.subarray(slot.base, slot.base + slot.size);
      }
      if (field.upload === undefined)
        field.upload = makeUploader(field.type);
      field.upload(rich.programId, field.name, view);
      slot.dirty = false;
    }
  }
  function makeUploader(type) {
    if (type === "mat4")
      return (pid, name, v) => gl.setUniformMatrix4(pid, name, v);
    if (type === "vec4")
      return (pid, name, v) => gl.setUniform4fv(pid, name, v);
    if (type === "vec3")
      return (pid, name, v) => gl.setUniform3fv(pid, name, v);
    if (type === "vec2")
      return (pid, name, v) => gl.setUniform2fv(pid, name, v);
    return (pid, name, v) => gl.setUniform1f(pid, name, v[0]);
  }
  function invalidate() {
    programCache.clear();
    samplerProgram = -1;
    samplerTex.fill(-1);
    samplerAsserted.fill(false);
    seenCommandCount = 0;
    for (const command of commands) {
      if (command === undefined)
        continue;
      const rich = command;
      rich.programId = undefined;
      rich.bufferIds = undefined;
      rich.elementId = undefined;
      for (let f = 0;f < rich.fields.length; f++) {
        const slots = rich.fields[f].slots;
        for (let s = 0;s < slots.length; s++)
          slots[s].dirty = true;
      }
    }
    batchLen = 0;
    batchCommand = undefined;
    batchElemsLen = 0;
    batchElemsCommand = undefined;
  }
  return { run, invalidate };
}
// packages/webgl2/src/realGL.ts
init_src();
var ENUM = {
  RGBA8: 32856,
  RGBA16F: 34842,
  RGBA32F: 34836,
  R32F: 33326,
  DEPTH_COMPONENT32F: 36012,
  DEPTH_COMPONENT: 6402,
  RED: 6403,
  RGBA: 6408,
  UNSIGNED_BYTE: 5121,
  HALF_FLOAT: 5131,
  FLOAT: 5126,
  NEAREST: 9728,
  LINEAR: 9729,
  NEAREST_MIPMAP_NEAREST: 9984,
  LINEAR_MIPMAP_LINEAR: 9987
};
function formatInfo(format) {
  switch (format) {
    case "rgba16f":
      return { internalFormat: ENUM.RGBA16F, uploadFormat: ENUM.RGBA, uploadType: ENUM.HALF_FLOAT };
    case "rgba32f":
      return { internalFormat: ENUM.RGBA32F, uploadFormat: ENUM.RGBA, uploadType: ENUM.FLOAT };
    case "r32f":
      return { internalFormat: ENUM.R32F, uploadFormat: ENUM.RED, uploadType: ENUM.FLOAT };
    case "depth32f":
      return { internalFormat: ENUM.DEPTH_COMPONENT32F, uploadFormat: ENUM.DEPTH_COMPONENT, uploadType: ENUM.FLOAT };
    default:
      return { internalFormat: ENUM.RGBA8, uploadFormat: ENUM.RGBA, uploadType: ENUM.UNSIGNED_BYTE };
  }
}
var TF_NONCE_SEED = `${Date.now().toString(36)}.${Math.random().toString(36).slice(2, 8)}`;
var tfNonceCounter = 0;
function tfNoncedVertexSource(vertex) {
  const source = vertex.endsWith(`
`) ? vertex : `${vertex}
`;
  return `${source}// rune tf-link ${TF_NONCE_SEED}#${++tfNonceCounter}
`;
}
function createRealGL(gl, onViewportHeal) {
  const programs = new Map;
  const buffers = new Map;
  const textures = new Map;
  const targets = new Map;
  const textureMeta = new Map;
  const textureViews = new Map;
  let nextTextureViewId = 1e6;
  let anisoExt = null;
  try {
    anisoExt = gl.getExtension?.("EXT_texture_filter_anisotropic") ?? null;
  } catch {
    anisoExt = null;
  }
  let anisoMax = 1;
  if (anisoExt !== null) {
    try {
      anisoMax = gl.getParameter(anisoExt.MAX_TEXTURE_MAX_ANISOTROPY_EXT) || 1;
    } catch {
      anisoMax = 1;
    }
  }
  let maxSamples = 4;
  try {
    maxSamples = Math.max(1, gl.getParameter(gl.MAX_SAMPLES) || 4);
  } catch {
    maxSamples = 4;
  }
  let parallelCompileExt = null;
  try {
    parallelCompileExt = gl.getExtension?.("KHR_parallel_shader_compile") ?? null;
  } catch {
    parallelCompileExt = null;
  }
  let multiDrawExt = null;
  try {
    multiDrawExt = gl.getExtension?.("WEBGL_multi_draw") ?? null;
  } catch {
    multiDrawExt = null;
  }
  const multiDrawElementsExtFn = multiDrawExt !== null && typeof multiDrawExt.multiDrawElementsInstancedWEBGL === "function" ? multiDrawExt.multiDrawElementsInstancedWEBGL.bind(multiDrawExt) : undefined;
  let nextProgram = 1;
  const defaultAttribBindings = new Map;
  let passVaoActive = false;
  let nextBuffer = 1;
  let nextTexture = 1;
  let nextTarget = 1;
  let currentProgram = null;
  let currentProgramId = -1;
  let currentTarget = 0;
  let canvasWidth = 1;
  let canvasHeight = 1;
  const unitTextures = new Map;
  const unitBindCache = new Map;
  function invalidateUnitBinds() {
    unitBindCache.clear();
  }
  let uploadUnit = 7;
  try {
    const probed = gl.getParameter?.(gl.MAX_TEXTURE_IMAGE_UNITS ?? 34930);
    if (typeof probed === "number" && Number.isFinite(probed) && probed >= 1) {
      uploadUnit = Math.min(31, Math.max(0, Math.floor(probed) - 1));
    }
  } catch {}
  let unpackAlignmentMirror = 0;
  const vertexBindMemo = new Map;
  function invalidateVertexBinds() {
    vertexBindMemo.clear();
  }
  const samplerUnits = new Map;
  let floatLinearExt = false;
  try {
    floatLinearExt = gl.getExtension?.("OES_texture_float_linear") != null;
  } catch {
    floatLinearExt = false;
  }
  function magFilter(format) {
    if (format === "r32f" || format === "depth32f")
      return ENUM.NEAREST;
    return format === "rgba32f" && !floatLinearExt ? ENUM.NEAREST : ENUM.LINEAR;
  }
  function minFilter(format, mipLevels) {
    if (format === "r32f" || format === "depth32f")
      return mipLevels > 1 ? ENUM.NEAREST_MIPMAP_NEAREST : ENUM.NEAREST;
    const linear = !(format === "rgba32f" && !floatLinearExt);
    if (mipLevels > 1)
      return linear ? ENUM.LINEAR_MIPMAP_LINEAR : ENUM.NEAREST_MIPMAP_NEAREST;
    return linear ? ENUM.LINEAR : ENUM.NEAREST;
  }
  function uploadPair(textureId, explicit) {
    const meta = textureMeta.get(textureId);
    const fi = meta !== undefined ? formatInfo(meta.format) : formatInfo("rgba8");
    return {
      format: explicit?.format ?? fi.uploadFormat,
      type: explicit?.type ?? fi.uploadType
    };
  }
  const pendingLinks = new Set;
  function createProgram(vertex, fragment) {
    const program = gl.createProgram();
    gl.attachShader(program, compile(gl.VERTEX_SHADER, vertex));
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, fragment));
    for (const attr of reflectGlsl2(vertex, fragment).attributes) {
      gl.bindAttribLocation(program, attr.location, attr.name);
    }
    gl.linkProgram(program);
    const record = {
      program,
      uniforms: new Map,
      label: "program",
      linkPending: false,
      linkError: null
    };
    finishLinkSubmission(program, record);
    const id = nextProgram++;
    programs.set(id, record);
    return id;
  }
  function finishLinkSubmission(program, record) {
    if (parallelCompileExt !== null) {
      record.linkPending = true;
      pendingLinks.add(record);
      return;
    }
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(`rune: ${record.label} linking: ${gl.getProgramInfoLog(program)}`);
    }
  }
  function compile(type, source) {
    const shader = gl.createShader(type);
    if (shader === null)
      throw new Error("rune: createShader returned null");
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (parallelCompileExt === null) {
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        const log = gl.getShaderInfoLog(shader);
        gl.deleteShader(shader);
        throw new Error(`rune: shader compilation: ${log}`);
      }
      return shader;
    }
    return shader;
  }
  function resolveProgramLink(programId) {
    const record = programs.get(programId);
    if (record === undefined)
      return;
    if (!record.linkPending) {
      if (record.linkError !== null)
        throw new Error(record.linkError);
      return;
    }
    const completionStatus = parallelCompileExt !== null ? parallelCompileExt.COMPLETION_STATUS_KHR : 37297;
    const deadline = Date.now() + 30000;
    for (;; ) {
      for (const pending2 of pendingLinks) {
        let complete;
        try {
          complete = gl.getProgramParameter(pending2.program, completionStatus);
        } catch {
          complete = true;
        }
        if (complete === true || complete === 1) {
          pendingLinks.delete(pending2);
          pending2.linkPending = false;
          if (!gl.getProgramParameter(pending2.program, gl.LINK_STATUS)) {
            pending2.linkError = `rune: ${pending2.label} linking: ${gl.getProgramInfoLog(pending2.program)}`;
          }
        }
      }
      if (!record.linkPending)
        break;
      if (Date.now() > deadline) {
        for (const pending2 of pendingLinks) {
          pending2.linkPending = false;
          pending2.linkError = "rune: program link did not complete within 30s (KHR_parallel_shader_compile) — the driver appears wedged";
        }
        pendingLinks.clear();
        break;
      }
      const lost = gl.isContextLost?.() ?? false;
      if (lost) {
        for (const pending2 of pendingLinks) {
          pending2.linkPending = false;
          pending2.linkError = "rune: WebGL context lost while a program link was in flight";
        }
        pendingLinks.clear();
        break;
      }
    }
    if (record.linkError !== null)
      throw new Error(record.linkError);
  }
  function useProgram(programId) {
    if (programId === currentProgramId)
      return;
    const record = programs.get(programId);
    if (record === undefined || record.program === currentProgram)
      return;
    resolveProgramLink(programId);
    currentProgram = record.program;
    currentProgramId = programId;
    gl.useProgram(record.program);
  }
  function location(programId, name) {
    const record = programs.get(programId);
    if (record === undefined)
      return null;
    resolveProgramLink(programId);
    const cached = record.uniforms.get(name);
    if (cached !== undefined)
      return cached;
    let loc = gl.getUniformLocation(record.program, name);
    if (loc === null && !name.includes("[")) {
      loc = gl.getUniformLocation(record.program, `${name}[0]`);
    }
    record.uniforms.set(name, loc);
    return loc;
  }
  function createBuffer(data, usage = "static") {
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, usage === "dynamic" ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    const id = nextBuffer++;
    buffers.set(id, buffer);
    return id;
  }
  function bindVertexBuffer(bufferId, location2, size, stride, byteOffset, divisor, type) {
    const strideVal = stride ?? 0;
    const offsetVal = byteOffset ?? 0;
    const divisorVal = divisor ?? 0;
    const typeVal = type === "short" ? gl.SHORT : type === "byte" ? gl.BYTE : gl.FLOAT;
    const normalized = type !== undefined && type !== "float";
    const buffer = buffers.get(bufferId);
    if (!passVaoActive && buffer !== undefined) {
      const memo = vertexBindMemo.get(location2);
      if (memo !== undefined && memo.bufferId === bufferId && memo.size === size && memo.stride === strideVal && memo.offset === offsetVal && memo.divisor === divisorVal && memo.type === (type ?? "float")) {
        return;
      }
      vertexBindMemo.set(location2, { bufferId, size, stride: strideVal, offset: offsetVal, divisor: divisorVal, type: type ?? "float" });
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer ?? null);
    gl.enableVertexAttribArray(location2);
    if (!passVaoActive)
      defaultAttribBindings.set(location2, bufferId);
    gl.vertexAttribPointer(location2, size, typeVal, normalized, strideVal, offsetVal);
    gl.vertexAttribDivisor(location2, divisorVal);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }
  function updateBuffer(bufferId, data, byteOffset = 0) {
    gl.bindBuffer(gl.ARRAY_BUFFER, buffers.get(bufferId) ?? null);
    gl.bufferSubData(gl.ARRAY_BUFFER, byteOffset, data);
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
  }
  function readBuffer(bufferId, dst) {
    const buffer = buffers.get(bufferId);
    if (buffer === undefined)
      return false;
    gl.bindBuffer(gl.COPY_READ_BUFFER, buffer);
    try {
      gl.getBufferSubData(gl.COPY_READ_BUFFER, 0, dst);
    } catch {
      gl.bindBuffer(gl.COPY_READ_BUFFER, null);
      return false;
    }
    gl.bindBuffer(gl.COPY_READ_BUFFER, null);
    return true;
  }
  function setUniformMatrix4(programId, name, values) {
    useProgram(programId);
    const loc = location(programId, name);
    if (loc !== null)
      gl.uniformMatrix4fv(loc, false, values);
  }
  function setUniform4fv(programId, name, values) {
    useProgram(programId);
    const loc = location(programId, name);
    if (loc !== null)
      gl.uniform4fv(loc, values);
  }
  function setUniform3fv(programId, name, values) {
    useProgram(programId);
    const loc = location(programId, name);
    if (loc !== null)
      gl.uniform3fv(loc, values);
  }
  function setUniform2fv(programId, name, values) {
    useProgram(programId);
    const loc = location(programId, name);
    if (loc !== null)
      gl.uniform2fv(loc, values);
  }
  function setUniform1f(programId, name, value) {
    useProgram(programId);
    const loc = location(programId, name);
    if (loc !== null)
      gl.uniform1f(loc, value);
  }
  function setUniform1i(programId, name, value) {
    let perProgram = samplerUnits.get(programId);
    if (perProgram !== undefined && perProgram.get(name) === value)
      return;
    useProgram(programId);
    const loc = location(programId, name);
    if (loc !== null)
      gl.uniform1i(loc, value);
    if (perProgram === undefined) {
      perProgram = new Map;
      samplerUnits.set(programId, perProgram);
    }
    perProgram.set(name, value);
  }
  function createTexture(width, height, options) {
    const texture = gl.createTexture();
    invalidateUnitBinds();
    const layers = options?.layers ?? 0;
    const isArray = layers > 0;
    const T = isArray ? gl.TEXTURE_2D_ARRAY : gl.TEXTURE_2D;
    gl.bindTexture(T, texture);
    const mipLevels = options?.mipLevels ?? 1;
    const format = options?.format ?? "rgba8";
    const fi = formatInfo(format);
    if (isArray) {
      gl.texStorage3D(T, mipLevels, fi.internalFormat, width, height, layers);
      gl.texParameteri(T, gl.TEXTURE_MIN_FILTER, minFilter(format, mipLevels));
      gl.texParameteri(T, gl.TEXTURE_MAG_FILTER, magFilter(format));
      gl.texParameteri(T, gl.TEXTURE_MAX_LEVEL, 0);
    } else if (mipLevels > 1) {
      gl.texStorage2D(gl.TEXTURE_2D, mipLevels, fi.internalFormat, width, height);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, minFilter(format, mipLevels));
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, magFilter(format));
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, 0);
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, fi.internalFormat, width, height, 0, fi.uploadFormat, fi.uploadType, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, minFilter(format, mipLevels));
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, magFilter(format));
    }
    const wrapMode = options?.wrap === "repeat" ? gl.REPEAT : gl.CLAMP_TO_EDGE;
    gl.texParameteri(T, gl.TEXTURE_WRAP_S, wrapMode);
    gl.texParameteri(T, gl.TEXTURE_WRAP_T, wrapMode);
    let appliedAniso = 1;
    if (mipLevels > 1 && anisoExt !== null && !isArray) {
      const requested = options?.maxAnisotropy ?? anisoMax;
      const clamped = Math.max(1, Math.min(requested, anisoMax));
      gl.texParameterf(gl.TEXTURE_2D, anisoExt.TEXTURE_MAX_ANISOTROPY_EXT, clamped);
      appliedAniso = clamped;
    }
    const id = nextTexture++;
    textures.set(id, texture);
    textureMeta.set(id, { width, height, mipLevels, maxLoadedLevel: 0, maxAnisotropy: appliedAniso, format, ...isArray ? { layers } : {} });
    return id;
  }
  function textureInfo(textureId) {
    const meta = textureMeta.get(textureId);
    if (meta === undefined)
      throw new Error(`rune: textureInfo — texture ${textureId} not found`);
    return { width: meta.width, height: meta.height, format: meta.format, layers: meta.layers ?? 0 };
  }
  function refuseArrayUpload(textureId, fn) {
    const meta = textureMeta.get(textureId);
    if (meta?.layers !== undefined) {
      throw new Error(`rune: ${fn} — texture ${textureId} is a ${meta.layers}-layer array texture; the 2D upload family does not reach it (texSubImage3D is a future axis)`);
    }
  }
  function texSubImage2D(textureId, x, y, width, height, bytes) {
    refuseArrayUpload(textureId, "texSubImage2D");
    invalidateUnitBinds();
    gl.bindTexture(gl.TEXTURE_2D, textures.get(textureId) ?? null);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    unpackAlignmentMirror = 1;
    const pair = uploadPair(textureId);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, width, height, pair.format, pair.type, bytes);
  }
  function texImage2DFromSource(textureId, source, options) {
    refuseArrayUpload(textureId, "texImage2DFromSource");
    invalidateUnitBinds();
    gl.bindTexture(gl.TEXTURE_2D, textures.get(textureId) ?? null);
    const flipY = options?.flipY ?? false;
    if (flipY)
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    const meta = textureMeta.get(textureId);
    const pair = uploadPair(textureId);
    if (meta !== undefined && meta.mipLevels > 1) {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, pair.format, pair.type, source);
    } else {
      const internalFormat = meta !== undefined ? formatInfo(meta.format).internalFormat : ENUM.RGBA8;
      gl.texImage2D(gl.TEXTURE_2D, 0, internalFormat, pair.format, pair.type, source);
    }
    if (flipY)
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  }
  function texSubImage2DFromSource(textureId, x, y, source, options) {
    refuseArrayUpload(textureId, "texSubImage2DFromSource");
    invalidateUnitBinds();
    gl.bindTexture(gl.TEXTURE_2D, textures.get(textureId) ?? null);
    const flipY = options?.flipY ?? false;
    if (flipY)
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    const pair = uploadPair(textureId);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, pair.format, pair.type, source);
    if (flipY)
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  }
  function texImage2DLevel(textureId, level, source, options) {
    invalidateUnitBinds();
    gl.bindTexture(gl.TEXTURE_2D, textures.get(textureId) ?? null);
    const flipY = options?.flipY ?? false;
    const meta = textureMeta.get(textureId);
    const fi = meta !== undefined ? formatInfo(meta.format) : formatInfo("rgba8");
    const internalFormat = options?.internalFormat ?? fi.internalFormat;
    const pair = uploadPair(textureId, options);
    const format = pair.format;
    const type = pair.type;
    if (flipY)
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    if (meta !== undefined && meta.mipLevels > 1) {
      gl.texSubImage2D(gl.TEXTURE_2D, level, 0, 0, format, type, source);
    } else {
      gl.texImage2D(gl.TEXTURE_2D, level, internalFormat, format, type, source);
    }
    if (flipY)
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    if (meta !== undefined && meta.mipLevels > 1 && level > meta.maxLoadedLevel) {
      meta.maxLoadedLevel = level;
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, level);
    }
  }
  function bindTexture(textureOrViewId, unit) {
    const subView = textureViews.get(textureOrViewId);
    let underlyingTextureId;
    let baseLevel;
    let maxLevel;
    if (subView !== undefined) {
      underlyingTextureId = subView.textureId;
      baseLevel = subView.baseMipLevel;
      maxLevel = subView.maxMipLevel;
    } else {
      underlyingTextureId = textureOrViewId;
      const meta2 = textureMeta.get(underlyingTextureId);
      baseLevel = 0;
      maxLevel = meta2 !== undefined ? meta2.maxLoadedLevel : 0;
    }
    const meta = textureMeta.get(underlyingTextureId);
    const bindTarget2 = meta?.layers !== undefined ? gl.TEXTURE_2D_ARRAY : gl.TEXTURE_2D;
    const cachedBind = unitBindCache.get(unit);
    if (cachedBind !== undefined && cachedBind.textureId === underlyingTextureId && cachedBind.baseLevel === baseLevel && cachedBind.maxLevel === maxLevel) {
      unitTextures.set(unit, underlyingTextureId);
      return;
    }
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(bindTarget2, textures.get(underlyingTextureId) ?? null);
    gl.texParameteri(bindTarget2, gl.TEXTURE_BASE_LEVEL, baseLevel);
    gl.texParameteri(bindTarget2, gl.TEXTURE_MAX_LEVEL, maxLevel);
    unitBindCache.set(unit, { textureId: underlyingTextureId, baseLevel, maxLevel });
    unitTextures.set(unit, underlyingTextureId);
  }
  function createTextureView(textureId, options) {
    const meta = textureMeta.get(textureId);
    if (meta === undefined) {
      throw new Error(`rune: createTextureView — texture ${textureId} not found`);
    }
    const mipLevels = meta.mipLevels;
    if (mipLevels < 2) {
      throw new Error(`rune: createTextureView — texture ${textureId} has mipLevels=${mipLevels} ` + "(no mip-chain). A sub-mip view only makes sense with mipLevels ≥ 2.");
    }
    const baseMipLevel = options?.baseMipLevel ?? 0;
    if (baseMipLevel < 0 || baseMipLevel >= mipLevels) {
      throw new Error(`rune: createTextureView — baseMipLevel=${baseMipLevel} out of range [0, ${mipLevels - 1}] ` + `(textureId=${textureId}, mipLevels=${mipLevels})`);
    }
    const mipLevelCount = options?.mipLevelCount ?? mipLevels - baseMipLevel;
    if (mipLevelCount < 1 || baseMipLevel + mipLevelCount > mipLevels) {
      throw new Error(`rune: createTextureView — baseMipLevel=${baseMipLevel} + mipLevelCount=${mipLevelCount} ` + `exceeds mipLevels=${mipLevels} (textureId=${textureId})`);
    }
    const viewId = nextTextureViewId++;
    textureViews.set(viewId, {
      textureId,
      baseMipLevel,
      maxMipLevel: baseMipLevel + mipLevelCount - 1
    });
    return viewId;
  }
  function deleteTextureView(viewId) {
    textureViews.delete(viewId);
  }
  function setViewport(width, height) {
    canvasWidth = width;
    canvasHeight = height;
    gl.viewport(0, 0, width, height);
  }
  function createTarget(textureId, width, height, depth2, color, depthBits, depthTextureId, samples, extraColorTextureIds, layer) {
    if (layer !== undefined) {
      const layerMeta = textureMeta.get(textureId);
      if (layerMeta === undefined)
        throw new Error(`rune: createTarget — array texture ${textureId} not found`);
      if (layerMeta.layers === undefined)
        throw new Error(`rune: createTarget — texture ${textureId} is not an array texture (created without layers)`);
      if (layer < 0 || layer >= layerMeta.layers)
        throw new Error(`rune: createTarget — layer ${layer} out of bounds for ${layerMeta.layers} layers`);
      if (samples !== undefined && samples > 1)
        throw new Error("rune: createTarget — a layer surface cannot be multisampled (the MSAA resolve path is 2D-only)");
      if (extraColorTextureIds !== undefined && extraColorTextureIds.length > 0)
        throw new Error("rune: createTarget — a layer surface cannot carry MRT extras (the layer axis is attachment-0 only)");
    }
    const targetSamples = samples !== undefined && samples > 1 ? samples : 1;
    const extraIds = extraColorTextureIds ?? [];
    if (extraIds.length > 3) {
      throw new Error(`rune: createTarget — ${extraIds.length} extra color attachments exceeds the 4-target MRT contract (attachment 0 + 3)`);
    }
    for (const extraId of extraIds) {
      const extraMeta = textureMeta.get(extraId);
      if (extraMeta === undefined)
        throw new Error(`rune: createTarget — extra color texture ${extraId} not found`);
    }
    const depthFormat2 = depthTextureId !== undefined ? gl.DEPTH_COMPONENT32F : depthBits === 24 ? gl.DEPTH_COMPONENT24 : depthBits === 32 ? gl.DEPTH_COMPONENT32F : gl.DEPTH_COMPONENT16;
    const fbo = gl.createFramebuffer();
    if (fbo === null)
      throw new Error("rune: createFramebuffer returned null");
    let depthRenderbuffer = null;
    let attachedDepthTexture = false;
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    if (layer !== undefined) {
      gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, textures.get(textureId) ?? null, 0, layer);
    } else {
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, textures.get(textureId) ?? null, 0);
    }
    const EXTRA_ATTACHMENTS = [gl.COLOR_ATTACHMENT1, gl.COLOR_ATTACHMENT2, gl.COLOR_ATTACHMENT3];
    for (let e = 0;e < extraIds.length; e++) {
      gl.framebufferTexture2D(gl.FRAMEBUFFER, EXTRA_ATTACHMENTS[e], gl.TEXTURE_2D, textures.get(extraIds[e]) ?? null, 0);
    }
    if (depth2) {
      if (depthTextureId !== undefined) {
        const depthTexture = textures.get(depthTextureId);
        if (depthTexture === undefined) {
          gl.bindFramebuffer(gl.FRAMEBUFFER, currentTarget === 0 ? null : targets.get(currentTarget)?.fbo ?? null);
          gl.deleteFramebuffer(fbo);
          throw new Error(`rune: createTarget — depth texture ${depthTextureId} not found`);
        }
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depthTexture, 0);
        attachedDepthTexture = true;
      } else {
        depthRenderbuffer = gl.createRenderbuffer();
        if (depthRenderbuffer === null)
          throw new Error("rune: createRenderbuffer returned null");
        gl.bindRenderbuffer(gl.RENDERBUFFER, depthRenderbuffer);
        gl.renderbufferStorage(gl.RENDERBUFFER, depthFormat2, width, height);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depthRenderbuffer);
      }
    }
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    let msaaFbo = null;
    let msaaColorRb = null;
    let msaaDepthRb = null;
    const extraColorRbs = [];
    if (targetSamples > 1) {
      msaaFbo = gl.createFramebuffer();
      if (msaaFbo === null)
        throw new Error("rune: createFramebuffer returned null");
      msaaColorRb = gl.createRenderbuffer();
      if (msaaColorRb === null)
        throw new Error("rune: createFramebuffer returned null");
      gl.bindRenderbuffer(gl.RENDERBUFFER, msaaColorRb);
      const colorInternal = formatInfo(textureMeta.get(textureId)?.format ?? "rgba8").internalFormat;
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, targetSamples, colorInternal, width, height);
      gl.bindFramebuffer(gl.FRAMEBUFFER, msaaFbo);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, msaaColorRb);
      for (let e = 0;e < extraIds.length; e++) {
        const extraRb = gl.createRenderbuffer();
        if (extraRb === null)
          throw new Error("rune: createRenderbuffer returned null");
        const extraInternal = formatInfo(textureMeta.get(extraIds[e])?.format ?? "rgba8").internalFormat;
        gl.bindRenderbuffer(gl.RENDERBUFFER, extraRb);
        gl.renderbufferStorageMultisample(gl.RENDERBUFFER, targetSamples, extraInternal, width, height);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, EXTRA_ATTACHMENTS[e], gl.RENDERBUFFER, extraRb);
        extraColorRbs.push(extraRb);
      }
      if (depth2) {
        msaaDepthRb = gl.createRenderbuffer();
        if (msaaDepthRb === null)
          throw new Error("rune: createRenderbuffer returned null");
        gl.bindRenderbuffer(gl.RENDERBUFFER, msaaDepthRb);
        gl.renderbufferStorageMultisample(gl.RENDERBUFFER, targetSamples, depthFormat2, width, height);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, msaaDepthRb);
      }
      const msaaStatus = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
      if (msaaStatus !== gl.FRAMEBUFFER_COMPLETE) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, currentTarget === 0 ? null : targets.get(currentTarget)?.fbo ?? null);
        if (msaaDepthRb !== null)
          gl.deleteRenderbuffer(msaaDepthRb);
        if (msaaColorRb !== null)
          gl.deleteRenderbuffer(msaaColorRb);
        for (const extraRb of extraColorRbs) {
          if (extraRb !== null)
            gl.deleteRenderbuffer(extraRb);
        }
        gl.deleteFramebuffer(msaaFbo);
        if (depthRenderbuffer !== null)
          gl.deleteRenderbuffer(depthRenderbuffer);
        gl.deleteFramebuffer(fbo);
        throw new Error(`rune: surface MSAA FBO incomplete (status ${msaaStatus}) — ${targetSamples}x at ${width}x${height}`);
      }
      if (typeof gl.getError === "function") {
        for (let i = 0;i < 16; i++) {
          if (gl.getError() === 0)
            break;
        }
        const probeMask = attachedDepthTexture ? gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT : gl.COLOR_BUFFER_BIT;
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, msaaFbo);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, fbo);
        gl.blitFramebuffer(0, 0, 1, 1, 0, 0, 1, 1, probeMask, gl.NEAREST);
        gl.bindFramebuffer(gl.FRAMEBUFFER, currentTarget === 0 ? null : targets.get(currentTarget)?.fbo ?? null);
        const probeError = gl.getError();
        if (probeError !== 0) {
          if (msaaDepthRb !== null)
            gl.deleteRenderbuffer(msaaDepthRb);
          if (msaaColorRb !== null)
            gl.deleteRenderbuffer(msaaColorRb);
          for (const extraRb of extraColorRbs) {
            if (extraRb !== null)
              gl.deleteRenderbuffer(extraRb);
          }
          gl.deleteFramebuffer(msaaFbo);
          if (depthRenderbuffer !== null)
            gl.deleteRenderbuffer(depthRenderbuffer);
          gl.deleteFramebuffer(fbo);
          throw new Error(`rune: the driver refused the multisample resolve blit (GL error 0x${probeError.toString(16)}) — ` + `${targetSamples}x at ${width}x${height}. The MSAA surface declines loudly instead of rendering blank frames; ` + "the caller re-boots the surface at 1x.");
        }
      }
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, currentTarget === 0 ? null : targets.get(currentTarget)?.fbo ?? null);
    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      if (msaaDepthRb !== null)
        gl.deleteRenderbuffer(msaaDepthRb);
      if (msaaColorRb !== null)
        gl.deleteRenderbuffer(msaaColorRb);
      for (const extraRb of extraColorRbs) {
        if (extraRb !== null)
          gl.deleteRenderbuffer(extraRb);
      }
      if (msaaFbo !== null)
        gl.deleteFramebuffer(msaaFbo);
      if (depthRenderbuffer !== null)
        gl.deleteRenderbuffer(depthRenderbuffer);
      gl.deleteFramebuffer(fbo);
      throw new Error(`rune: surface FBO incomplete (status ${status}) — size ${width}x${height}`);
    }
    const id = nextTarget++;
    targets.set(id, {
      fbo,
      textureId,
      width,
      height,
      depth: depth2,
      depthRenderbuffer,
      depthTexture: attachedDepthTexture,
      color,
      msaaFbo,
      msaaColorRb,
      msaaDepthRb,
      samples: targetSamples,
      extraTextureIds: extraIds,
      extraColorRbs
    });
    return id;
  }
  function supportedSampleCounts() {
    return glSampleCountLadder(maxSamples);
  }
  function resolveMsaaTarget(target) {
    if (target.msaaFbo === null)
      return;
    const mask = target.depthTexture ? gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT : gl.COLOR_BUFFER_BIT;
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, target.msaaFbo);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, target.fbo);
    gl.blitFramebuffer(0, 0, target.width, target.height, 0, 0, target.width, target.height, mask, gl.NEAREST);
    if (typeof gl.readBuffer === "function" && typeof gl.drawBuffers === "function") {
      for (let e = 0;e < target.extraTextureIds.length; e++) {
        gl.readBuffer(gl.COLOR_ATTACHMENT0 + e + 1);
        gl.drawBuffers([gl.COLOR_ATTACHMENT0 + e + 1]);
        gl.blitFramebuffer(0, 0, target.width, target.height, 0, 0, target.width, target.height, gl.COLOR_BUFFER_BIT, gl.NEAREST);
      }
      gl.readBuffer(gl.COLOR_ATTACHMENT0);
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, currentTarget === 0 ? null : targets.get(currentTarget)?.fbo ?? null);
  }
  function bindTarget(targetId, clear2) {
    if (targetId !== currentTarget && currentTarget !== 0) {
      const leaving = targets.get(currentTarget);
      if (leaving !== undefined && leaving.msaaFbo !== null)
        resolveMsaaTarget(leaving);
    }
    if (targetId === 0) {
      currentTarget = 0;
      invalidateUnitBinds();
      invalidateVertexBinds();
      const bufferW = gl.drawingBufferWidth;
      const bufferH = gl.drawingBufferHeight;
      if (bufferW > 0 && bufferH > 0 && (bufferW !== canvasWidth || bufferH !== canvasHeight)) {
        onViewportHeal?.(`viewport heal: the drawing buffer is ${bufferW}x${bufferH} but the renderer tracked ${canvasWidth}x${canvasHeight} — adopted the real size (an external canvas resize?)`);
        canvasWidth = bufferW;
        canvasHeight = bufferH;
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      if (typeof gl.readBuffer === "function")
        gl.readBuffer(gl.BACK);
      gl.viewport(0, 0, canvasWidth, canvasHeight);
      return;
    }
    if (targetId === currentTarget && !clear2)
      return;
    currentTarget = targetId;
    const target = targets.get(targetId);
    if (target === undefined)
      return;
    invalidateUnitBinds();
    invalidateVertexBinds();
    for (const [unit, boundId] of unitTextures) {
      if (boundId === target.textureId) {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, null);
        unitTextures.delete(unit);
      }
      for (const extraTextureId of target.extraTextureIds) {
        if (boundId === extraTextureId) {
          gl.activeTexture(gl.TEXTURE0 + unit);
          gl.bindTexture(gl.TEXTURE_2D, null);
          unitTextures.delete(unit);
        }
      }
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.msaaFbo !== null ? target.msaaFbo : target.fbo);
    gl.viewport(0, 0, target.width, target.height);
    if (target.extraTextureIds.length > 0 && typeof gl.drawBuffers === "function") {
      gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1, gl.COLOR_ATTACHMENT2, gl.COLOR_ATTACHMENT3].slice(0, 1 + target.extraTextureIds.length));
    }
    if (clear2) {
      gl.clearColor(target.color[0], target.color[1], target.color[2], target.color[3]);
      if (target.depth) {
        gl.depthMask(true);
        gl.clearDepth(1);
        gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
      } else {
        gl.clear(gl.COLOR_BUFFER_BIT);
      }
    }
  }
  function setDepthMode(test, write) {
    if (test === "always")
      gl.disable(gl.DEPTH_TEST);
    else {
      gl.enable(gl.DEPTH_TEST);
      gl.depthFunc(test === "lequal" ? gl.LEQUAL : gl.LESS);
    }
    gl.depthMask(write);
  }
  function readTargetPixels(targetId) {
    if (targetId === 0) {
      throw new Error("rune: readTargetPixels(0) — the canvas cannot be read (parity with WebGPU: the presented texture lives for one frame). Read the SURFACE instead: renderer.surface(...) → capture/passes → surface.read()");
    }
    const target = targets.get(targetId);
    if (target === undefined) {
      throw new Error(`rune: readTargetPixels — target ${targetId} not found (deleted or never created)`);
    }
    const w = target.width;
    const h = target.height;
    const metaFormat = textureMeta.get(target.textureId)?.format ?? "rgba8";
    const floatTarget = metaFormat === "rgba16f" || metaFormat === "rgba32f";
    if (target.msaaFbo !== null)
      resolveMsaaTarget(target);
    gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
    if (floatTarget) {
      const f32 = new Float32Array(w * h * 4);
      try {
        gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, f32);
      } finally {
        gl.bindFramebuffer(gl.FRAMEBUFFER, currentTarget === 0 ? null : targets.get(currentTarget)?.fbo ?? null);
      }
      const rowBytes2 = w * 4;
      const out2 = new Uint8Array(rowBytes2 * h);
      for (let y = 0;y < h; y++) {
        const srcRow = (h - 1 - y) * w * 4;
        const dst = y * rowBytes2;
        for (let p = 0;p < w; p++) {
          const s = srcRow + p * 4;
          const d = dst + p * 4;
          for (let c = 0;c < 4; c++) {
            const v = f32[s + c];
            out2[d + c] = v !== v ? 0 : Math.max(0, Math.min(255, Math.round(v * 255)));
          }
        }
      }
      return out2;
    }
    const rowBytes = w * 4;
    const bottomUp = new Uint8Array(rowBytes * h);
    try {
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, bottomUp);
    } finally {
      gl.bindFramebuffer(gl.FRAMEBUFFER, currentTarget === 0 ? null : targets.get(currentTarget)?.fbo ?? null);
    }
    const out = new Uint8Array(rowBytes * h);
    for (let y = 0;y < h; y++) {
      out.set(bottomUp.subarray((h - 1 - y) * rowBytes, (h - y) * rowBytes), y * rowBytes);
    }
    return out;
  }
  function setCull(mode) {
    if (mode === "none")
      gl.disable(gl.CULL_FACE);
    else {
      gl.enable(gl.CULL_FACE);
      gl.cullFace(mode === "front" ? gl.FRONT : gl.BACK);
    }
  }
  function setFrontFace(order) {
    gl.frontFace(order === "cw" ? gl.CW : gl.CCW);
  }
  const BLEND_FACTORS = {
    zero: 0,
    one: 1,
    "src-color": 768,
    "one-minus-src-color": 769,
    "src-alpha": 770,
    "one-minus-src-alpha": 771,
    "dst-alpha": 772,
    "one-minus-dst-alpha": 773,
    "dst-color": 774,
    "one-minus-dst-color": 775,
    "src-alpha-saturated": 776
  };
  const BLEND_EQUATIONS = {
    add: 32774,
    subtract: 32778,
    "reverse-subtract": 32779,
    min: 32775,
    max: 32776
  };
  function setBlend(src, dst, equation) {
    if (src === null || dst === null) {
      gl.disable(gl.BLEND);
      return;
    }
    gl.enable(gl.BLEND);
    gl.blendEquation(BLEND_EQUATIONS[equation ?? "add"] ?? gl.FUNC_ADD);
    gl.blendFunc(BLEND_FACTORS[src] ?? gl.ONE, BLEND_FACTORS[dst] ?? gl.ZERO);
  }
  function clear(color, depth2) {
    gl.clearColor(color[0], color[1], color[2], color[3]);
    if (depth2 !== null) {
      gl.depthMask(true);
      gl.clearDepth(depth2);
      gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    } else {
      gl.clear(gl.COLOR_BUFFER_BIT);
    }
  }
  function drawArrays(mode, first, count, instances) {
    const target = primitiveTarget(mode);
    if (instances > 1)
      gl.drawArraysInstanced(target, first, count, instances);
    else
      gl.drawArrays(target, first, count);
  }
  function createElementBuffer(data) {
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, data, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
    const id = nextBuffer++;
    buffers.set(id, buffer);
    return id;
  }
  function drawElements(elementBufferId, indexCount, instances, twoByte) {
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffers.get(elementBufferId) ?? null);
    const type = twoByte ? gl.UNSIGNED_SHORT : gl.UNSIGNED_INT;
    if (instances > 1)
      gl.drawElementsInstanced(gl.TRIANGLES, indexCount, type, 0, instances);
    else
      gl.drawElements(gl.TRIANGLES, indexCount, type, 0);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
  }
  function primitiveTarget(mode) {
    return mode === "lines" ? gl.LINES : mode === "points" ? gl.POINTS : mode === "triangle-strip" ? gl.TRIANGLE_STRIP : gl.TRIANGLES;
  }
  function multiDrawArraysInstanced(mode, firsts, counts, instanceCounts, drawcount) {
    if (multiDrawExt === null || drawcount <= 0)
      return;
    multiDrawExt.multiDrawArraysInstancedWEBGL(primitiveTarget(mode), firsts, 0, counts, 0, instanceCounts, 0, drawcount);
  }
  function multiDrawElementsInstanced(mode, elementBufferId, counts, instanceCounts, offsets, drawcount, twoByte) {
    if (multiDrawElementsExtFn === undefined || drawcount <= 0)
      return;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffers.get(elementBufferId) ?? null);
    const type = twoByte ? gl.UNSIGNED_SHORT : gl.UNSIGNED_INT;
    multiDrawElementsExtFn(primitiveTarget(mode), counts, 0, type, offsets, 0, instanceCounts, 0, drawcount);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, null);
  }
  function deleteTexture(textureId) {
    const texture = textures.get(textureId);
    if (texture === undefined)
      return;
    invalidateUnitBinds();
    for (const [unit, boundId] of unitTextures) {
      if (boundId === textureId) {
        gl.activeTexture(gl.TEXTURE0 + unit);
        gl.bindTexture(gl.TEXTURE_2D, null);
        unitTextures.delete(unit);
      }
    }
    gl.deleteTexture(texture);
    textures.delete(textureId);
    textureMeta.delete(textureId);
    for (const [viewId, sv] of textureViews) {
      if (sv.textureId === textureId) {
        textureViews.delete(viewId);
      }
    }
  }
  function deleteTarget(targetId) {
    const target = targets.get(targetId);
    if (target === undefined)
      return;
    if (currentTarget === targetId) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      currentTarget = 0;
    }
    if (target.depthRenderbuffer !== null)
      gl.deleteRenderbuffer(target.depthRenderbuffer);
    if (target.msaaColorRb !== null)
      gl.deleteRenderbuffer(target.msaaColorRb);
    if (target.msaaDepthRb !== null)
      gl.deleteRenderbuffer(target.msaaDepthRb);
    for (const extraRb of target.extraColorRbs) {
      if (extraRb !== null)
        gl.deleteRenderbuffer(extraRb);
    }
    if (target.msaaFbo !== null)
      gl.deleteFramebuffer(target.msaaFbo);
    gl.deleteFramebuffer(target.fbo);
    targets.delete(targetId);
  }
  function deleteProgram(programId) {
    const record = programs.get(programId);
    if (record === undefined)
      return;
    pendingLinks.delete(record);
    if (currentProgram === record.program) {
      gl.useProgram(null);
      currentProgram = null;
      currentProgramId = -1;
    }
    gl.deleteProgram(record.program);
    programs.delete(programId);
    samplerUnits.delete(programId);
  }
  function deleteBuffer(bufferId) {
    const buffer = buffers.get(bufferId);
    if (buffer === undefined)
      return;
    gl.bindBuffer(gl.ARRAY_BUFFER, null);
    gl.deleteBuffer(buffer);
    buffers.delete(bufferId);
    for (const [location2, boundId] of defaultAttribBindings) {
      if (boundId === bufferId) {
        gl.disableVertexAttribArray(location2);
        defaultAttribBindings.delete(location2);
        vertexBindMemo.delete(location2);
      }
    }
  }
  const transformPasses = new Map;
  let nextTransformPass = 1;
  const transformProgramIds = new Set;
  function resetAfterContextRestore() {
    programs.clear();
    pendingLinks.clear();
    buffers.clear();
    textures.clear();
    targets.clear();
    textureMeta.clear();
    textureViews.clear();
    nextTextureViewId = 1e6;
    nextProgram = 1;
    nextBuffer = 1;
    nextTexture = 1;
    nextTarget = 1;
    defaultAttribBindings.clear();
    passVaoActive = false;
    currentProgram = null;
    currentProgramId = -1;
    currentTarget = 0;
    unitTextures.clear();
    unitBindCache.clear();
    invalidateVertexBinds();
    samplerUnits.clear();
    unpackAlignmentMirror = 0;
    transformPasses.clear();
    nextTransformPass = 1;
    transformProgramIds.clear();
    transformPassIds.clear();
  }
  function createTransformPass(desc) {
    const program = gl.createProgram();
    gl.attachShader(program, compile(gl.VERTEX_SHADER, tfNoncedVertexSource(desc.vertex)));
    gl.attachShader(program, compile(gl.FRAGMENT_SHADER, `#version 300 es
precision lowp float;
void main() {}
`));
    gl.transformFeedbackVaryings(program, desc.outputs, gl.INTERLEAVED_ATTRIBS);
    gl.linkProgram(program);
    const programId = nextProgram++;
    const programRecord = {
      program,
      uniforms: new Map,
      label: "transform pass",
      linkPending: false,
      linkError: null
    };
    finishLinkSubmission(program, programRecord);
    const tf = gl.createTransformFeedback();
    const vao = gl.createVertexArray();
    const attribDecl = desc.attributes ?? [];
    const record = {
      program,
      tf,
      vao,
      uniforms: programRecord.uniforms,
      attribLocations: null,
      attribDecl,
      uniformDecl: desc.uniforms ?? [],
      textureDecl: desc.textures ?? [],
      lastUniformData: null,
      texUnits: []
    };
    programs.set(programId, programRecord);
    transformProgramIds.add(programId);
    const id = nextTransformPass++;
    transformPassIds.set(id, programId);
    transformPasses.set(id, record);
    return id;
  }
  const transformPassIds = new Map;
  function tfLocation(record, name) {
    const cached = record.uniforms.get(name);
    if (cached !== undefined)
      return cached;
    const loc = gl.getUniformLocation(record.program, name);
    record.uniforms.set(name, loc);
    return loc;
  }
  function runTransformPass(passId, vertexCount, output) {
    const record = transformPasses.get(passId);
    if (record === undefined) {
      throw new Error(`rune: runTransformPass(${passId}) — no such transform pass`);
    }
    if (vertexCount <= 0)
      return;
    const outBuffer = buffers.get(output.bufferId);
    if (outBuffer === undefined) {
      throw new Error(`rune: runTransformPass(${passId}, out ${output.bufferId}) — no such output buffer`);
    }
    const programId = transformPassIds.get(passId);
    if (programId !== undefined)
      useProgram(programId);
    else
      gl.useProgram(record.program);
    gl.bindVertexArray(record.vao);
    passVaoActive = true;
    let attribLocations = record.attribLocations;
    if (attribLocations === null) {
      attribLocations = record.attribDecl.map((a) => gl.getAttribLocation(record.program, a.name));
      record.attribLocations = attribLocations;
    }
    const ab = output.attribBuffers;
    if (ab !== undefined) {
      for (let i = 0;i < attribLocations.length && i < ab.length; i++) {
        const bufferId = ab[i];
        if (bufferId === undefined)
          continue;
        const a = record.attribDecl[i];
        bindVertexBuffer(bufferId, attribLocations[i], a.size, a.stride, a.offset, a.divisor);
      }
    }
    const tex = output.textures;
    if (tex !== undefined) {
      for (let i = 0;i < record.textureDecl.length && i < tex.length; i++) {
        const textureId = tex[i];
        if (textureId === undefined)
          continue;
        bindTexture(textureId, i);
        if (record.texUnits[i] !== i) {
          const loc = tfLocation(record, record.textureDecl[i]);
          if (loc !== null)
            gl.uniform1i(loc, i);
          record.texUnits[i] = i;
        }
      }
    }
    const data = output.uniformData;
    if (data !== undefined) {
      let at = 0;
      const last = record.lastUniformData;
      const comparable = last !== null && last.length === data.length;
      let changed = false;
      for (const u of record.uniformDecl) {
        const loc = tfLocation(record, u.name);
        if (comparable) {
          let same = true;
          for (let k = 0;k < u.size; k++) {
            if (last[at + k] !== data[at + k]) {
              same = false;
              break;
            }
          }
          if (same) {
            at += u.size;
            continue;
          }
        }
        changed = true;
        if (loc !== null) {
          if (u.size === 1)
            gl.uniform1f(loc, data[at] ?? 0);
          else if (u.size === 2)
            gl.uniform2f(loc, data[at] ?? 0, data[at + 1] ?? 0);
          else if (u.size === 3)
            gl.uniform3f(loc, data[at] ?? 0, data[at + 1] ?? 0, data[at + 2] ?? 0);
          else
            gl.uniform4f(loc, data[at] ?? 0, data[at + 1] ?? 0, data[at + 2] ?? 0, data[at + 3] ?? 0);
        }
        at += u.size;
      }
      if (changed)
        record.lastUniformData = data.slice();
    }
    gl.enable(gl.RASTERIZER_DISCARD);
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, record.tf);
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, outBuffer);
    gl.beginTransformFeedback(gl.POINTS);
    gl.drawArrays(gl.POINTS, 0, vertexCount);
    gl.endTransformFeedback();
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, null);
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, null);
    gl.disable(gl.RASTERIZER_DISCARD);
    gl.bindVertexArray(null);
    passVaoActive = false;
  }
  function deleteTransformPass(passId) {
    const record = transformPasses.get(passId);
    if (record === undefined)
      return;
    const programId = transformPassIds.get(passId);
    if (programId !== undefined) {
      const programRecord = programs.get(programId);
      if (programRecord !== undefined)
        pendingLinks.delete(programRecord);
      if (currentProgramId === programId) {
        gl.useProgram(null);
        currentProgram = null;
        currentProgramId = -1;
      }
      programs.delete(programId);
      transformProgramIds.delete(programId);
    }
    gl.deleteTransformFeedback(record.tf);
    gl.deleteVertexArray(record.vao);
    gl.deleteProgram(record.program);
    transformPassIds.delete(passId);
    transformPasses.delete(passId);
  }
  function texSubImage2DBuffer(textureId, x, y, width, height, bufferId, byteOffset = 0) {
    refuseArrayUpload(textureId, "texSubImage2DBuffer");
    const texture = textures.get(textureId);
    if (texture === undefined) {
      throw new Error(`rune: texSubImage2DBuffer — no such texture ${textureId}`);
    }
    const buffer = buffers.get(bufferId);
    if (buffer === undefined) {
      throw new Error(`rune: texSubImage2DBuffer — no such buffer ${bufferId}`);
    }
    const pair = uploadPair(textureId);
    gl.activeTexture(gl.TEXTURE0 + uploadUnit);
    unitBindCache.delete(uploadUnit);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    unitTextures.set(uploadUnit, textureId);
    gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, buffer);
    if (unpackAlignmentMirror !== 4) {
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
      unpackAlignmentMirror = 4;
    }
    gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, width, height, pair.format, pair.type, byteOffset);
    gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, null);
  }
  return {
    createProgram,
    useProgram,
    createBuffer,
    bindVertexBuffer,
    updateBuffer,
    readBuffer,
    setUniformMatrix4,
    setUniform4fv,
    setUniform3fv,
    setUniform2fv,
    setUniform1f,
    setUniform1i,
    createTexture,
    textureInfo,
    texSubImage2D,
    texImage2DFromSource,
    texSubImage2DFromSource,
    texImage2DLevel,
    bindTexture,
    createTextureView,
    deleteTextureView,
    setViewport,
    setDepthMode,
    setCull,
    setFrontFace,
    setBlend,
    clear,
    drawArrays,
    createElementBuffer,
    drawElements,
    ...multiDrawExt !== null ? { multiDrawArraysInstanced } : {},
    ...multiDrawElementsExtFn !== undefined ? { multiDrawElementsInstanced } : {},
    createTarget,
    supportedSampleCounts,
    bindTarget,
    readTargetPixels,
    deleteTexture,
    deleteTarget,
    deleteProgram,
    deleteBuffer,
    createTransformPass,
    runTransformPass,
    deleteTransformPass,
    texSubImage2DBuffer,
    resetAfterContextRestore
  };
}
// packages/webgl2/src/capsProbe.ts
function probeGLCaps(probe) {
  const features = new Set;
  const formatMatrix = new Map;
  const paths = new Map;
  const extensions = new Map;
  const limits = {};
  const extList = [
    ["astc", "WEBGL_compressed_texture_astc"],
    ["etc2", "WEBGL_compressed_texture_etc"],
    ["bc1", "WEBGL_compressed_texture_s3tc"],
    ["bc3", "WEBGL_compressed_texture_s3tc"],
    ["bc4", "EXT_texture_compression_rgtc"],
    ["bc5", "EXT_texture_compression_rgtc"],
    ["pvrtc", "WEBGL_compressed_texture_pvrtc"],
    ["anisotropic", "EXT_texture_filter_anisotropic"],
    ["float32-texture", "OES_texture_float"],
    ["float16-texture", "OES_texture_half_float"],
    ["float32-filterable", "OES_texture_float_linear"],
    ["linear-filter-float", "OES_texture_float_linear"],
    ["float16-filterable", "OES_texture_half_float_linear"],
    ["linear-filter-half-float", "OES_texture_half_float_linear"],
    ["float32-render", "EXT_color_buffer_float"],
    ["float16-render", "EXT_color_buffer_half_float"],
    ["timestamp-query", "EXT_disjoint_timer_query_webgl2"],
    ["parallel-shader-compile", "KHR_parallel_shader_compile"],
    ["multi-draw", "WEBGL_multi_draw"]
  ];
  for (const [feature, extName] of extList) {
    const ext = probe.getExtension(extName);
    if (ext) {
      features.add(feature);
      extensions.set(extName, ext);
    }
  }
  const colorBufferFloat = probe.getExtension("EXT_color_buffer_float");
  const floatBlend = probe.getExtension("EXT_float_blend");
  if (floatBlend && colorBufferFloat) {
    features.add("float32-blend");
    features.add("float16-blend");
    extensions.set("EXT_float_blend", floatBlend);
  }
  const rendererInfo = probe.getExtension("WEBGL_debug_renderer_info");
  if (rendererInfo)
    extensions.set("WEBGL_debug_renderer_info", rendererInfo);
  let float32StorageOk = true;
  if (probe.supportsFloat32Storage !== undefined && !probe.supportsFloat32Storage()) {
    float32StorageOk = false;
    features.delete("float32-texture");
    features.delete("float32-filterable");
    features.delete("linear-filter-float");
  }
  features.add("instancing");
  if (typeof OffscreenCanvas !== "undefined")
    features.add("offscreen-canvas");
  if (typeof VideoFrame !== "undefined")
    features.add("video-frame");
  const num = (pname, name) => {
    const v = probe.getParameter(pname);
    if (typeof v === "number" && Number.isFinite(v))
      limits[name] = v;
  };
  num(probe.MAX_TEXTURE_SIZE, "maxTextureSize2D");
  num(probe.MAX_3D_TEXTURE_SIZE, "maxTextureSize3D");
  num(probe.MAX_ARRAY_TEXTURE_LAYERS, "maxTextureArrayLayers");
  num(probe.MAX_CUBE_MAP_TEXTURE_SIZE, "maxCubeMapSize");
  num(probe.MAX_RENDERBUFFER_SIZE, "maxRenderbufferSize");
  num(probe.MAX_VERTEX_TEXTURE_IMAGE_UNITS, "maxVertexTextureUnits");
  num(probe.MAX_TEXTURE_IMAGE_UNITS, "maxFragmentTextureUnits");
  num(probe.MAX_COMBINED_TEXTURE_IMAGE_UNITS, "maxCombinedTextureUnits");
  num(probe.MAX_VERTEX_ATTRIBS, "maxVertexAttributes");
  num(probe.MAX_VERTEX_UNIFORM_VECTORS, "maxVertexUniformVectors");
  num(probe.MAX_FRAGMENT_UNIFORM_VECTORS, "maxFragmentUniformVectors");
  num(probe.MAX_VARYING_VECTORS, "maxVaryingVectors");
  num(probe.MAX_DRAW_BUFFERS, "maxDrawBuffers");
  num(probe.MAX_ELEMENTS_VERTICES, "maxElementsVertices");
  num(probe.MAX_ELEMENTS_INDICES, "maxElementsIndices");
  const vp = probe.getParameter(probe.MAX_VIEWPORT_DIMS);
  if (vp && typeof vp === "object" && "length" in vp && vp.length >= 2) {
    const arr = vp;
    limits["maxViewportWidth"] = arr[0];
    limits["maxViewportHeight"] = arr[1];
  }
  const hasFloat16Render = features.has("float16-render");
  const hasFloat32Render = features.has("float32-render");
  const hasFloat16Blend = features.has("float16-blend");
  const hasFloat32Blend = features.has("float32-blend");
  const hasFloat16Filter = features.has("float16-filterable");
  const hasFloat32Filter = features.has("float32-filterable");
  const setFmt = (format, axis, support) => {
    formatMatrix.set(`${format}|${axis}`, support);
  };
  for (const axis of ["sampled", "render", "blend", "filter", "msaa"]) {
    setFmt("rgba8unorm", axis, "native");
  }
  setFmt("rgba8unorm", "storage", "none");
  for (const axis of ["sampled", "render", "blend", "filter", "msaa"]) {
    setFmt("rgba8unorm-srgb", axis, "native");
  }
  setFmt("rgba8unorm-srgb", "storage", "none");
  for (const axis of ["sampled", "filter", "render", "msaa"]) {
    setFmt("r8unorm", axis, "native");
    setFmt("rg8unorm", axis, "native");
  }
  setFmt("r8unorm", "blend", "none");
  setFmt("r8unorm", "storage", "none");
  setFmt("rg8unorm", "blend", "none");
  setFmt("rg8unorm", "storage", "none");
  setFmt("rgba16float", "sampled", "native");
  setFmt("rgba16float", "filter", hasFloat16Filter ? "native" : "none");
  setFmt("rgba16float", "render", hasFloat16Render ? "native" : "none");
  setFmt("rgba16float", "blend", hasFloat16Blend ? "native" : "none");
  setFmt("rgba16float", "msaa", hasFloat16Render ? "native" : "none");
  setFmt("rgba16float", "storage", "none");
  setFmt("rgba32float", "sampled", float32StorageOk ? "native" : "none");
  setFmt("rgba32float", "filter", float32StorageOk && hasFloat32Filter ? "native" : "none");
  setFmt("rgba32float", "render", float32StorageOk && hasFloat32Render ? "native" : "none");
  setFmt("rgba32float", "blend", float32StorageOk && hasFloat32Blend ? "native" : "none");
  setFmt("rgba32float", "msaa", float32StorageOk && hasFloat32Render ? "native" : "none");
  setFmt("rgba32float", "storage", "none");
  setFmt("r16float", "sampled", "native");
  setFmt("r16float", "filter", hasFloat16Filter ? "native" : "none");
  setFmt("r16float", "render", hasFloat16Render ? "native" : "none");
  setFmt("r16float", "blend", "none");
  setFmt("r16float", "msaa", "none");
  setFmt("r16float", "storage", "none");
  setFmt("r32float", "sampled", "native");
  setFmt("r32float", "filter", hasFloat32Filter ? "native" : "none");
  setFmt("r32float", "render", hasFloat32Render ? "native" : "none");
  setFmt("r32float", "blend", "none");
  setFmt("r32float", "msaa", "none");
  setFmt("r32float", "storage", "none");
  setFmt("depth24plus", "sampled", "native");
  setFmt("depth24plus", "render", "native");
  setFmt("depth24plus", "filter", "none");
  setFmt("depth24plus", "blend", "none");
  setFmt("depth24plus", "msaa", "native");
  setFmt("depth24plus", "storage", "none");
  setFmt("depth24plus-stencil8", "sampled", "native");
  setFmt("depth24plus-stencil8", "render", "native");
  setFmt("depth24plus-stencil8", "filter", "none");
  setFmt("depth24plus-stencil8", "blend", "none");
  setFmt("depth24plus-stencil8", "msaa", "native");
  setFmt("depth24plus-stencil8", "storage", "none");
  const bgra = probe.getExtension("EXT_texture_format_BGRA8888");
  if (bgra) {
    for (const axis of ["sampled", "render", "blend", "filter", "msaa"]) {
      setFmt("bgra8unorm", axis, "native");
    }
  } else {
    for (const axis of ["sampled", "render", "blend", "filter", "msaa"]) {
      setFmt("bgra8unorm", axis, "none");
    }
  }
  setFmt("bgra8unorm", "storage", "none");
  paths.set("canvas-direct", "supported");
  paths.set("preserve", "supported");
  paths.set("blit", "supported");
  paths.set("asyncbmp", features.has("offscreen-canvas") ? "supported" : "unsupported");
  return {
    features,
    formatMatrix,
    paths,
    extensions,
    limits,
    backend: "webgl2"
  };
}
function makeGLProbe(gl) {
  const MAX_TEXTURE_SIZE = gl.MAX_TEXTURE_SIZE;
  const MAX_3D_TEXTURE_SIZE = gl.MAX_3D_TEXTURE_SIZE;
  const MAX_ARRAY_TEXTURE_LAYERS = gl.MAX_ARRAY_TEXTURE_LAYERS;
  const MAX_CUBE_MAP_TEXTURE_SIZE = gl.MAX_CUBE_MAP_TEXTURE_SIZE;
  const MAX_RENDERBUFFER_SIZE = gl.MAX_RENDERBUFFER_SIZE;
  const MAX_VERTEX_TEXTURE_IMAGE_UNITS = gl.MAX_VERTEX_TEXTURE_IMAGE_UNITS;
  const MAX_TEXTURE_IMAGE_UNITS = gl.MAX_TEXTURE_IMAGE_UNITS;
  const MAX_COMBINED_TEXTURE_IMAGE_UNITS = gl.MAX_COMBINED_TEXTURE_IMAGE_UNITS;
  const MAX_VERTEX_ATTRIBS = gl.MAX_VERTEX_ATTRIBS;
  const MAX_VERTEX_UNIFORM_VECTORS = gl.MAX_VERTEX_UNIFORM_VECTORS;
  const MAX_FRAGMENT_UNIFORM_VECTORS = gl.MAX_FRAGMENT_UNIFORM_VECTORS;
  const MAX_VARYING_VECTORS = gl.MAX_VARYING_VECTORS;
  const MAX_DRAW_BUFFERS = gl.MAX_DRAW_BUFFERS;
  const MAX_VIEWPORT_DIMS = gl.MAX_VIEWPORT_DIMS;
  const MAX_ELEMENTS_VERTICES = gl.MAX_ELEMENTS_VERTICES;
  const MAX_ELEMENTS_INDICES = gl.MAX_ELEMENTS_INDICES;
  return {
    getExtension: (name) => {
      try {
        return gl.getExtension(name);
      } catch {
        return null;
      }
    },
    getParameter: (pname) => {
      try {
        return gl.getParameter(pname);
      } catch {
        return 0;
      }
    },
    getString: (pname) => {
      try {
        return gl.getParameter(pname);
      } catch {
        return "";
      }
    },
    hasTimerQuery: () => gl.getExtension("EXT_disjoint_timer_query_webgl2") !== null,
    hasFloatLinear: () => gl.getExtension("OES_texture_float_linear") !== null,
    supportsFloat32Storage: () => {
      try {
        const tex = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, 4, 4);
        let ok = true;
        for (;; ) {
          const err = gl.getError();
          if (err === gl.NO_ERROR)
            break;
          ok = false;
        }
        gl.deleteTexture(tex);
        gl.getError();
        return ok;
      } catch {
        return false;
      }
    },
    MAX_TEXTURE_SIZE,
    MAX_3D_TEXTURE_SIZE,
    MAX_ARRAY_TEXTURE_LAYERS,
    MAX_CUBE_MAP_TEXTURE_SIZE,
    MAX_RENDERBUFFER_SIZE,
    MAX_VERTEX_TEXTURE_IMAGE_UNITS,
    MAX_TEXTURE_IMAGE_UNITS,
    MAX_COMBINED_TEXTURE_IMAGE_UNITS,
    MAX_VERTEX_ATTRIBS,
    MAX_VERTEX_UNIFORM_VECTORS,
    MAX_FRAGMENT_UNIFORM_VECTORS,
    MAX_VARYING_VECTORS,
    MAX_DRAW_BUFFERS,
    MAX_VIEWPORT_DIMS,
    MAX_ELEMENTS_VERTICES,
    MAX_ELEMENTS_INDICES
  };
}
// packages/webgl2/src/gpuTimer.ts
function createGLGpuTimer(gl) {
  const extOrNull = gl.getExtension("EXT_disjoint_timer_query_webgl2");
  if (extOrNull === null)
    return null;
  const ext = extOrNull;
  let active = null;
  let pending2 = null;
  let lastResult = null;
  let alive = true;
  function safeBegin() {
    if (!alive)
      return;
    try {
      if (active !== null) {
        return;
      }
      active = ext.createQueryEXT();
      if (active === null) {
        alive = false;
        return;
      }
      ext.beginQueryEXT(ext.TIME_ELAPSED_EXT, active);
    } catch {
      alive = false;
    }
  }
  function safeEnd() {
    if (!alive)
      return;
    try {
      if (active === null)
        return;
      ext.endQueryEXT(ext.TIME_ELAPSED_EXT);
      if (pending2 !== null) {
        ext.deleteQueryEXT(pending2);
      }
      pending2 = active;
      active = null;
    } catch {
      alive = false;
    }
  }
  function safeResult() {
    if (!alive || pending2 === null)
      return lastResult;
    try {
      const disjoint = gl.getParameter(ext.GPU_DISJOINT_EXT);
      if (disjoint !== 0) {
        ext.deleteQueryEXT(pending2);
        pending2 = null;
        lastResult = null;
        return null;
      }
      const available = ext.getQueryObjectEXT(pending2, ext.QUERY_RESULT_AVAILABLE_EXT);
      if (!available) {
        return lastResult;
      }
      const ns = ext.getQueryObjectEXT(pending2, ext.QUERY_RESULT_EXT);
      lastResult = typeof ns === "number" && Number.isFinite(ns) ? ns / 1e6 : null;
      return lastResult;
    } catch {
      alive = false;
      return null;
    }
  }
  return {
    begin: safeBegin,
    end: safeEnd,
    result: safeResult
  };
}
// packages/prims/src/cube.ts
var FACES = [
  { n: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0] },
  { n: [0, 0, -1], u: [-1, 0, 0], v: [0, 1, 0] },
  { n: [1, 0, 0], u: [0, 0, -1], v: [0, 1, 0] },
  { n: [-1, 0, 0], u: [0, 0, 1], v: [0, 1, 0] },
  { n: [0, 1, 0], u: [1, 0, 0], v: [0, 0, -1] },
  { n: [0, -1, 0], u: [1, 0, 0], v: [0, 0, 1] }
];
var CORNER_POS = [
  [-1, -1],
  [1, -1],
  [1, 1],
  [-1, 1]
];
var CORNER_UV = [
  [0, 0],
  [1, 0],
  [1, 1],
  [0, 1]
];
function cube(half) {
  const positions = new Float32Array(FACES.length * 6 * 3);
  const normals = new Float32Array(FACES.length * 6 * 3);
  const uvs = new Float32Array(FACES.length * 6 * 2);
  let at = 0;
  for (const face of FACES) {
    at = emitFace(face, half, positions, normals, uvs, at);
  }
  return { positions, normals, uvs, vertexCount: FACES.length * 6 };
}
function box(params = {}) {
  const width = params.width ?? 1;
  const height = params.height ?? 1;
  const depth2 = params.depth ?? 1;
  const ws = Math.max(1, Math.floor(params.widthSegments ?? 1));
  const hs = Math.max(1, Math.floor(params.heightSegments ?? 1));
  const ds = Math.max(1, Math.floor(params.depthSegments ?? 1));
  const hx = width / 2;
  const hy = height / 2;
  const hz = depth2 / 2;
  const halfOf = (axis) => {
    const [ax, ay] = axis;
    if (ax !== 0)
      return hx;
    if (ay !== 0)
      return hy;
    return hz;
  };
  const faceSegs = [
    [ws, hs],
    [ws, hs],
    [ds, hs],
    [ds, hs],
    [ws, ds],
    [ws, ds]
  ];
  const cells = faceSegs.reduce((sum, [su, sv]) => sum + su * sv, 0);
  const vertexCount = cells * 6;
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);
  let at = 0;
  for (let f = 0;f < FACES.length; f++) {
    const face = FACES[f];
    const [su, sv] = faceSegs[f];
    const hu = halfOf(face.u);
    const hv = halfOf(face.v);
    const hn = halfOf(face.n);
    for (let j = 0;j < sv; j++) {
      for (let i = 0;i < su; i++) {
        const corners = [
          [-1 + 2 * i / su, -1 + 2 * j / sv, i / su, j / sv],
          [-1 + 2 * (i + 1) / su, -1 + 2 * j / sv, (i + 1) / su, j / sv],
          [-1 + 2 * (i + 1) / su, -1 + 2 * (j + 1) / sv, (i + 1) / su, (j + 1) / sv],
          [-1 + 2 * i / su, -1 + 2 * (j + 1) / sv, i / su, (j + 1) / sv]
        ];
        const order = [0, 1, 2, 0, 2, 3];
        for (const c of order) {
          const [cp, cq, u, v] = corners[c];
          positions[at * 3] = face.n[0] * hn + face.u[0] * hu * cp + face.v[0] * hv * cq;
          positions[at * 3 + 1] = face.n[1] * hn + face.u[1] * hu * cp + face.v[1] * hv * cq;
          positions[at * 3 + 2] = face.n[2] * hn + face.u[2] * hu * cp + face.v[2] * hv * cq;
          normals[at * 3] = face.n[0];
          normals[at * 3 + 1] = face.n[1];
          normals[at * 3 + 2] = face.n[2];
          uvs[at * 2] = u;
          uvs[at * 2 + 1] = v;
          at++;
        }
      }
    }
  }
  return { positions, normals, uvs, vertexCount };
}
function emitFace(face, half, positions, normals, uvs, at) {
  const corners = CORNER_POS.map(([cp, cq]) => [
    (face.n[0] + face.u[0] * cp + face.v[0] * cq) * half,
    (face.n[1] + face.u[1] * cp + face.v[1] * cq) * half,
    (face.n[2] + face.u[2] * cp + face.v[2] * cq) * half
  ]);
  const order = [0, 1, 2, 0, 2, 3];
  for (const corner of order) {
    const [x, y, z] = corners[corner];
    positions[at * 3] = x;
    positions[at * 3 + 1] = y;
    positions[at * 3 + 2] = z;
    normals[at * 3] = face.n[0];
    normals[at * 3 + 1] = face.n[1];
    normals[at * 3 + 2] = face.n[2];
    const [u, v] = CORNER_UV[corner];
    uvs[at * 2] = u;
    uvs[at * 2 + 1] = v;
    at++;
  }
  return at;
}
// packages/prims/src/quad.ts
var CORNERS = [
  [-1, -1, 0, 1],
  [1, -1, 1, 1],
  [1, 1, 1, 0],
  [-1, 1, 0, 0]
];
var ORDER = [0, 1, 2, 0, 2, 3];
function quad() {
  const positions = new Float32Array(ORDER.length * 2);
  const uvs = new Float32Array(ORDER.length * 2);
  let at = 0;
  for (const corner of ORDER) {
    const [x, y, u, v] = CORNERS[corner];
    positions[at * 2] = x;
    positions[at * 2 + 1] = y;
    uvs[at * 2] = u;
    uvs[at * 2 + 1] = v;
    at++;
  }
  return { positions, uvs, vertexCount: ORDER.length };
}
// packages/prims/src/sphere.ts
function sphere(params = {}) {
  const radius = params.radius ?? 1;
  const radial = Math.max(3, Math.floor(params.widthSegments ?? 48));
  const bands = Math.max(2, Math.floor(params.heightSegments ?? 32));
  const quads = (bands - 1) * radial;
  const positions = new Float32Array(quads * 6 * 3);
  const normals = new Float32Array(quads * 6 * 3);
  const uvs = new Float32Array(quads * 6 * 2);
  let v = 0;
  const emit = (phi, theta, u, vv) => {
    const sinPhi = Math.sin(phi);
    const nx = sinPhi * Math.sin(theta);
    const ny = Math.cos(phi);
    const nz = sinPhi * Math.cos(theta);
    positions[v * 3] = nx * radius;
    positions[v * 3 + 1] = ny * radius;
    positions[v * 3 + 2] = nz * radius;
    normals[v * 3] = nx;
    normals[v * 3 + 1] = ny;
    normals[v * 3 + 2] = nz;
    uvs[v * 2] = u;
    uvs[v * 2 + 1] = vv;
    v++;
  };
  for (let j = 0;j < bands; j++) {
    const phi0 = j / bands * Math.PI;
    const phi1 = (j + 1) / bands * Math.PI;
    const northPole = j === 0;
    const southPole = j === bands - 1;
    for (let i = 0;i < radial; i++) {
      const t0 = i / radial * Math.PI * 2;
      const t1 = (i + 1) / radial * Math.PI * 2;
      const u0 = i / radial;
      const u1 = (i + 1) / radial;
      if (!southPole) {
        emit(phi1, t0, u0, (j + 1) / bands);
        emit(phi1, t1, u1, (j + 1) / bands);
        emit(phi0, t1, u1, j / bands);
      }
      if (!northPole) {
        emit(phi1, t0, u0, (j + 1) / bands);
        emit(phi0, t1, u1, j / bands);
        emit(phi0, t0, u0, j / bands);
      }
    }
  }
  return { positions, normals, uvs, vertexCount: v };
}
// packages/prims/src/plane.ts
function plane(params = {}) {
  const width = params.width ?? 1;
  const height = params.height ?? 1;
  const cellsX = Math.max(1, Math.floor(params.widthSegments ?? 1));
  const cellsZ = Math.max(1, Math.floor(params.heightSegments ?? 1));
  const halfW = width / 2;
  const halfH = height / 2;
  const stepX = width / cellsX;
  const stepZ = height / cellsZ;
  const quads = cellsX * cellsZ;
  const positions = new Float32Array(quads * 6 * 3);
  const normals = new Float32Array(quads * 6 * 3);
  const uvs = new Float32Array(quads * 6 * 2);
  let v = 0;
  const emit = (i, j) => {
    positions[v * 3] = -halfW + i * stepX;
    positions[v * 3 + 1] = 0;
    positions[v * 3 + 2] = -halfH + j * stepZ;
    normals[v * 3] = 0;
    normals[v * 3 + 1] = 1;
    normals[v * 3 + 2] = 0;
    uvs[v * 2] = i / cellsX;
    uvs[v * 2 + 1] = j / cellsZ;
    v++;
  };
  for (let j = 0;j < cellsZ; j++) {
    for (let i = 0;i < cellsX; i++) {
      emit(i, j);
      emit(i, j + 1);
      emit(i + 1, j + 1);
      emit(i, j);
      emit(i + 1, j + 1);
      emit(i + 1, j);
    }
  }
  return { positions, normals, uvs, vertexCount: v };
}
// packages/prims/src/cylinder.ts
function cylinder(params = {}) {
  const rTop = params.radiusTop ?? 1;
  const rBottom = params.radiusBottom ?? 1;
  const height = params.height ?? 2;
  const radial = Math.max(3, Math.floor(params.radialSegments ?? 48));
  const hSegs = Math.max(1, Math.floor(params.heightSegments ?? 1));
  const caps = params.openEnded !== true;
  const apex = rTop <= 0.000000001;
  const bottomApex = rBottom <= 0.000000001;
  const sideTris = apex && bottomApex ? 0 : radial * (2 * hSegs - (apex ? 1 : 0) - (bottomApex ? 1 : 0));
  const capTris = (caps && !apex ? radial : 0) + (caps && !bottomApex ? radial : 0);
  const vertexCount = (sideTris + capTris) * 3;
  const positions = new Float32Array(vertexCount * 3);
  const normals = new Float32Array(vertexCount * 3);
  const uvs = new Float32Array(vertexCount * 2);
  let v = 0;
  const dr = (rBottom - rTop) / height;
  const slopeLen = Math.hypot(1, dr);
  const nySide = dr / slopeLen;
  const nrSide = 1 / slopeLen;
  const emit = (x, y, z, nx, nyy, nz, u, vv) => {
    positions[v * 3] = x;
    positions[v * 3 + 1] = y;
    positions[v * 3 + 2] = z;
    normals[v * 3] = nx;
    normals[v * 3 + 1] = nyy;
    normals[v * 3 + 2] = nz;
    uvs[v * 2] = u;
    uvs[v * 2 + 1] = vv;
    v++;
  };
  for (let j = 0;j < hSegs; j++) {
    const v0 = j / hSegs;
    const v1 = (j + 1) / hSegs;
    const y0 = -height / 2 + v0 * height;
    const y1 = -height / 2 + v1 * height;
    const r0 = rBottom + (rTop - rBottom) * v0;
    const r1 = rBottom + (rTop - rBottom) * v1;
    for (let i = 0;i < radial; i++) {
      const a0 = i / radial * Math.PI * 2;
      const a1 = (i + 1) / radial * Math.PI * 2;
      const u0 = i / radial;
      const u1 = (i + 1) / radial;
      const c0 = Math.cos(a0), s0 = Math.sin(a0);
      const c1 = Math.cos(a1), s1 = Math.sin(a1);
      if (r0 > 0.000000001) {
        emit(r0 * c0, y0, r0 * s0, c0 * nrSide, nySide, s0 * nrSide, u0, v0);
        emit(r1 * c1, y1, r1 * s1, c1 * nrSide, nySide, s1 * nrSide, u1, v1);
        emit(r0 * c1, y0, r0 * s1, c1 * nrSide, nySide, s1 * nrSide, u1, v0);
      }
      if (r1 > 0.000000001) {
        emit(r0 * c0, y0, r0 * s0, c0 * nrSide, nySide, s0 * nrSide, u0, v0);
        emit(r1 * c0, y1, r1 * s0, c0 * nrSide, nySide, s0 * nrSide, u0, v1);
        emit(r1 * c1, y1, r1 * s1, c1 * nrSide, nySide, s1 * nrSide, u1, v1);
      }
    }
  }
  if (caps) {
    const yTop = height / 2;
    const yBot = -height / 2;
    if (!apex) {
      for (let i = 0;i < radial; i++) {
        const a0 = i / radial * Math.PI * 2;
        const a1 = (i + 1) / radial * Math.PI * 2;
        emit(0, yTop, 0, 0, 1, 0, 0.5, 0.5);
        emit(rTop * Math.cos(a1), yTop, rTop * Math.sin(a1), 0, 1, 0, 0.5 + 0.5 * Math.cos(a1), 0.5 + 0.5 * Math.sin(a1));
        emit(rTop * Math.cos(a0), yTop, rTop * Math.sin(a0), 0, 1, 0, 0.5 + 0.5 * Math.cos(a0), 0.5 + 0.5 * Math.sin(a0));
      }
    }
    if (!bottomApex) {
      for (let i = 0;i < radial; i++) {
        const a0 = i / radial * Math.PI * 2;
        const a1 = (i + 1) / radial * Math.PI * 2;
        emit(0, yBot, 0, 0, -1, 0, 0.5, 0.5);
        emit(rBottom * Math.cos(a0), yBot, rBottom * Math.sin(a0), 0, -1, 0, 0.5 + 0.5 * Math.cos(a0), 0.5 + 0.5 * Math.sin(a0));
        emit(rBottom * Math.cos(a1), yBot, rBottom * Math.sin(a1), 0, -1, 0, 0.5 + 0.5 * Math.cos(a1), 0.5 + 0.5 * Math.sin(a1));
      }
    }
  }
  return { positions, normals, uvs, vertexCount: v };
}
function cone(params = {}) {
  return cylinder({
    radiusTop: 0,
    radiusBottom: params.radius ?? 1,
    height: params.height ?? 2,
    radialSegments: params.radialSegments ?? 48,
    heightSegments: params.heightSegments ?? 1,
    openEnded: params.openEnded ?? false
  });
}
// packages/prims/src/capsule.ts
function capsule(params = {}) {
  const radius = params.radius ?? 0.6;
  const length = params.height ?? 1.2;
  const rr = Math.max(3, Math.floor(params.radialSegments ?? 32));
  const halfRings = Math.max(2, Math.floor(params.capSegments ?? 10));
  const half = length / 2;
  const ringCount = halfRings * 2 + 1;
  const triCount = 2 * rr * (ringCount - 2);
  const positions = new Float32Array(triCount * 3 * 3);
  const normals = new Float32Array(triCount * 3 * 3);
  const uvs = new Float32Array(triCount * 3 * 2);
  let v = 0;
  const ring = (k) => {
    const phi = k / (ringCount - 1) * Math.PI;
    const cosPhi = Math.cos(phi);
    const sinPhi = Math.sin(phi);
    const cy = cosPhi > 0 ? half : -half;
    return { sinPhi, cosPhi, y: cy + cosPhi * radius };
  };
  for (let k = 0;k < ringCount - 1; k++) {
    const a = ring(k);
    const b = ring(k + 1);
    const northPole = k === 0;
    const southPole = k === ringCount - 2;
    for (let i = 0;i < rr; i++) {
      const th0 = i / rr * Math.PI * 2;
      const th1 = (i + 1) / rr * Math.PI * 2;
      const u0 = i / rr;
      const u1 = (i + 1) / rr;
      const v0 = k / (ringCount - 1);
      const v1 = (k + 1) / (ringCount - 1);
      const c0 = Math.cos(th0), s0 = Math.sin(th0);
      const c1 = Math.cos(th1), s1 = Math.sin(th1);
      const ra = a.sinPhi * radius;
      const rb = b.sinPhi * radius;
      const emit = (px, py, pz, nx, ny, nz, u, vv) => {
        positions[v * 3] = px;
        positions[v * 3 + 1] = py;
        positions[v * 3 + 2] = pz;
        normals[v * 3] = nx;
        normals[v * 3 + 1] = ny;
        normals[v * 3 + 2] = nz;
        uvs[v * 2] = u;
        uvs[v * 2 + 1] = vv;
        v++;
      };
      if (!northPole) {
        emit(ra * c0, a.y, ra * s0, c0 * a.sinPhi, a.cosPhi, s0 * a.sinPhi, u0, v0);
        emit(ra * c1, a.y, ra * s1, c1 * a.sinPhi, a.cosPhi, s1 * a.sinPhi, u1, v0);
        emit(rb * c1, b.y, rb * s1, c1 * b.sinPhi, b.cosPhi, s1 * b.sinPhi, u1, v1);
      }
      if (!southPole) {
        emit(ra * c0, a.y, ra * s0, c0 * a.sinPhi, a.cosPhi, s0 * a.sinPhi, u0, v0);
        emit(rb * c1, b.y, rb * s1, c1 * b.sinPhi, b.cosPhi, s1 * b.sinPhi, u1, v1);
        emit(rb * c0, b.y, rb * s0, c0 * b.sinPhi, b.cosPhi, s0 * b.sinPhi, u0, v1);
      }
    }
  }
  return { positions, normals, uvs, vertexCount: v };
}
// packages/prims/src/torus.ts
function torus(params = {}) {
  const majorRadius = params.radius ?? 1;
  const tubeRadius = params.tube ?? 0.35;
  const tub = Math.max(3, Math.floor(params.tubularSegments ?? 64));
  const rad = Math.max(3, Math.floor(params.radialSegments ?? 24));
  const positions = new Float32Array(tub * rad * 6 * 3);
  const normals = new Float32Array(tub * rad * 6 * 3);
  const uvs = new Float32Array(tub * rad * 6 * 2);
  let v = 0;
  const emit = (theta, phi, u, vv) => {
    const cosPhi = Math.cos(phi);
    const sinPhi = Math.sin(phi);
    positions[v * 3] = Math.cos(theta) * (majorRadius + tubeRadius * cosPhi);
    positions[v * 3 + 1] = tubeRadius * sinPhi;
    positions[v * 3 + 2] = Math.sin(theta) * (majorRadius + tubeRadius * cosPhi);
    normals[v * 3] = Math.cos(theta) * cosPhi;
    normals[v * 3 + 1] = sinPhi;
    normals[v * 3 + 2] = Math.sin(theta) * cosPhi;
    uvs[v * 2] = u;
    uvs[v * 2 + 1] = vv;
    v++;
  };
  for (let i = 0;i < tub; i++) {
    const t0 = i / tub * Math.PI * 2;
    const t1 = (i + 1) / tub * Math.PI * 2;
    for (let j = 0;j < rad; j++) {
      const p0 = j / rad * Math.PI * 2;
      const p1 = (j + 1) / rad * Math.PI * 2;
      const u0 = i / tub;
      const u1 = (i + 1) / tub;
      const w0 = j / rad;
      const w1 = (j + 1) / rad;
      emit(t0, p0, u0, w0);
      emit(t0, p1, u0, w1);
      emit(t1, p1, u1, w1);
      emit(t0, p0, u0, w0);
      emit(t1, p1, u1, w1);
      emit(t1, p0, u1, w0);
    }
  }
  return { positions, normals, uvs, vertexCount: v };
}
function knotPoint(p, q, t, scale) {
  const r = 2 + Math.cos(q * t);
  return [Math.cos(p * t) * r * scale, Math.sin(q * t) * scale, Math.sin(p * t) * r * scale];
}
function torusKnot(params = {}) {
  const p = params.p ?? 2;
  const q = params.q ?? 3;
  const tubeRadius = params.tube ?? 0.3;
  const seg = Math.max(8, Math.floor(params.tubularSegments ?? 220));
  const rad = Math.max(3, Math.floor(params.radialSegments ?? 14));
  const scale = params.scale ?? 0.45;
  const positions = [];
  const normals = [];
  const uvs = [];
  let prevNormal = null;
  const frames = [];
  for (let i = 0;i < seg; i++) {
    const t = i / seg * Math.PI * 2;
    const tNext = (i + 1) / seg * Math.PI * 2;
    const a = knotPoint(p, q, t, scale);
    const b = knotPoint(p, q, tNext, scale);
    const tangent = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const tl = Math.hypot(tangent[0], tangent[1], tangent[2]) || 1;
    tangent[0] /= tl;
    tangent[1] /= tl;
    tangent[2] /= tl;
    let normal;
    if (prevNormal === null) {
      const up = Math.abs(tangent[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
      const d = up[1] * tangent[2] - up[2] * tangent[1];
      const e = up[2] * tangent[0] - up[0] * tangent[2];
      const f = up[0] * tangent[1] - up[1] * tangent[0];
      const nl = Math.hypot(d, e, f) || 1;
      normal = [d / nl, e / nl, f / nl];
    } else {
      const dot = prevNormal[0] * tangent[0] + prevNormal[1] * tangent[1] + prevNormal[2] * tangent[2];
      const nx = prevNormal[0] - dot * tangent[0];
      const ny = prevNormal[1] - dot * tangent[1];
      const nz = prevNormal[2] - dot * tangent[2];
      const nl = Math.hypot(nx, ny, nz) || 1;
      normal = [nx / nl, ny / nl, nz / nl];
    }
    prevNormal = normal;
    const binormal = [
      tangent[1] * normal[2] - tangent[2] * normal[1],
      tangent[2] * normal[0] - tangent[0] * normal[2],
      tangent[0] * normal[1] - tangent[1] * normal[0]
    ];
    frames.push({ tangent, normal, binormal });
  }
  const emit = (cx, cy, cz, nx, ny, nz, u, vv) => {
    positions.push(cx, cy, cz);
    normals.push(nx, ny, nz);
    uvs.push(u, vv);
  };
  for (let i = 0;i < seg; i++) {
    const f0 = frames[i];
    const f1 = frames[(i + 1) % seg];
    const c0 = knotPoint(p, q, i / seg * Math.PI * 2, scale);
    const c1 = knotPoint(p, q, (i + 1) / seg * Math.PI * 2, scale);
    for (let j = 0;j < rad; j++) {
      const a0 = j / rad * Math.PI * 2;
      const a1 = (j + 1) / rad * Math.PI * 2;
      const u0 = i / seg;
      const u1 = (i + 1) / seg;
      const w0 = j / rad;
      const w1 = (j + 1) / rad;
      const ring0 = (f, ang, c) => ({
        pos: [
          c[0] + (f.normal[0] * Math.cos(ang) + f.binormal[0] * Math.sin(ang)) * tubeRadius,
          c[1] + (f.normal[1] * Math.cos(ang) + f.binormal[1] * Math.sin(ang)) * tubeRadius,
          c[2] + (f.normal[2] * Math.cos(ang) + f.binormal[2] * Math.sin(ang)) * tubeRadius
        ],
        n: [
          f.normal[0] * Math.cos(ang) + f.binormal[0] * Math.sin(ang),
          f.normal[1] * Math.cos(ang) + f.binormal[1] * Math.sin(ang),
          f.normal[2] * Math.cos(ang) + f.binormal[2] * Math.sin(ang)
        ]
      });
      const v00 = ring0(f0, a0, c0);
      const v01 = ring0(f0, a1, c0);
      const v11 = ring0(f1, a1, c1);
      const v10 = ring0(f1, a0, c1);
      emit(v00.pos[0], v00.pos[1], v00.pos[2], v00.n[0], v00.n[1], v00.n[2], u0, w0);
      emit(v01.pos[0], v01.pos[1], v01.pos[2], v01.n[0], v01.n[1], v01.n[2], u0, w1);
      emit(v11.pos[0], v11.pos[1], v11.pos[2], v11.n[0], v11.n[1], v11.n[2], u1, w1);
      emit(v00.pos[0], v00.pos[1], v00.pos[2], v00.n[0], v00.n[1], v00.n[2], u0, w0);
      emit(v11.pos[0], v11.pos[1], v11.pos[2], v11.n[0], v11.n[1], v11.n[2], u1, w1);
      emit(v10.pos[0], v10.pos[1], v10.pos[2], v10.n[0], v10.n[1], v10.n[2], u1, w0);
    }
  }
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    uvs: new Float32Array(uvs),
    vertexCount: positions.length / 3
  };
}
// packages/prims/src/platonic.ts
function planarCornerUv(fan) {
  const a = fan[0];
  const b1 = fan[1];
  const c1 = fan[2];
  const ux = b1[0] - a[0], uy = b1[1] - a[1], uz = b1[2] - a[2];
  const wx = c1[0] - a[0], wy = c1[1] - a[1], wz = c1[2] - a[2];
  let nx = uy * wz - uz * wy;
  let ny = uz * wx - ux * wz;
  let nz = ux * wy - uy * wx;
  const len = Math.hypot(nx, ny, nz) || 1;
  nx /= len;
  ny /= len;
  nz /= len;
  const upX = Math.abs(ny) < 0.9 ? 0 : 1;
  const upY = Math.abs(ny) < 0.9 ? 1 : 0;
  let tx = upY * nz;
  let ty = -upX * nz;
  let tz = upX * ny - upY * nx;
  const tLen = Math.hypot(tx, ty, tz) || 1;
  tx /= tLen;
  ty /= tLen;
  tz /= tLen;
  const bx = ny * tz - nz * ty;
  const by = nz * tx - nx * tz;
  const bz = nx * ty - ny * tx;
  const us = [];
  const vs = [];
  let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
  for (const p of fan) {
    const du = p[0] * tx + p[1] * ty + p[2] * tz;
    const dv = p[0] * bx + p[1] * by + p[2] * bz;
    us.push(du);
    vs.push(dv);
    if (du < uMin)
      uMin = du;
    if (du > uMax)
      uMax = du;
    if (dv < vMin)
      vMin = dv;
    if (dv > vMax)
      vMax = dv;
  }
  const uSpan = Math.max(uMax - uMin, 0.000000001);
  const vSpan = Math.max(vMax - vMin, 0.000000001);
  return fan.map((_, k) => [(us[k] - uMin) / uSpan, (vs[k] - vMin) / vSpan]);
}
function subdivide(a, b, c, d, radius, project) {
  const onSphere = (p) => {
    if (!project)
      return p;
    const len = Math.hypot(p[0], p[1], p[2]);
    if (len < 0.000000000001)
      return p;
    return [p[0] / len * radius, p[1] / len * radius, p[2] / len * radius];
  };
  const out = [];
  const n = d + 1;
  const point = (i, j) => onSphere([
    a[0] + (b[0] - a[0]) * (i / n) + (c[0] - a[0]) * (j / n),
    a[1] + (b[1] - a[1]) * (i / n) + (c[1] - a[1]) * (j / n),
    a[2] + (b[2] - a[2]) * (i / n) + (c[2] - a[2]) * (j / n)
  ]);
  const bary = (i, j) => [i / n, j / n];
  for (let j = 0;j < n; j++) {
    for (let i = 0;i < n - j; i++) {
      const p00 = point(i, j);
      const p10 = point(i + 1, j);
      const p01 = point(i, j + 1);
      out.push({
        tri: [p00, p10, p01],
        w: [bary(i, j), bary(i + 1, j), bary(i, j + 1)]
      });
      if (i + 1 + j + 1 <= n) {
        const p11 = point(i + 1, j + 1);
        out.push({
          tri: [p10, p11, p01],
          w: [bary(i + 1, j), bary(i + 1, j + 1), bary(i, j + 1)]
        });
      }
    }
  }
  return out;
}
function flatFan(fan, radius, detail) {
  const positions = [];
  const normals = [];
  const uvs = [];
  const cornerUv = planarCornerUv(fan);
  const d = Math.max(0, Math.floor(detail));
  const project = d > 0;
  for (let i = 1;i < fan.length - 1; i++) {
    const a = fan[0];
    const b = fan[i];
    const c = fan[i + 1];
    const ua = cornerUv[0];
    const ub = cornerUv[i];
    const uc = cornerUv[i + 1];
    for (const { tri, w } of subdivide(a, b, c, d, radius, project)) {
      const [pa, pb, pc] = tri;
      const ex = pb[0] - pa[0], ey = pb[1] - pa[1], ez = pb[2] - pa[2];
      const fx = pc[0] - pa[0], fy = pc[1] - pa[1], fz = pc[2] - pa[2];
      let nx = ey * fz - ez * fy;
      let ny = ez * fx - ex * fz;
      let nz = ex * fy - ey * fx;
      const len = Math.hypot(nx, ny, nz);
      if (len > 0.000000000001) {
        nx /= len;
        ny /= len;
        nz /= len;
      }
      const uvOf = (k) => [
        ua[0] + (ub[0] - ua[0]) * w[k][0] + (uc[0] - ua[0]) * w[k][1],
        ua[1] + (ub[1] - ua[1]) * w[k][0] + (uc[1] - ua[1]) * w[k][1]
      ];
      const corners = tri;
      for (let k = 0;k < 3; k++) {
        const p = corners[k];
        positions.push(p[0], p[1], p[2]);
        normals.push(nx, ny, nz);
        const [u, vv] = uvOf(k);
        uvs.push(u, vv);
      }
    }
  }
  return { positions, normals, uvs };
}
function pack(parts) {
  const positions = [];
  const normals = [];
  const uvs = [];
  for (const part of parts) {
    positions.push(...part.positions);
    normals.push(...part.normals);
    uvs.push(...part.uvs);
  }
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    uvs: new Float32Array(uvs),
    vertexCount: positions.length / 3
  };
}
function polyhedron(faces, params) {
  const radius = params.radius ?? 1;
  const detail = params.detail ?? 0;
  return pack(faces.map((f) => flatFan(f, radius, detail)));
}
var TETRA = [
  [1, 1, 1],
  [1, -1, -1],
  [-1, 1, -1],
  [-1, -1, 1]
];
var TETRA_FACES = [
  [TETRA[0], TETRA[1], TETRA[2]],
  [TETRA[0], TETRA[3], TETRA[1]],
  [TETRA[0], TETRA[2], TETRA[3]],
  [TETRA[1], TETRA[3], TETRA[2]]
];
function tetrahedron(params = {}) {
  const radius = params.radius ?? 1;
  const s = radius / Math.sqrt(3);
  return polyhedron(TETRA_FACES.map((f) => f.map((v) => [v[0] * s, v[1] * s, v[2] * s])), { ...params, radius });
}
var OCTA_FACES = (() => {
  const v = [
    [1, 0, 0],
    [-1, 0, 0],
    [0, 1, 0],
    [0, -1, 0],
    [0, 0, 1],
    [0, 0, -1]
  ];
  return [
    [v[0], v[2], v[4]],
    [v[2], v[1], v[4]],
    [v[1], v[3], v[4]],
    [v[3], v[0], v[4]],
    [v[2], v[0], v[5]],
    [v[1], v[2], v[5]],
    [v[3], v[1], v[5]],
    [v[0], v[3], v[5]]
  ];
})();
function octahedron(params = {}) {
  const radius = params.radius ?? 1;
  return polyhedron(OCTA_FACES.map((f) => f.map((v) => [v[0] * radius, v[1] * radius, v[2] * radius])), params);
}
var ICO_FACES = (() => {
  const t = (1 + Math.sqrt(5)) / 2;
  const raw = [
    [-1, t, 0],
    [1, t, 0],
    [-1, -t, 0],
    [1, -t, 0],
    [0, -1, t],
    [0, 1, t],
    [0, -1, -t],
    [0, 1, -t],
    [t, 0, -1],
    [t, 0, 1],
    [-t, 0, -1],
    [-t, 0, 1]
  ];
  const v = raw.map((p) => {
    const len = Math.hypot(p[0], p[1], p[2]);
    return [p[0] / len, p[1] / len, p[2] / len];
  });
  return [
    [v[0], v[11], v[5]],
    [v[0], v[5], v[1]],
    [v[0], v[1], v[7]],
    [v[0], v[7], v[10]],
    [v[0], v[10], v[11]],
    [v[1], v[5], v[9]],
    [v[5], v[11], v[4]],
    [v[11], v[10], v[2]],
    [v[10], v[7], v[6]],
    [v[7], v[1], v[8]],
    [v[3], v[9], v[4]],
    [v[3], v[4], v[2]],
    [v[3], v[2], v[6]],
    [v[3], v[6], v[8]],
    [v[3], v[8], v[9]],
    [v[4], v[9], v[5]],
    [v[2], v[4], v[11]],
    [v[6], v[2], v[10]],
    [v[8], v[6], v[7]],
    [v[9], v[8], v[1]]
  ];
})();
function icosahedron(params = {}) {
  const radius = params.radius ?? 1;
  return polyhedron(ICO_FACES.map((f) => f.map((v) => [v[0] * radius, v[1] * radius, v[2] * radius])), { ...params, radius });
}
function dodecahedron(params = {}) {
  const radius = params.radius ?? 1;
  const vertices = [];
  const seen = new Set;
  for (const face of ICO_FACES) {
    for (const v of face) {
      const key = v.join(",");
      if (!seen.has(key)) {
        seen.add(key);
        vertices.push(v);
      }
    }
  }
  const dv = ICO_FACES.map((f) => {
    const c = [
      (f[0][0] + f[1][0] + f[2][0]) / 3,
      (f[0][1] + f[1][1] + f[2][1]) / 3,
      (f[0][2] + f[1][2] + f[2][2]) / 3
    ];
    const len = Math.hypot(c[0], c[1], c[2]) || 1;
    return [c[0] / len, c[1] / len, c[2] / len];
  });
  const dFaces = [];
  for (const c of vertices) {
    const ring = [];
    for (let f = 0;f < ICO_FACES.length; f++) {
      if (ICO_FACES[f].includes(c))
        ring.push(dv[f]);
    }
    if (ring.length !== 5) {
      throw new Error(`rune: prims — duality broken: an icosahedron vertex has ${ring.length} adjacent faces (expected 5)`);
    }
    const up = Math.abs(c[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
    const u = [
      up[1] * c[2] - up[2] * c[1],
      up[2] * c[0] - up[0] * c[2],
      up[0] * c[1] - up[1] * c[0]
    ];
    const uLen = Math.hypot(u[0], u[1], u[2]) || 1;
    const un = [u[0] / uLen, u[1] / uLen, u[2] / uLen];
    const w = [
      c[1] * un[2] - c[2] * un[1],
      c[2] * un[0] - c[0] * un[2],
      c[0] * un[1] - c[1] * un[0]
    ];
    const angleOf = (p) => {
      const du = p[0] * un[0] + p[1] * un[1] + p[2] * un[2];
      const dw = p[0] * w[0] + p[1] * w[1] + p[2] * w[2];
      return Math.atan2(dw, du);
    };
    ring.sort((a, b) => angleOf(a) - angleOf(b));
    dFaces.push(ring);
  }
  return polyhedron(dFaces.map((f) => f.map((v) => [v[0] * radius, v[1] * radius, v[2] * radius])), params);
}
// packages/prims/src/disk.ts
function disk(params = {}) {
  const radius = params.radius ?? 1;
  const seg = Math.max(3, Math.floor(params.segments ?? 48));
  const positions = [];
  const normals = [];
  const uvs = [];
  for (let i = 0;i < seg; i++) {
    const a0 = i / seg * Math.PI * 2;
    const a1 = (i + 1) / seg * Math.PI * 2;
    const c0 = Math.cos(a0), s0 = Math.sin(a0);
    const c1 = Math.cos(a1), s1 = Math.sin(a1);
    const tri = [
      [0, 0, 0.5, 0.5, 0],
      [c1 * radius, s1 * radius, 0.5 + 0.5 * c1, 0.5 + 0.5 * s1, 0],
      [c0 * radius, s0 * radius, 0.5 + 0.5 * c0, 0.5 + 0.5 * s0, 0]
    ];
    for (const [x, z, u, v] of tri) {
      positions.push(x, 0, z);
      normals.push(0, 1, 0);
      uvs.push(u, v);
    }
  }
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    uvs: new Float32Array(uvs),
    vertexCount: positions.length / 3
  };
}
function ring(params = {}) {
  const innerRadius = params.innerRadius ?? 0.5;
  const outerRadius = params.outerRadius ?? 1;
  const seg = Math.max(3, Math.floor(params.segments ?? 48));
  const positions = [];
  const normals = [];
  const uvs = [];
  for (let i = 0;i < seg; i++) {
    const a0 = i / seg * Math.PI * 2;
    const a1 = (i + 1) / seg * Math.PI * 2;
    const c0 = Math.cos(a0), s0 = Math.sin(a0);
    const c1 = Math.cos(a1), s1 = Math.sin(a1);
    const quad2 = [
      [c0 * innerRadius, s0 * innerRadius, i / seg, 0],
      [c1 * innerRadius, s1 * innerRadius, (i + 1) / seg, 0],
      [c1 * outerRadius, s1 * outerRadius, (i + 1) / seg, 1],
      [c0 * outerRadius, s0 * outerRadius, i / seg, 1]
    ];
    for (const k of [0, 1, 2, 0, 2, 3]) {
      const [x, z, u, v] = quad2[k];
      positions.push(x, 0, z);
      normals.push(0, 1, 0);
      uvs.push(u, v);
    }
  }
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    uvs: new Float32Array(uvs),
    vertexCount: positions.length / 3
  };
}
// packages/prims/src/noise.ts
function hash2i(x, y, seed) {
  let h = (x | 0) * 374761393 + (y | 0) * 668265263 + (seed | 0) * 2147483647;
  h = h ^ h >>> 13 | 0;
  h = Math.imul(h, 1274126177);
  h = (h ^ h >>> 16) >>> 0;
  return h / 4294967296;
}
function fade(t) {
  return t * t * t * (t * (t * 6 - 15) + 10);
}
function valueNoise2D(x, y, seed) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const tx = fade(x - xi);
  const ty = fade(y - yi);
  const v00 = hash2i(xi, yi, seed);
  const v10 = hash2i(xi + 1, yi, seed);
  const v01 = hash2i(xi, yi + 1, seed);
  const v11 = hash2i(xi + 1, yi + 1, seed);
  const a = v00 + (v10 - v00) * tx;
  const b = v01 + (v11 - v01) * tx;
  return a + (b - a) * ty;
}
function fbm2D(x, y, seed, octaves = 5, lacunarity = 2, gain = 0.5) {
  let sum = 0;
  let amplitude = 1;
  let norm = 0;
  let fx = x;
  let fy = y;
  for (let o = 0;o < octaves; o++) {
    sum += valueNoise2D(fx, fy, seed + o * 101) * amplitude;
    norm += amplitude;
    amplitude *= gain;
    fx *= lacunarity;
    fy *= lacunarity;
  }
  return norm > 0 ? sum / norm : 0;
}
function ridged2D(x, y, seed, octaves = 5, ridgePower = 1.3) {
  let sum = 0;
  let amplitude = 1;
  let norm = 0;
  let fx = x;
  let fy = y;
  for (let o = 0;o < octaves; o++) {
    const n = 1 - Math.abs(2 * valueNoise2D(fx, fy, seed + o * 131) - 1);
    sum += Math.pow(n, ridgePower) * amplitude;
    norm += amplitude;
    amplitude *= 0.5;
    fx *= 2;
    fy *= 2;
  }
  return norm > 0 ? sum / norm : 0;
}

// packages/prims/src/terrain.ts
function terrainGrid(size, segments, height, options = {}) {
  const amp = options.amplitude ?? 1;
  const cells = Math.max(1, Math.floor(segments));
  const vertsPerSide = cells + 1;
  const n = vertsPerSide * vertsPerSide;
  const heights = new Float32Array(n);
  for (let j = 0;j < vertsPerSide; j++) {
    for (let i = 0;i < vertsPerSide; i++) {
      const nx = i / cells * 2 - 1;
      const nz = j / cells * 2 - 1;
      heights[j * vertsPerSide + i] = height(nx, nz) * amp;
    }
  }
  let hMin = Infinity;
  let hMax = -Infinity;
  for (let k = 0;k < n; k++) {
    const h = heights[k];
    if (h < hMin)
      hMin = h;
    if (h > hMax)
      hMax = h;
  }
  return { heights, vertsPerSide, size, hMin, hMax };
}
function gridHeightSampler(grid) {
  const { heights, vertsPerSide, size } = grid;
  const cells = vertsPerSide - 1;
  const half = size / 2;
  const step = size / cells;
  const V = vertsPerSide;
  return (x, z) => {
    const gx = (x + half) / step;
    const gz = (z + half) / step;
    const i = Math.min(Math.max(Math.floor(gx), 0), cells - 1);
    const j = Math.min(Math.max(Math.floor(gz), 0), cells - 1);
    const fx = Math.min(Math.max(gx - i, 0), 1);
    const fz = Math.min(Math.max(gz - j, 0), 1);
    const hA = heights[j * V + i];
    if (fz > fx) {
      const hB = heights[(j + 1) * V + i];
      const hC2 = heights[(j + 1) * V + (i + 1)];
      return hA + (hB - hA) * fz + (hC2 - hB) * fx;
    }
    const hD = heights[j * V + (i + 1)];
    const hC = heights[(j + 1) * V + (i + 1)];
    return hA + (hD - hA) * fx + (hC - hD) * fz;
  };
}
function terrain(size, segments, height, options = {}) {
  const grid = terrainGrid(size, segments, height, options);
  const cells = grid.vertsPerSide - 1;
  const vertsPerSide = grid.vertsPerSide;
  const half = size / 2;
  const step = size / cells;
  const heights = grid.heights;
  const hMin = grid.hMin;
  const hMax = grid.hMax;
  const hSpan = Math.max(hMax - hMin, 0.000001);
  const at = (i, j) => heights[Math.min(Math.max(j, 0), cells) * vertsPerSide + Math.min(Math.max(i, 0), cells)];
  const normalAt = (i, j, out, o) => {
    const dhdx = i === 0 ? (at(1, j) - at(0, j)) / step : i === cells ? (at(cells, j) - at(cells - 1, j)) / step : (at(i + 1, j) - at(i - 1, j)) / (2 * step);
    const dhdz = j === 0 ? (at(i, 1) - at(i, 0)) / step : j === cells ? (at(i, cells) - at(i, cells - 1)) / step : (at(i, j + 1) - at(i, j - 1)) / (2 * step);
    const nx = -dhdx;
    const ny = 1;
    const nz = -dhdz;
    const len = Math.hypot(nx, ny, nz);
    out[o] = nx / len;
    out[o + 1] = ny / len;
    out[o + 2] = nz / len;
  };
  const quads = cells * cells;
  const positions = new Float32Array(quads * 6 * 3);
  const normals = new Float32Array(quads * 6 * 3);
  const uvs = new Float32Array(quads * 6 * 2);
  let v = 0;
  const emit = (i, j) => {
    const x = -half + i * step;
    const z = -half + j * step;
    const h = at(i, j);
    positions[v * 3] = x;
    positions[v * 3 + 1] = h;
    positions[v * 3 + 2] = z;
    normalAt(i, j, normals, v * 3);
    uvs[v * 2] = i / cells;
    uvs[v * 2 + 1] = (h - hMin) / hSpan;
    v++;
  };
  for (let j = 0;j < cells; j++) {
    for (let i = 0;i < cells; i++) {
      emit(i, j);
      emit(i, j + 1);
      emit(i + 1, j + 1);
      emit(i, j);
      emit(i + 1, j + 1);
      emit(i + 1, j);
    }
  }
  return { positions, normals, uvs, vertexCount: v };
}
function heightHills(seed = 7) {
  return (x, z) => fbm2D(x * 3, z * 3, seed, 5) - 0.5;
}
function heightRidged(seed = 11) {
  return (x, z) => {
    const r = ridged2D(x * 2.2, z * 2.2, seed, 6, 1.4);
    return (r - 0.45) * 1.6;
  };
}
function heightIsland(seed = 3) {
  return (x, z) => {
    const d = Math.hypot(x, z);
    const falloff = 1 - Math.min(1, Math.pow(d, 2.2));
    const hills = fbm2D(x * 2.5, z * 2.5, seed, 5);
    return (hills * 1.2 - 0.25) * falloff - (1 - falloff) * 0.15;
  };
}
function heightDunes(seed = 5) {
  return (x, z) => {
    const warp = fbm2D(x * 2, z * 2, seed, 3) * 0.8;
    const ridge = Math.abs(Math.sin((x * 4 + warp * 2.5 + z * 0.6) * Math.PI));
    const soft = fbm2D(x * 5, z * 5, seed + 91, 2) * 0.25;
    return ridge * 0.9 + soft - 0.45;
  };
}
function heightCanyon(seed = 9) {
  return (x, z) => {
    const base = fbm2D(x * 2, z * 2, seed, 4);
    const steps = 6;
    const q = Math.floor(base * steps) / steps;
    const cliff = base - q;
    const terrace = q + Math.pow(cliff * steps, 4) / steps;
    return (terrace - 0.45) * 1.3;
  };
}
function heightVolcano(seed = 13) {
  return (x, z) => {
    const d = Math.hypot(x, z);
    const rim = 0.55;
    const rough = fbm2D(x * 4, z * 4, seed, 4) * 0.18;
    let profile;
    if (d >= rim) {
      profile = Math.max(0, 1 - (d - rim) / (1 - rim));
    } else {
      profile = 1 - Math.pow(1 - d / rim, 1.6) * 0.8;
    }
    return profile * 0.9 + rough - 0.12;
  };
}
var terrainPresets = {
  hills: { label: "Hills", height: heightHills, amplitude: 1, note: "fBm value noise: soft mounds, 5 octaves" },
  ridged: { label: "Ridges", height: heightRidged, amplitude: 1, note: "ridged multifractal: sharp ridges 1−|2n−1|" },
  island: { label: "Island", height: heightIsland, amplitude: 1.4, note: "hills × radial falloff: beach → mountains" },
  dunes: { label: "Dunes", height: heightDunes, amplitude: 0.8, note: "anisotropic |sin| ridges warped by noise" },
  canyon: { label: "Canyon", height: heightCanyon, amplitude: 1.2, note: "fBm step terraces: table plateaus" },
  volcano: { label: "Volcano", height: heightVolcano, amplitude: 1.5, note: "a cone with a crater + a noisy rim" }
};

// packages/prims/src/adaptive.ts
function tileResolution(dist, p) {
  const { maxSegments, minSegments, lodBias, tileSize } = p;
  const rel = Math.max(dist, 0.000001) / (lodBias * tileSize);
  const level = Math.max(0, Math.ceil(Math.log2(rel)));
  const res = Math.max(minSegments, maxSegments >> level);
  return Math.min(res, maxSegments);
}
function createAdaptiveTerrain(params) {
  const amplitude = params.amplitude ?? 1;
  const tileSize = Math.max(0.5, params.tileSize ?? 4);
  const radius = Math.max(tileSize, params.radius ?? 24);
  const maxSegments = clampPow2(params.maxSegments ?? 32);
  const minSegments = clampPow2(Math.min(params.minSegments ?? 4, maxSegments));
  const skirtDepth = params.skirtDepth ?? 0.4;
  const lodBias = params.lodBias ?? 2.6;
  const heightFn = params.heightFn;
  const hNorm = (h) => {
    const t = (h / amplitude + 1) / 2;
    return t < 0 ? 0 : t > 1 ? 1 : t;
  };
  let geometry;
  let rebuilds = 1;
  let tiles = 0;
  let lastMs = 0;
  let lastX = 0;
  let lastZ = 0;
  let levelCounts = [];
  geometry = build(0, 0);
  tiles = countTiles2();
  function clampPow2(v) {
    const n = Math.max(2, Math.floor(v));
    let pow = 2;
    while (pow < n)
      pow *= 2;
    return pow;
  }
  function tilesFor(camX, camZ) {
    const span = Math.ceil(radius / tileSize);
    const cx = Math.round(camX / tileSize);
    const cz = Math.round(camZ / tileSize);
    const result = [];
    for (let iz = cz - span;iz <= cz + span; iz++) {
      for (let ix = cx - span;ix <= cx + span; ix++) {
        const centerX = (ix + 0.5) * tileSize;
        const centerZ = (iz + 0.5) * tileSize;
        const dist = Math.hypot(centerX - camX, centerZ - camZ);
        if (dist > radius)
          continue;
        result.push({ ix, iz, res: tileResolution(dist, { maxSegments, minSegments, lodBias, tileSize }) });
      }
    }
    return result;
  }
  function countTiles2(camX = 0, camZ = 0) {
    return tilesFor(camX, camZ).length;
  }
  function build(camX, camZ) {
    const t0 = performance.now();
    const tileList = tilesFor(camX, camZ);
    let quadCount = 0;
    for (const tile of tileList) {
      quadCount += tile.res * tile.res + (skirtDepth > 0 ? 4 * tile.res : 0);
    }
    const positions = new Float32Array(quadCount * 6 * 3);
    const normals = new Float32Array(quadCount * 6 * 3);
    const uvs = new Float32Array(quadCount * 6 * 2);
    const cursor = { v: 0 };
    levelCounts = [];
    const maxLevel = Math.max(1, Math.log2(maxSegments / minSegments));
    for (const tile of tileList) {
      const level = Math.round(Math.log2(maxSegments / tile.res));
      while (levelCounts.length <= level)
        levelCounts.push(0);
      levelCounts[level] = (levelCounts[level] ?? 0) + 1;
      emitTile(tile, positions, normals, uvs, cursor, level / maxLevel);
    }
    lastMs = performance.now() - t0;
    tiles = tileList.length;
    lastX = camX;
    lastZ = camZ;
    return { positions, normals, uvs, vertexCount: cursor.v };
  }
  function emitTile(tile, positions, normals, uvs, cursor, lodNorm) {
    const res = tile.res;
    const step = tileSize / res;
    const x0 = tile.ix * tileSize;
    const z0 = tile.iz * tileSize;
    const dim = res + 3;
    const heights = new Float32Array(dim * dim);
    for (let j = 0;j < dim; j++) {
      const wz = z0 + (j - 1) * step;
      for (let i = 0;i < dim; i++) {
        const wx = x0 + (i - 1) * step;
        heights[j * dim + i] = heightFn(wx, wz) * amplitude;
      }
    }
    const at = (i, j) => heights[(j + 1) * dim + (i + 1)];
    const emit = (i, j, yOverride, nOverride) => {
      const v = cursor.v;
      const h = yOverride ?? at(i, j);
      positions[v * 3] = x0 + i * step;
      positions[v * 3 + 1] = h;
      positions[v * 3 + 2] = z0 + j * step;
      if (nOverride !== undefined) {
        normals[v * 3] = nOverride[0];
        normals[v * 3 + 1] = nOverride[1];
        normals[v * 3 + 2] = nOverride[2];
      } else {
        const dhdx = (at(i + 1, j) - at(i - 1, j)) / (2 * step);
        const dhdz = (at(i, j + 1) - at(i, j - 1)) / (2 * step);
        let nx = -dhdx;
        const ny = 1;
        let nz = -dhdz;
        const len = Math.hypot(nx, ny, nz);
        nx /= len;
        nz /= len;
        normals[v * 3] = nx;
        normals[v * 3 + 1] = ny / len;
        normals[v * 3 + 2] = nz;
      }
      uvs[v * 2] = lodNorm;
      uvs[v * 2 + 1] = hNorm(h);
      cursor.v = v + 1;
    };
    for (let j = 0;j < res; j++) {
      for (let i = 0;i < res; i++) {
        emit(i, j);
        emit(i, j + 1);
        emit(i + 1, j + 1);
        emit(i, j);
        emit(i + 1, j + 1);
        emit(i + 1, j);
      }
    }
    if (skirtDepth <= 0)
      return;
    const drop = skirtDepth * amplitude;
    const down = (i, j, n) => {
      emit(i, j, at(i, j) - drop, n);
    };
    const skirt = (count, edgeA, edgeB, reverse) => {
      for (let k = 0;k < count; k++) {
        const k0 = reverse ? k + 1 : k;
        const k1 = reverse ? k : k + 1;
        edgeA(k0);
        edgeA(k1);
        edgeB(k1);
        edgeA(k0);
        edgeB(k1);
        edgeB(k0);
      }
    };
    skirt(res, (k) => emit(0, k), (k) => down(0, k, [-1, 0, 0]), true);
    skirt(res, (k) => emit(res, k), (k) => down(res, k, [1, 0, 0]), false);
    skirt(res, (k) => emit(k, 0), (k) => down(k, 0, [0, 0, -1]), false);
    skirt(res, (k) => emit(k, res), (k) => down(k, res, [0, 0, 1]), true);
  }
  return {
    get geometry() {
      return geometry;
    },
    update(camX, camZ) {
      if (Math.hypot(camX - lastX, camZ - lastZ) < tileSize / 2)
        return false;
      geometry = build(camX, camZ);
      rebuilds++;
      return true;
    },
    get rebuilds() {
      return rebuilds;
    },
    get tiles() {
      return tiles;
    },
    get lastMs() {
      return lastMs;
    },
    get center() {
      return { x: lastX, z: lastZ };
    },
    get levelCounts() {
      return levelCounts;
    }
  };
}
function worldHills(seed = 7) {
  return (x, z) => fbm2D(x * 0.3, z * 0.3, seed, 5) - 0.5;
}
function worldRidged(seed = 11) {
  return (x, z) => (ridged2D(x * 0.22, z * 0.22, seed, 6, 1.4) - 0.45) * 1.2;
}
function worldDunes(seed = 5) {
  return (x, z) => {
    const warp = fbm2D(x * 0.2, z * 0.2, seed, 3) * 0.8;
    const ridge = Math.abs(Math.sin((x * 0.55 + warp * 1.8 + z * 0.18) * Math.PI));
    const soft = fbm2D(x * 0.6, z * 0.6, seed + 91, 2) * 0.25;
    return ridge * 0.7 + soft - 0.35;
  };
}
function worldCanyon(seed = 9) {
  return (x, z) => {
    const base = fbm2D(x * 0.18, z * 0.18, seed, 4);
    const steps = 6;
    const q = Math.floor(base * steps) / steps;
    const cliff = base - q;
    const terrace = q + Math.pow(cliff * steps, 4) / steps;
    return (terrace - 0.45) * 1.1;
  };
}
function worldIsland(seed = 3) {
  return (x, z) => {
    const d = Math.hypot(x, z);
    const falloff = 1 - Math.min(1, Math.pow(d / 10, 2.2));
    const hills = fbm2D(x * 0.3, z * 0.3, seed, 5);
    return (hills * 1.2 - 0.25) * falloff - (1 - falloff) * 0.35;
  };
}
var adaptivePresets = {
  hills: { label: "Hills", height: worldHills, amplitude: 1, note: "fBm over the world: LOD rings around the camera, skirts at seams" },
  ridged: { label: "Ridges", height: worldRidged, amplitude: 1.1, note: "ridged ridges: sharp peaks fade into coarse far rings" },
  island: { label: "Island", height: worldIsland, amplitude: 1.3, note: "radial falloff: an ocean up to the fog — you can see LOD muting the distance" },
  dunes: { label: "Dunes", height: worldDunes, amplitude: 0.6, note: "anisotropic ridges: skirts hold the seams under displace" },
  canyon: { label: "Canyon", height: worldCanyon, amplitude: 1, note: "step terraces: flat plateaus read at any LOD" }
};

// packages/prims/src/registry.ts
function segmentValue(base, k, min, max) {
  return Math.max(min, Math.min(max, Math.round(base * k)));
}
var TERRAIN_SIZE = 2.4;
function terrainEntry(id, presetKey, note) {
  const preset = terrainPresets[presetKey];
  return {
    id,
    label: preset.label,
    group: "Terrains",
    note,
    offsetY: -0.25,
    dist: 3.4,
    params: [
      { key: "seed", label: "Relief seed", min: 1, max: 999, step: 1, def: 7, integer: true },
      { key: "amp", label: "Amplitude", min: 0.4, max: 2.5, step: 0.1, def: preset.amplitude },
      { key: "segs", label: "Segments", min: 16, max: 256, step: 8, def: 96, segment: true }
    ],
    make: (v, _k) => terrain(TERRAIN_SIZE, v.segs ?? 96, preset.height(v.seed ?? 7), { amplitude: v.amp ?? preset.amplitude })
  };
}
function adaptiveEntry(id, presetKey, note) {
  const preset = adaptivePresets[presetKey];
  return {
    id,
    label: preset.label,
    group: "Adaptive relief",
    note,
    offsetY: -0.2,
    dist: 7.5,
    params: [
      { key: "seed", label: "Relief seed", min: 1, max: 999, step: 1, def: 7, integer: true },
      { key: "amp", label: "Amplitude", min: 0.3, max: 2.5, step: 0.1, def: preset.amplitude },
      { key: "radius", label: "Build radius", min: 8, max: 48, step: 4, def: 20, integer: true },
      { key: "tile", label: "Tile size", min: 2, max: 8, step: 1, def: 4, integer: true },
      { key: "maxSeg", label: "Max segments", min: 8, max: 64, step: 8, def: 24, segment: true },
      { key: "skirt", label: "Skirts at seams", min: 0, max: 1, step: 1, def: 1, bool: true }
    ],
    make: (v, k) => {
      return createAdaptiveTerrain({
        heightFn: preset.height(v.seed ?? 7),
        amplitude: v.amp ?? preset.amplitude,
        radius: v.radius ?? 20,
        tileSize: v.tile ?? 4,
        maxSegments: v.maxSeg ?? 24,
        skirtDepth: (v.skirt ?? 1) > 0.5 ? 0.4 : 0
      }).geometry;
    },
    adaptive: (v) => ({
      heightFn: preset.height(v.seed ?? 7),
      amplitude: v.amp ?? preset.amplitude,
      radius: v.radius ?? 20,
      tileSize: v.tile ?? 4,
      maxSegments: v.maxSeg ?? 24,
      skirtDepth: (v.skirt ?? 1) > 0.5 ? 0.4 : 0
    })
  };
}
var RAW_SHAPES = [
  {
    id: "box",
    label: "Box",
    group: "Basic",
    note: "width×height×depth, SEGMENTS PER FACE (like three.js BoxGeometry)",
    params: [
      { key: "width", label: "Width X", min: 0.4, max: 2.5, step: 0.05, def: 1.4 },
      { key: "height", label: "Height Y", min: 0.4, max: 2.5, step: 0.05, def: 1.4 },
      { key: "depth", label: "Depth Z", min: 0.4, max: 2.5, step: 0.05, def: 1.4 },
      { key: "segX", label: "Segments X", min: 1, max: 24, step: 1, def: 6, segment: true },
      { key: "segY", label: "Segments Y", min: 1, max: 24, step: 1, def: 6, segment: true },
      { key: "segZ", label: "Segments Z", min: 1, max: 24, step: 1, def: 6, segment: true }
    ],
    make: (v) => box({
      width: v.width,
      height: v.height,
      depth: v.depth,
      widthSegments: v.segX,
      heightSegments: v.segY,
      depthSegments: v.segZ
    })
  },
  {
    id: "plane",
    label: "Plane",
    group: "Basic",
    note: "A width×height rectangle with INDEPENDENT segments per axis, +Y normal",
    params: [
      { key: "width", label: "Width X", min: 0.5, max: 4, step: 0.1, def: 2.2 },
      { key: "height", label: "Depth Z", min: 0.5, max: 4, step: 0.1, def: 1.6 },
      { key: "segX", label: "Segments X", min: 1, max: 96, step: 1, def: 24, segment: true },
      { key: "segY", label: "Segments Z", min: 1, max: 96, step: 1, def: 16, segment: true }
    ],
    make: (v) => plane({
      width: v.width,
      height: v.height,
      widthSegments: v.segX,
      heightSegments: v.segY
    })
  },
  {
    id: "sphere",
    label: "Sphere",
    group: "Basic",
    note: "UV sphere: widthSegments × heightSegments (like SphereGeometry), poles without holes",
    params: [
      { key: "radius", label: "Radius", min: 0.5, max: 2, step: 0.05, def: 1 },
      { key: "segW", label: "Segments (longitude)", min: 8, max: 256, step: 4, def: 48, segment: true },
      { key: "segH", label: "Bands (latitude)", min: 4, max: 128, step: 2, def: 32, segment: true }
    ],
    make: (v) => sphere({
      radius: v.radius,
      widthSegments: v.segW,
      heightSegments: v.segH
    })
  },
  {
    id: "cylinder",
    label: "Cylinder",
    group: "Basic",
    note: "A truncated cone with caps; rTop=0 — a cone; openEnded — without caps",
    params: [
      { key: "rTop", label: "Top radius", min: 0, max: 1.2, step: 0.05, def: 0.7 },
      { key: "rBot", label: "Bottom radius", min: 0.3, max: 1.2, step: 0.05, def: 0.9 },
      { key: "height", label: "Height", min: 0.6, max: 2.6, step: 0.1, def: 1.8 },
      { key: "segR", label: "Segments (around)", min: 3, max: 256, step: 1, def: 48, segment: true },
      { key: "segH", label: "Bands (height)", min: 1, max: 32, step: 1, def: 1, segment: true },
      { key: "open", label: "No caps (openEnded)", min: 0, max: 1, step: 1, def: 0, bool: true }
    ],
    make: (v) => cylinder({
      radiusTop: v.rTop,
      radiusBottom: v.rBot,
      height: v.height,
      radialSegments: v.segR,
      heightSegments: v.segH,
      openEnded: (v.open ?? 0) > 0.5
    })
  },
  {
    id: "cone",
    label: "Cone",
    group: "Basic",
    note: "An apex without degenerate triangles; openEnded — without the base",
    params: [
      { key: "radius", label: "Radius", min: 0.4, max: 1.2, step: 0.05, def: 0.9 },
      { key: "height", label: "Height", min: 0.8, max: 2.6, step: 0.1, def: 1.8 },
      { key: "segR", label: "Segments (around)", min: 3, max: 256, step: 1, def: 48, segment: true },
      { key: "segH", label: "Bands (height)", min: 1, max: 32, step: 1, def: 1, segment: true },
      { key: "open", label: "Without the base", min: 0, max: 1, step: 1, def: 0, bool: true }
    ],
    make: (v) => cone({
      radius: v.radius,
      height: v.height,
      radialSegments: v.segR,
      heightSegments: v.segH,
      openEnded: (v.open ?? 0) > 0.5
    })
  },
  {
    id: "capsule",
    label: "Capsule",
    group: "Basic",
    note: "Cylinder + hemispheres (height — the cylindrical part, as in three.js)",
    params: [
      { key: "radius", label: "Radius", min: 0.25, max: 0.9, step: 0.05, def: 0.55 },
      { key: "height", label: "Body length", min: 0.4, max: 1.8, step: 0.05, def: 1.1 },
      { key: "segR", label: "Segments (around)", min: 3, max: 128, step: 1, def: 40, segment: true },
      { key: "segH", label: "Bands per hemisphere", min: 2, max: 64, step: 1, def: 12, segment: true }
    ],
    make: (v) => capsule({
      radius: v.radius,
      height: v.height,
      radialSegments: v.segR,
      capSegments: v.segH
    })
  },
  {
    id: "torus",
    label: "Torus",
    group: "Curves",
    note: "A tube of tube around a radius ring; radial — around the tube, tubular — around the axis",
    params: [
      { key: "radius", label: "Ring radius", min: 0.6, max: 1.5, step: 0.05, def: 1 },
      { key: "tube", label: "Tube radius", min: 0.12, max: 0.6, step: 0.02, def: 0.38 },
      { key: "segR", label: "Tube segments", min: 3, max: 96, step: 1, def: 28, segment: true },
      { key: "segT", label: "Ring segments", min: 8, max: 256, step: 4, def: 64, segment: true }
    ],
    make: (v) => torus({
      radius: v.radius,
      tube: v.tube,
      radialSegments: v.segR,
      tubularSegments: v.segT
    })
  },
  {
    id: "knot",
    label: "Knot (p,q)",
    group: "Curves",
    note: "A torus knot: p windings × q loops; change p/q — the knot reconfigures",
    dist: 4.6,
    params: [
      { key: "p", label: "p (windings)", min: 1, max: 5, step: 1, def: 2, integer: true },
      { key: "q", label: "q (loops)", min: 2, max: 7, step: 1, def: 3, integer: true },
      { key: "tube", label: "Tube radius", min: 0.08, max: 0.4, step: 0.02, def: 0.26 },
      { key: "scale", label: "Scale", min: 0.25, max: 0.8, step: 0.05, def: 0.45 },
      { key: "segT", label: "Curve segments", min: 16, max: 640, step: 8, def: 220, segment: true },
      { key: "segR", label: "Tube segments", min: 3, max: 32, step: 1, def: 14, segment: true }
    ],
    make: (v) => torusKnot({
      p: Math.round(v.p ?? 2),
      q: Math.round(v.q ?? 3),
      tube: v.tube,
      scale: v.scale,
      tubularSegments: v.segT,
      radialSegments: v.segR
    })
  },
  {
    id: "tetra",
    label: "Tetrahedron",
    group: "Platonic",
    note: "4 faces, flat shading; detail — subdivision with projection onto the sphere",
    params: [
      { key: "radius", label: "Radius", min: 0.6, max: 1.6, step: 0.05, def: 1.1 },
      { key: "detail", label: "Detail (subdivision)", min: 0, max: 4, step: 1, def: 0, integer: true }
    ],
    make: (v) => tetrahedron({ radius: v.radius, detail: v.detail })
  },
  {
    id: "octa",
    label: "Octahedron",
    group: "Platonic",
    note: "8 faces; detail ≥ 1 — a geodesic sphere from the octahedron",
    params: [
      { key: "radius", label: "Radius", min: 0.6, max: 1.6, step: 0.05, def: 1.1 },
      { key: "detail", label: "Detail (subdivision)", min: 0, max: 4, step: 1, def: 0, integer: true }
    ],
    make: (v) => octahedron({ radius: v.radius, detail: v.detail })
  },
  {
    id: "icosa",
    label: "Icosahedron",
    group: "Platonic",
    note: "20 faces; detail 1/2/3 — geodesic spheres with 80/320/1280 faces",
    params: [
      { key: "radius", label: "Radius", min: 0.6, max: 1.6, step: 0.05, def: 1.1 },
      { key: "detail", label: "Detail (subdivision)", min: 0, max: 4, step: 1, def: 0, integer: true }
    ],
    make: (v) => icosahedron({ radius: v.radius, detail: v.detail })
  },
  {
    id: "dodeca",
    label: "Dodecahedron",
    group: "Platonic",
    note: "12 pentagonal faces (dual to the icosahedron); detail — a sphere-dodeca",
    params: [
      { key: "radius", label: "Radius", min: 0.6, max: 1.6, step: 0.05, def: 1.1 },
      { key: "detail", label: "Detail (subdivision)", min: 0, max: 3, step: 1, def: 0, integer: true }
    ],
    make: (v) => dodecahedron({ radius: v.radius, detail: v.detail })
  },
  {
    id: "disk",
    label: "Disk",
    group: "Other",
    note: "A circle in the XZ plane, +Y normal (CircleGeometry)",
    params: [
      { key: "radius", label: "Radius", min: 0.5, max: 1.6, step: 0.05, def: 1.1 },
      { key: "segs", label: "Segments", min: 3, max: 256, step: 1, def: 64, segment: true }
    ],
    make: (v) => disk({ radius: v.radius, segments: v.segs })
  },
  {
    id: "ring",
    label: "Ring",
    group: "Other",
    note: "Annulus — a flat washer (RingGeometry)",
    params: [
      { key: "inner", label: "Inner R", min: 0.2, max: 0.9, step: 0.05, def: 0.55 },
      { key: "outer", label: "Outer R", min: 0.8, max: 1.6, step: 0.05, def: 1.1 },
      { key: "segs", label: "Segments", min: 3, max: 256, step: 1, def: 64, segment: true }
    ],
    make: (v) => ring({ innerRadius: v.inner, outerRadius: v.outer, segments: v.segs })
  },
  terrainEntry("t-hills", "hills", "A single plane with a heightmap (fBm): the base of the adaptive relief"),
  terrainEntry("t-ridged", "ridged", "Ridged multifractal: sharp ridges"),
  terrainEntry("t-island", "island", "Hills × radial falloff: beach → mountains"),
  terrainEntry("t-dunes", "dunes", "Anisotropic |sin| ridges, wind-blown sands"),
  terrainEntry("t-canyon", "canyon", "Step terraces: table plateaus"),
  terrainEntry("t-volcano", "volcano", "A cone with a crater + a noisy rim"),
  adaptiveEntry("a-hills", "hills", "LOD tiles around the camera: near ones detailed, far ones coarse; skirts at seams"),
  adaptiveEntry("a-ridged", "ridged", "Ridges in LOD rings — sharp ridges fade in the distance"),
  adaptiveEntry("a-island", "island", "An island in an ocean up to the fog: you can see the distance being muted by LOD"),
  adaptiveEntry("a-dunes", "dunes", "Dunes: tile seams keep their skirts under displacement"),
  adaptiveEntry("a-canyon", "canyon", "Canyon: flat plateaus read at any LOD level")
];
var SHAPES = RAW_SHAPES.map(withDetail);
function withDetail(shape) {
  const segParams = shape.params.filter((p) => p.segment === true);
  if (segParams.length === 0)
    return shape;
  const baseMake = shape.make;
  return {
    ...shape,
    make: (values, k) => {
      if (k === 1)
        return baseMake(values, k);
      const scaled = { ...values };
      for (const p of segParams) {
        scaled[p.key] = segmentValue(values[p.key] ?? p.def, k, p.min, p.max);
      }
      return baseMake(scaled, 1);
    }
  };
}
// packages/prims/src/quadtree.ts
var PATCH_CELLS = 32;
var PATCH_VERTEX_COUNT = (PATCH_CELLS + 3) * (PATCH_CELLS + 3);
var PATCH_TRIANGLE_COUNT = (PATCH_CELLS + 2) * (PATCH_CELLS + 2) * 2;
var PATCH_WIRE_EDGE_COUNT = PATCH_CELLS * (PATCH_CELLS + 1) * 2;
var MAX_INSTANCES = 2048;
var LEAF_STACK_CAP = 320;
var leafStack = new Float64Array(LEAF_STACK_CAP * 3);
var leafInstances = new Float32Array(MAX_INSTANCES * 4);

// packages/prims/src/terrainQuadtree.ts
function terrainHills(seed = 7) {
  return (x, z) => fbm2D(x / 900, z / 900, seed, 5) * 34;
}
function terrainRidges(seed = 11) {
  return (x, z) => ridged2D(x / 1100, z / 1100, seed, 5) * 90;
}
function terrainDunes(seed = 5) {
  return (x, z) => Math.abs(Math.sin(x / 260 + fbm2D(x / 2000, z / 2000, seed, 2) * 2)) * 14 + fbm2D(x / 700, z / 700, seed + 1, 3) * 5;
}
function terrainCanyon(seed = 9) {
  const terrace = (v) => Math.round(v * 6) / 6;
  return (x, z) => terrace(fbm2D(x / 1500, z / 1500, seed, 4)) * 120 + fbm2D(x / 300, z / 300, seed + 2, 3) * 6;
}
var terrainQuadtreePresets = [
  { id: "hills", label: "Hills", note: "fBm 5 octaves, amplitude 34 m", heightFn: terrainHills(), amplitude: 34 },
  { id: "ridges", label: "Ridges", note: "ridged fBm, amplitude 90 m", heightFn: terrainRidges(), amplitude: 90 },
  { id: "dunes", label: "Dunes", note: "anisotropic ridges, amplitude 19 m", heightFn: terrainDunes(), amplitude: 19 },
  { id: "canyon", label: "Canyon", note: "terraces with cliffs", heightFn: terrainCanyon(), amplitude: 126 }
];
// packages/gl/src/surface.ts
init_src();
var FULLSCREEN_QUAD = quad();
function surfaceFormatToGl(format) {
  switch (format) {
    case "rgba8unorm":
    case "canvas":
      return "rgba8";
    case "rgba16float":
      return "rgba16f";
    case "rgba32float":
      return "rgba32f";
    case "r32float":
      return "r32f";
    default:
      return;
  }
}
var PASS_VERT_GLSL = `#version 300 es
layout(location = 0) in vec2 position;
layout(location = 1) in vec2 uv;
out vec2 v_uv;
void main() {
  v_uv = uv;
  gl_Position = vec4(position, 0.0, 1.0);
}`;
var PASS_VERT_WGSL = `struct RunePassVsOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) uv : vec2<f32>,
}
@vertex
fn vsMain(
  @location(0) position : vec2<f32>,
  @location(1) uv : vec2<f32>,
) -> RunePassVsOut {
  var out : RunePassVsOut;
  out.pos = vec4<f32>(position, 0.0, 1.0);
  out.uv = uv;
  return out;
}
`;
function withTarget(command, targetId, clear) {
  const clearFlag = clear ? 1 : 0;
  return {
    id: command.id,
    record(props, frameCtx, writer) {
      writer.emit(OpCode.BindTarget, targetId, clearFlag, 0, 0);
      command.record(props, frameCtx, writer);
    }
  };
}
var BUILTIN_NAMES = ["u_time", "u_resolution", "u_texel"];
function scanBuiltins(fragment) {
  const found = new Set;
  for (const name of BUILTIN_NAMES) {
    if (new RegExp(`\\b${name}\\b`).test(fragment))
      found.add(name);
  }
  return found;
}
function createPassBuiltins() {
  return {
    time: new Float32Array(1),
    resolution: new Float32Array(2),
    texel: new Float32Array(2)
  };
}
function applyBuiltins(uniforms, builtins, values, resolutionSource) {
  if (builtins.has("u_time")) {
    uniforms.u_time = (_props, ctx) => {
      values.time[0] = ctx.time;
      return values.time;
    };
  }
  if (builtins.has("u_resolution")) {
    uniforms.u_resolution = () => {
      const [w, h] = resolutionSource();
      values.resolution[0] = w;
      values.resolution[1] = h;
      return values.resolution;
    };
  }
  if (builtins.has("u_texel")) {
    uniforms.u_texel = () => {
      const [w, h] = resolutionSource();
      values.texel[0] = w > 0 ? 1 / w : 0;
      values.texel[1] = h > 0 ? 1 / h : 0;
      return values.texel;
    };
  }
}

// packages/gl/src/canvasHelpers.ts
function isOffscreenCanvas(canvas) {
  if (typeof OffscreenCanvas !== "undefined" && canvas instanceof OffscreenCanvas)
    return true;
  return !("clientWidth" in canvas);
}
function getCanvasCssSize(canvas) {
  if (isOffscreenCanvas(canvas)) {
    return [canvas.width, canvas.height];
  }
  const css = canvas.clientWidth;
  const cssH = canvas.clientHeight;
  if (css > 0 && cssH > 0)
    return [css, cssH];
  return [canvas.width || 1, canvas.height || 1];
}
function canvasDpr(canvas, override) {
  if (override !== undefined)
    return override;
  if (isOffscreenCanvas(canvas))
    return 1;
  return typeof window !== "undefined" ? window.devicePixelRatio ?? 1 : 1;
}
function resolveCanvasAny(target) {
  if (typeof target !== "string")
    return target;
  if (typeof document === "undefined") {
    throw new Error("rune: canvas selector requires DOM — pass an element or OffscreenCanvas directly");
  }
  const canvas = document.querySelector(target);
  if (canvas === null) {
    throw new Error(`rune: canvas "${target}" not found — initialization before DOM? ` + "Wrap createRenderer in DOMContentLoaded or pass an element/OffscreenCanvas.");
  }
  return canvas;
}

// packages/gl/src/journalGl.ts
init_src();
function withJournal(gl, journal) {
  return {
    createProgram: (vertex, fragment) => {
      const id = gl.createProgram(vertex, fragment);
      journal.record({ kind: "createProgram", id, vertex, fragment });
      return id;
    },
    useProgram: (id) => gl.useProgram(id),
    textureInfo: (id) => gl.textureInfo(id),
    createBuffer: (data, usage) => {
      const id = gl.createBuffer(data, usage);
      journal.record({ kind: "createBuffer", id, data, usage });
      return id;
    },
    readBuffer: (bufferId, dst) => gl.readBuffer(bufferId, dst),
    bindVertexBuffer: (bufferId, location, size, stride, byteOffset, divisor) => gl.bindVertexBuffer(bufferId, location, size, stride, byteOffset, divisor),
    updateBuffer: (bufferId, data, byteOffset) => gl.updateBuffer(bufferId, data, byteOffset),
    setUniformMatrix4: (programId, name, values) => gl.setUniformMatrix4(programId, name, values),
    setUniform4fv: (programId, name, values) => gl.setUniform4fv(programId, name, values),
    setUniform3fv: (programId, name, values) => gl.setUniform3fv(programId, name, values),
    setUniform2fv: (programId, name, values) => gl.setUniform2fv(programId, name, values),
    setUniform1f: (programId, name, value) => gl.setUniform1f(programId, name, value),
    setUniform1i: (programId, name, value) => gl.setUniform1i(programId, name, value),
    createTexture: (width, height, options) => {
      const id = gl.createTexture(width, height, options);
      const format = options?.format === "rgba16f" ? "rgba16float" : options?.format === "rgba32f" ? "rgba32float" : undefined;
      journal.record({ kind: "createTexture", id, width, height, format, options });
      return id;
    },
    texSubImage2D: (textureId, x, y, width, height, bytes) => gl.texSubImage2D(textureId, x, y, width, height, bytes),
    texImage2DFromSource: (textureId, source, options) => {
      gl.texImage2DFromSource(textureId, source, options);
      journal.record({
        kind: "texImage2DFromSource",
        textureId,
        sourceKind: describeSourceKind(source),
        flipY: options?.flipY ?? false
      });
    },
    texSubImage2DFromSource: (textureId, x, y, source, options) => gl.texSubImage2DFromSource(textureId, x, y, source, options),
    texImage2DLevel: (textureId, level, source, options) => gl.texImage2DLevel(textureId, level, source, options),
    bindTexture: (textureOrViewId, unit) => gl.bindTexture(textureOrViewId, unit),
    createTextureView: (textureId, options) => {
      const viewId = gl.createTextureView(textureId, options);
      journal.record({
        kind: "createTextureView",
        id: viewId,
        textureId,
        baseMipLevel: options?.baseMipLevel,
        mipLevelCount: options?.mipLevelCount
      });
      return viewId;
    },
    deleteTextureView: (viewId) => {
      gl.deleteTextureView(viewId);
      journal.record({ kind: "destroyTextureView", id: viewId });
    },
    setViewport: (width, height) => gl.setViewport(width, height),
    setDepthMode: (test, write) => gl.setDepthMode(test, write),
    setCull: (mode) => gl.setCull(mode),
    setFrontFace: (order) => gl.setFrontFace(order),
    setBlend: (src, dst, equation) => gl.setBlend(src, dst, equation),
    clear: (color, depth2) => gl.clear(color, depth2),
    drawArrays: (mode, first, count, instances) => gl.drawArrays(mode, first, count, instances),
    createElementBuffer: (data) => gl.createElementBuffer(data),
    drawElements: (elementBufferId, indexCount, instances, twoByte) => gl.drawElements(elementBufferId, indexCount, instances, twoByte),
    ...gl.multiDrawArraysInstanced !== undefined ? {
      multiDrawArraysInstanced: (mode, firsts, counts, instanceCounts, drawcount) => gl.multiDrawArraysInstanced?.(mode, firsts, counts, instanceCounts, drawcount)
    } : {},
    ...gl.multiDrawElementsInstanced !== undefined ? {
      multiDrawElementsInstanced: (mode, elementBufferId, counts, instanceCounts, offsets, drawcount, twoByte) => gl.multiDrawElementsInstanced?.(mode, elementBufferId, counts, instanceCounts, offsets, drawcount, twoByte)
    } : {},
    createTarget: (textureId, width, height, depth2, color, depthBits, depthTextureId, samples, extraColorTextureIds) => {
      const id = gl.createTarget(textureId, width, height, depth2, color, depthBits, depthTextureId, samples, extraColorTextureIds);
      journal.record({ kind: "createTarget", id, textureId, width, height, depth: depth2, color, ...depthBits !== undefined ? { depthBits } : {}, ...depthTextureId !== undefined ? { depthTextureId } : {}, ...extraColorTextureIds !== undefined && extraColorTextureIds.length > 0 ? { mrt: [...extraColorTextureIds] } : {} });
      return id;
    },
    supportedSampleCounts: () => gl.supportedSampleCounts(),
    bindTarget: (targetId, clear) => gl.bindTarget(targetId, clear),
    readTargetPixels: (targetId) => gl.readTargetPixels(targetId),
    deleteTexture: (textureId) => {
      gl.deleteTexture(textureId);
      journal.record({ kind: "destroyTexture", id: textureId });
    },
    deleteTarget: (targetId) => {
      gl.deleteTarget(targetId);
      journal.record({ kind: "destroyTarget", id: targetId });
    },
    deleteProgram: (programId) => {
      gl.deleteProgram(programId);
      journal.record({ kind: "destroyProgram", id: programId });
    },
    deleteBuffer: (bufferId) => {
      gl.deleteBuffer(bufferId);
      journal.record({ kind: "destroyBuffer", id: bufferId });
    },
    createTransformPass: (desc) => gl.createTransformPass(desc),
    runTransformPass: (passId, vertexCount, output) => gl.runTransformPass(passId, vertexCount, output),
    deleteTransformPass: (passId) => gl.deleteTransformPass(passId),
    texSubImage2DBuffer: (textureId, x, y, width, height, bufferId, byteOffset) => gl.texSubImage2DBuffer(textureId, x, y, width, height, bufferId, byteOffset)
  };
}
function replayJournalOn(journal, target, sourceFor) {
  journal.replay((op) => applyOp(op, target, sourceFor));
}
function applyOp(op, gl, sourceFor) {
  switch (op.kind) {
    case "createTexture":
      gl.createTexture(op.width, op.height, {
        ...op.options,
        ...op.format === "rgba16float" || op.format === "rgba32float" ? { format: op.format === "rgba16float" ? "rgba16f" : "rgba32f" } : {}
      });
      break;
    case "createProgram":
      gl.createProgram(op.vertex, op.fragment);
      break;
    case "createBuffer":
      gl.createBuffer(op.data instanceof Float32Array ? op.data : toFloat32Array(op.data), op.usage);
      break;
    case "createTarget":
      gl.createTarget(op.textureId, op.width, op.height, op.depth, op.color, op.depthBits, op.depthTextureId);
      break;
    case "texImage2DFromSource": {
      const source = sourceFor?.(op.sourceKind) ?? null;
      if (source === null)
        break;
      gl.texImage2DFromSource(op.textureId, source, { flipY: op.flipY });
      break;
    }
    case "createTextureView":
      gl.createTextureView(op.textureId, {
        baseMipLevel: op.baseMipLevel,
        mipLevelCount: op.mipLevelCount
      });
      break;
    default:
      break;
  }
}
function describeSourceKind(source) {
  if (typeof ImageBitmap !== "undefined" && source instanceof ImageBitmap)
    return "ImageBitmap";
  if (typeof OffscreenCanvas !== "undefined" && source instanceof OffscreenCanvas)
    return "OffscreenCanvas";
  if (typeof HTMLCanvasElement !== "undefined" && source instanceof HTMLCanvasElement)
    return "HTMLCanvasElement";
  if (typeof HTMLVideoElement !== "undefined" && source instanceof HTMLVideoElement)
    return "HTMLVideoElement";
  if (typeof source === "object" && source !== null) {
    if ("getContext" in source)
      return "OffscreenCanvas";
    if ("close" in source && "width" in source)
      return "ImageBitmap";
  }
  return source.constructor?.name ?? "unknown";
}

// packages/gl/src/resourceSessionGL.ts
init_src();
var VIEW_ID_BASE = 1e6;
function glFormatFromTextureFormat(fmt) {
  if (fmt === "rgba16float")
    return "rgba16f";
  if (fmt === "rgba32float")
    return "rgba32f";
  return;
}
function textureFormatFromGL(fmt) {
  if (fmt === "rgba16f")
    return "rgba16float";
  if (fmt === "rgba32f")
    return "rgba32float";
  return;
}
function createResourceSessionGL(raw, journal) {
  const texMap = new Map;
  const viewMap = new Map;
  const targetMap = new Map;
  let useCounter = 0;
  const lastUse = new Map;
  const viewParent = new Map;
  const targetParent = new Map;
  const texMeta = new Map;
  let nextTex = 1;
  let nextView = VIEW_ID_BASE;
  let nextTarget = 1;
  function touch(textureId) {
    lastUse.set(textureId, ++useCounter);
  }
  function touchTexOrView(texOrViewId) {
    touch(texOrViewId >= VIEW_ID_BASE ? viewParent.get(texOrViewId) ?? texOrViewId : texOrViewId);
  }
  function seedCounters() {
    nextTex = Math.max(nextTex, journal.maxTextureId() + 1);
    nextView = Math.max(nextView, journal.maxViewId() + 1);
    nextTarget = Math.max(nextTarget, journal.maxTargetId() + 1);
  }
  seedCounters();
  const rawTex = (id) => {
    const mapped = texMap.get(id);
    if (mapped === undefined) {
      throw new Error(`resourceSession: unknown stable textureId=${id}. ` + `The resource was not created in this session (or restore() has not been run after device loss).`);
    }
    return mapped;
  };
  const rawView = (id) => {
    const mapped = viewMap.get(id);
    if (mapped === undefined) {
      throw new Error(`resourceSession: unknown stable viewId=${id}.`);
    }
    return mapped;
  };
  const rawTarget = (id) => {
    const mapped = targetMap.get(id);
    if (mapped === undefined) {
      throw new Error(`resourceSession: unknown stable targetId=${id}.`);
    }
    return mapped;
  };
  const rawTexOrView = (id) => id >= VIEW_ID_BASE ? rawView(id) : rawTex(id);
  const facade = {
    createProgram: (vertex, fragment) => raw.createProgram(vertex, fragment),
    useProgram: (programId) => raw.useProgram(programId),
    supportedSampleCounts: () => raw.supportedSampleCounts(),
    textureInfo: (id) => raw.textureInfo(id),
    createBuffer: (data, usage) => raw.createBuffer(data, usage),
    bindVertexBuffer: (bufferId, location, size, stride, byteOffset, divisor) => raw.bindVertexBuffer(bufferId, location, size, stride, byteOffset, divisor),
    readBuffer: (bufferId, dst) => raw.readBuffer(bufferId, dst),
    updateBuffer: (bufferId, data, byteOffset) => raw.updateBuffer(bufferId, data, byteOffset),
    setUniformMatrix4: (programId, name, values) => raw.setUniformMatrix4(programId, name, values),
    setUniform4fv: (programId, name, values) => raw.setUniform4fv(programId, name, values),
    setUniform3fv: (programId, name, values) => raw.setUniform3fv(programId, name, values),
    setUniform2fv: (programId, name, values) => raw.setUniform2fv(programId, name, values),
    setUniform1f: (programId, name, value) => raw.setUniform1f(programId, name, value),
    setUniform1i: (programId, name, value) => raw.setUniform1i(programId, name, value),
    createTexture: (width, height, options) => {
      const rawId = raw.createTexture(width, height, options);
      const id = nextTex++;
      texMap.set(id, rawId);
      const format = textureFormatFromGL(options?.format);
      const { format: _glFmt, ...rest } = options ?? {};
      const journalOptions = Object.keys(rest).length > 0 ? rest : undefined;
      texMeta.set(id, { w: width, h: height, mips: options?.mipLevels ?? 1, format });
      touch(id);
      journal.record({ kind: "texture.create", id, width, height, format, options: journalOptions });
      return id;
    },
    texImage2DFromSource: (textureId, source, options) => {
      raw.texImage2DFromSource(rawTex(textureId), source, options);
      touch(textureId);
      const [w, h] = glSourceSize(source);
      const content = journal.storeSource(source, describeSourceKind2(source), w, h);
      journal.record({ kind: "texture.write", id: textureId, content, flipY: options?.flipY ?? false });
    },
    texSubImage2DFromSource: (textureId, x, y, source, options) => {
      raw.texSubImage2DFromSource(rawTex(textureId), x, y, source, options);
      touch(textureId);
      const [w, h] = glSourceSize(source);
      const content = journal.storeSource(source, describeSourceKind2(source), w, h);
      journal.record({ kind: "texture.update", id: textureId, x, y, w, h, content, flipY: options?.flipY ?? false });
    },
    texImage2DLevel: (textureId, level, source, options) => {
      raw.texImage2DLevel(rawTex(textureId), level, source, options);
      touch(textureId);
      const [w, h] = glSourceSize(source);
      const content = journal.storeSource(source, describeSourceKind2(source), w, h);
      journal.record({ kind: "texture.writeMip", id: textureId, level, content, flipY: options?.flipY ?? false });
    },
    texSubImage2D: (textureId, x, y, width, height, bytes) => {
      touch(textureId);
      raw.texSubImage2D(rawTex(textureId), x, y, width, height, bytes);
    },
    bindTexture: (textureOrViewId, unit) => {
      touchTexOrView(textureOrViewId);
      raw.bindTexture(rawTexOrView(textureOrViewId), unit);
    },
    createTextureView: (textureId, options) => {
      const rawViewId = raw.createTextureView(rawTex(textureId), options);
      const id = nextView++;
      viewMap.set(id, rawViewId);
      viewParent.set(id, textureId);
      touch(textureId);
      journal.record({
        kind: "view.create",
        id,
        textureId,
        baseMipLevel: options?.baseMipLevel,
        mipLevelCount: options?.mipLevelCount
      });
      return id;
    },
    deleteTextureView: (viewId) => {
      const mapped = viewMap.get(viewId);
      if (mapped !== undefined)
        raw.deleteTextureView(mapped);
      viewMap.delete(viewId);
      viewParent.delete(viewId);
      journal.record({ kind: "view.destroy", id: viewId });
    },
    createTarget: (textureId, width, height, depth2, color, depthBits, depthTextureId) => {
      const rawId = raw.createTarget(rawTex(textureId), width, height, depth2, color, depthBits, depthTextureId !== undefined ? rawTex(depthTextureId) : undefined);
      const id = nextTarget++;
      targetMap.set(id, rawId);
      targetParent.set(id, textureId);
      touch(textureId);
      journal.record({ kind: "target.create", id, textureId, width, height, depth: depth2, color, ...depthBits !== undefined ? { depthBits } : {}, ...depthTextureId !== undefined ? { depthTextureId } : {} });
      return id;
    },
    bindTarget: (targetId, clear) => {
      if (targetId !== 0) {
        const parent = targetParent.get(targetId);
        if (parent !== undefined)
          touch(parent);
      }
      raw.bindTarget(targetId === 0 ? 0 : rawTarget(targetId), clear);
    },
    readTargetPixels: (targetId) => raw.readTargetPixels(targetId === 0 ? 0 : rawTarget(targetId)),
    deleteTarget: (targetId) => {
      const mapped = targetMap.get(targetId);
      if (mapped !== undefined)
        raw.deleteTarget(mapped);
      targetMap.delete(targetId);
      targetParent.delete(targetId);
      journal.record({ kind: "target.destroy", id: targetId });
    },
    deleteTexture: (textureId) => {
      const mapped = texMap.get(textureId);
      if (mapped !== undefined)
        raw.deleteTexture(mapped);
      texMap.delete(textureId);
      texMeta.delete(textureId);
      lastUse.delete(textureId);
      journal.record({ kind: "texture.destroy", id: textureId });
    },
    setViewport: (width, height) => raw.setViewport(width, height),
    setDepthMode: (test, write) => raw.setDepthMode(test, write),
    setCull: (mode) => raw.setCull(mode),
    setFrontFace: (order) => raw.setFrontFace(order),
    setBlend: (src, dst, equation) => raw.setBlend(src, dst, equation),
    clear: (color, depth2) => raw.clear(color, depth2),
    drawArrays: (mode, first, count, instances) => raw.drawArrays(mode, first, count, instances),
    createElementBuffer: (data) => raw.createElementBuffer(data),
    drawElements: (elementBufferId, indexCount, instances, twoByte) => raw.drawElements(elementBufferId, indexCount, instances, twoByte),
    ...raw.multiDrawArraysInstanced !== undefined ? {
      multiDrawArraysInstanced: (mode, firsts, counts, instanceCounts, drawcount) => raw.multiDrawArraysInstanced?.(mode, firsts, counts, instanceCounts, drawcount)
    } : {},
    ...raw.multiDrawElementsInstanced !== undefined ? {
      multiDrawElementsInstanced: (mode, elementBufferId, counts, instanceCounts, offsets, drawcount, twoByte) => raw.multiDrawElementsInstanced?.(mode, elementBufferId, counts, instanceCounts, offsets, drawcount, twoByte)
    } : {},
    deleteProgram: (programId) => raw.deleteProgram(programId),
    deleteBuffer: (bufferId) => raw.deleteBuffer(bufferId),
    createTransformPass: (desc) => raw.createTransformPass(desc),
    runTransformPass: (passId, vertexCount, output) => raw.runTransformPass(passId, vertexCount, output),
    deleteTransformPass: (passId) => raw.deleteTransformPass(passId),
    texSubImage2DBuffer: (textureId, x, y, width, height, bufferId, byteOffset) => raw.texSubImage2DBuffer(rawTex(textureId), x, y, width, height, bufferId, byteOffset)
  };
  function applyOp2(op, acc) {
    switch (op.kind) {
      case "texture.create": {
        const glFormat = glFormatFromTextureFormat(op.format);
        const rawId = raw.createTexture(op.width, op.height, glFormat === undefined ? op.options : { ...op.options, format: glFormat });
        texMap.set(op.id, rawId);
        texMeta.set(op.id, { w: op.width, h: op.height, mips: op.options?.mipLevels ?? 1, format: op.format });
        touch(op.id);
        acc.textureIds.push(op.id);
        acc.opsReplayed++;
        break;
      }
      case "texture.write": {
        const source = journal.getSource(op.content.ref);
        if (source === null || !sourceAlive(source)) {
          acc.skipped++;
          break;
        }
        raw.texImage2DFromSource(rawTex(op.id), source, { flipY: op.flipY });
        touch(op.id);
        acc.contentOps++;
        acc.opsReplayed++;
        break;
      }
      case "texture.update": {
        const source = journal.getSource(op.content.ref);
        if (source === null || !sourceAlive(source)) {
          acc.skipped++;
          break;
        }
        raw.texSubImage2DFromSource(rawTex(op.id), op.x, op.y, source, { flipY: op.flipY });
        touch(op.id);
        acc.contentOps++;
        acc.opsReplayed++;
        break;
      }
      case "texture.writeMip": {
        const source = journal.getSource(op.content.ref);
        if (source === null || !sourceAlive(source)) {
          acc.skipped++;
          break;
        }
        raw.texImage2DLevel(rawTex(op.id), op.level, source, { flipY: op.flipY });
        touch(op.id);
        acc.contentOps++;
        acc.opsReplayed++;
        break;
      }
      case "view.create": {
        const rawViewId = raw.createTextureView(rawTex(op.textureId), {
          baseMipLevel: op.baseMipLevel,
          mipLevelCount: op.mipLevelCount
        });
        viewMap.set(op.id, rawViewId);
        viewParent.set(op.id, op.textureId);
        touch(op.textureId);
        acc.viewIds.push(op.id);
        acc.opsReplayed++;
        break;
      }
      case "target.create": {
        const rawId = raw.createTarget(rawTex(op.textureId), op.width, op.height, op.depth, op.color, op.depthBits, op.depthTextureId !== undefined ? rawTex(op.depthTextureId) : undefined);
        targetMap.set(op.id, rawId);
        targetParent.set(op.id, op.textureId);
        touch(op.textureId);
        acc.targetIds.push(op.id);
        acc.opsReplayed++;
        break;
      }
      default:
        break;
    }
  }
  function restore(keep) {
    seedCounters();
    texMap.clear();
    viewMap.clear();
    targetMap.clear();
    viewParent.clear();
    targetParent.clear();
    texMeta.clear();
    lastUse.clear();
    const acc = { opsReplayed: 0, contentOps: 0, skipped: 0, textureIds: [], viewIds: [], targetIds: [] };
    if (keep !== undefined) {
      const sel = selectResidentOps(journal.entries(), keep);
      for (const op of sel.ops)
        applyOp2(op, acc);
      return {
        ...acc,
        deferred: { textures: sel.deferredTextures, views: sel.deferredViews, targets: sel.deferredTargets }
      };
    }
    journal.replay((op) => applyOp2(op, acc));
    return { ...acc };
  }
  function ensureResident(resourceId) {
    if (resourceId >= VIEW_ID_BASE) {
      if (viewMap.has(resourceId))
        return null;
      const sel2 = selectResidentOps(journal.entries(), { viewIds: [resourceId] });
      const acc2 = { opsReplayed: 0, contentOps: 0, skipped: 0, textureIds: [], viewIds: [], targetIds: [] };
      for (const op of sel2.ops)
        applyOp2(op, acc2);
      return { ...acc2 };
    }
    if (texMap.has(resourceId))
      return null;
    const isTexture = journal.entries().some((op) => op.kind === "texture.create" && op.id === resourceId);
    const sel = selectResidentOps(journal.entries(), isTexture ? { textureIds: [resourceId] } : { targetIds: [resourceId] });
    const acc = { opsReplayed: 0, contentOps: 0, skipped: 0, textureIds: [], viewIds: [], targetIds: [] };
    for (const op of sel.ops)
      applyOp2(op, acc);
    return { ...acc };
  }
  function pinnedTextures(pinned) {
    const pin = new Set(pinned?.textureIds ?? []);
    if (pinned?.viewIds !== undefined || pinned?.targetIds !== undefined) {
      for (const op of journal.entries()) {
        if (op.kind === "view.create" && pinned.viewIds?.includes(op.id))
          pin.add(op.textureId);
        else if (op.kind === "target.create" && pinned.targetIds?.includes(op.id))
          pin.add(op.textureId);
      }
    }
    return pin;
  }
  function residencyEntries() {
    const entries = [];
    for (const id of texMap.keys()) {
      const meta = texMeta.get(id);
      const bytes = meta !== undefined ? estimateTextureBytes(meta.w, meta.h, meta.mips, meta.format) : 0;
      entries.push({ id, bytes, lastUse: lastUse.get(id) ?? 0 });
    }
    return entries;
  }
  function residencyStats() {
    const textures = residencyEntries().sort((a, b) => a.lastUse - b.lastUse || a.id - b.id);
    return {
      textures,
      totalBytes: textures.reduce((sum, e) => sum + e.bytes, 0),
      views: [...viewMap.keys()].sort((a, b) => a - b),
      targets: [...targetMap.keys()].sort((a, b) => a - b)
    };
  }
  function evictLRU(options) {
    const budget = options?.budgetBytes ?? Number.POSITIVE_INFINITY;
    const pin = pinnedTextures(options?.pinned);
    const entries = residencyEntries();
    const plan = selectLRUEvictions(entries, budget, pin);
    const evictedViews = [];
    const evictedTargets = [];
    for (const texId of plan.evictIds) {
      for (const [viewId, parent] of viewParent) {
        if (parent === texId && viewMap.has(viewId)) {
          raw.deleteTextureView(viewMap.get(viewId));
          viewMap.delete(viewId);
          viewParent.delete(viewId);
          evictedViews.push(viewId);
        }
      }
      for (const [targetId, parent] of targetParent) {
        if (parent === texId && targetMap.has(targetId)) {
          raw.deleteTarget(targetMap.get(targetId));
          targetMap.delete(targetId);
          targetParent.delete(targetId);
          evictedTargets.push(targetId);
        }
      }
      const mapped = texMap.get(texId);
      if (mapped !== undefined)
        raw.deleteTexture(mapped);
      texMap.delete(texId);
      texMeta.delete(texId);
      lastUse.delete(texId);
    }
    return {
      textures: plan.evictIds,
      views: evictedViews,
      targets: evictedTargets,
      freedBytes: plan.freedBytes,
      residentBytes: plan.residentBytes,
      residentTextures: [...texMap.keys()].sort((a, b) => a - b)
    };
  }
  return {
    facade,
    get mapping() {
      return texMap;
    },
    rawId(stableId) {
      if (stableId >= VIEW_ID_BASE)
        return viewMap.get(stableId);
      return texMap.get(stableId) ?? targetMap.get(stableId);
    },
    restore,
    ensureResident,
    evictLRU,
    residencyStats
  };
}
function glSourceSize(source) {
  if (typeof HTMLVideoElement !== "undefined" && source instanceof HTMLVideoElement) {
    return [source.videoWidth || 0, source.videoHeight || 0];
  }
  const s = source;
  if (typeof s.displayWidth === "number" && s.displayWidth > 0)
    return [s.displayWidth, s.displayHeight ?? 0];
  return [s.width ?? 0, s.height ?? 0];
}
function describeSourceKind2(source) {
  if (typeof ImageBitmap !== "undefined" && source instanceof ImageBitmap)
    return "ImageBitmap";
  if (typeof OffscreenCanvas !== "undefined" && source instanceof OffscreenCanvas)
    return "OffscreenCanvas";
  if (typeof HTMLCanvasElement !== "undefined" && source instanceof HTMLCanvasElement)
    return "HTMLCanvasElement";
  if (typeof HTMLVideoElement !== "undefined" && source instanceof HTMLVideoElement)
    return "HTMLVideoElement";
  if (typeof source === "object" && source !== null) {
    if ("getContext" in source)
      return "OffscreenCanvas";
    if ("close" in source && "width" in source)
      return "ImageBitmap";
  }
  return source.constructor?.name ?? "unknown";
}
function sourceAlive(source) {
  if (source === null || source === undefined)
    return false;
  const s = source;
  if (typeof s.width === "number" && typeof s.height === "number") {
    return s.width > 0 && s.height > 0;
  }
  return true;
}
function applyResOpGL(op, gl, sourceFor) {
  switch (op.kind) {
    case "texture.create": {
      const glFormat = glFormatFromTextureFormat(op.format);
      gl.createTexture(op.width, op.height, glFormat === undefined ? op.options : { ...op.options, format: glFormat });
      break;
    }
    case "texture.write": {
      const source = sourceFor(op.content);
      if (source !== null)
        gl.texImage2DFromSource(op.id, source, { flipY: op.flipY });
      break;
    }
    case "texture.update": {
      const source = sourceFor(op.content);
      if (source !== null)
        gl.texSubImage2DFromSource(op.id, op.x, op.y, source, { flipY: op.flipY });
      break;
    }
    case "texture.writeMip": {
      const source = sourceFor(op.content);
      if (source !== null)
        gl.texImage2DLevel(op.id, op.level, source, { flipY: op.flipY });
      break;
    }
    case "view.create":
      gl.createTextureView(op.textureId, { baseMipLevel: op.baseMipLevel, mipLevelCount: op.mipLevelCount });
      break;
    case "target.create":
      gl.createTarget(op.textureId, op.width, op.height, op.depth, op.color, op.depthBits);
      break;
    default:
      break;
  }
}

// packages/gl/src/webgl2Renderer.ts
init_src();

// packages/gl/src/rendererFeed.ts
init_src();
var MSG_FEED_ID = 1;
function fieldInfos(layout) {
  const infos = new Map;
  let offset = 0;
  for (const [name, format] of Object.entries(layout)) {
    infos.set(name, { offset, size: feedFieldSize(format) });
    offset += format === "float32x2" ? 8 : format === "float32x3" ? 12 : format === "float32x4" ? 16 : 4;
  }
  return infos;
}
function coreFeedView(feed, feedId) {
  const u32 = new Uint32Array(feed.buffer);
  const bytes = new Float32Array(feed.buffer, 64, feed.capacity * feed.stride / 4);
  return {
    feedId,
    stride: feed.stride,
    capacity: feed.capacity,
    count: () => Atomics.load(u32, 1),
    bytes: () => bytes,
    recycle: () => {}
  };
}
function createFeedCore(options) {
  const countSignal = signal(0);
  if ("count" in options && typeof options.count === "function") {
    const view = options;
    return {
      channel: null,
      view,
      msgReader: null,
      layout: view.layout,
      stride: view.stride,
      capacity: view.capacity,
      fields: view.layout !== undefined ? fieldInfos(view.layout) : new Map,
      countSignal,
      synced: 0
    };
  }
  const opts = options;
  const mode = opts.mode ?? detectTransport();
  if (mode === "msg") {
    const reader = createMsgFeedReader(MSG_FEED_ID, { layout: opts.layout, capacity: opts.capacity });
    return {
      channel: null,
      view: reader.view,
      msgReader: reader,
      layout: opts.layout,
      stride: feedStride(opts.layout),
      capacity: opts.capacity,
      fields: fieldInfos(opts.layout),
      countSignal,
      synced: 0
    };
  }
  const feed = createFeed({
    layout: opts.layout,
    capacity: opts.capacity,
    policy: opts.policy,
    backing: mode === "memory" ? "local" : "sab"
  });
  return {
    channel: feed,
    view: coreFeedView(feed, MSG_FEED_ID),
    msgReader: null,
    layout: opts.layout,
    stride: feed.stride,
    capacity: feed.capacity,
    fields: fieldInfos(opts.layout),
    countSignal,
    synced: 0
  };
}
function createRendererFeedGL(gl, options) {
  const core = createFeedCore(options);
  const bufferId = gl.createBuffer(core.view.bytes(), "dynamic");
  let disposed = false;
  function sync() {
    if (disposed)
      return;
    const published = Math.min(core.view.count(), core.capacity);
    if (published > core.synced) {
      const strideF = core.stride / 4;
      const bytes = core.view.bytes();
      gl.updateBuffer(bufferId, bytes.subarray(core.synced * strideF, published * strideF), core.synced * core.stride);
      core.synced = published;
      core.countSignal.value = published;
    }
    core.view.recycle();
  }
  return {
    get channel() {
      return core.channel;
    },
    get count() {
      return core.countSignal;
    },
    get stride() {
      return core.stride;
    },
    get capacity() {
      return core.capacity;
    },
    attribute: (field, step) => {
      const info = requireField(core, field);
      return { data: core.view.bytes(), size: info.size, stride: core.stride, offset: info.offset, bufferId, step: step ?? "vertex" };
    },
    storage: {
      data: core.view.bytes(),
      stride: core.stride,
      count: core.countSignal
    },
    applyChunks: (chunks) => {
      core.msgReader?.apply(chunks);
    },
    takeRecycled: () => core.msgReader?.takeRecycled() ?? [],
    sync,
    dispose: () => {
      if (disposed)
        return;
      disposed = true;
      gl.deleteBuffer(bufferId);
    }
  };
}
function createRendererFeedGPU(gpu, options) {
  const core = createFeedCore(options);
  let disposed = false;
  function sync() {
    if (disposed)
      return;
    const published = Math.min(core.view.count(), core.capacity);
    if (published > core.synced) {
      gpu.syncVertexBuffer(core.view.bytes(), (published - core.synced) * core.stride, core.synced * core.stride);
      core.synced = published;
      core.countSignal.value = published;
    }
    core.view.recycle();
  }
  return {
    get channel() {
      return core.channel;
    },
    get count() {
      return core.countSignal;
    },
    get stride() {
      return core.stride;
    },
    get capacity() {
      return core.capacity;
    },
    attribute: (field, step) => {
      const info = requireField(core, field);
      return { data: core.view.bytes(), size: info.size, stride: core.stride, offset: info.offset, step: step ?? "vertex" };
    },
    storage: {
      data: core.view.bytes(),
      stride: core.stride,
      count: core.countSignal
    },
    applyChunks: (chunks) => {
      core.msgReader?.apply(chunks);
    },
    takeRecycled: () => core.msgReader?.takeRecycled() ?? [],
    sync,
    dispose: () => {
      disposed = true;
    }
  };
}
function requireField(core, field) {
  const info = core.fields.get(field);
  if (info === undefined) {
    throw new Error(`rune: feed field "${field}" is not declared in the layout`);
  }
  return info;
}

// packages/gl/src/webgl2Renderer.ts
init_src();
function computeMipLevels(w, h) {
  const minDim = Math.min(w, h);
  if (minDim <= 1)
    return 1;
  return 1 + Math.floor(Math.log2(minDim));
}
var DEFAULT_CLEAR2 = { color: [0.07, 0.08, 0.11, 1], depth: 1 };
function createWebGL2Renderer(options) {
  const canvas = resolveCanvasAny(options.canvas);
  const rawContext = options.createGL === undefined ? acquireWebGL2(canvas, options.glAttributes) : null;
  let rendererInfo = "";
  if (rawContext !== null) {
    try {
      const dbg = rawContext.getExtension("WEBGL_debug_renderer_info");
      rendererInfo = dbg !== null ? String(rawContext.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : String(rawContext.getParameter(rawContext.RENDERER));
    } catch {}
  }
  const rawGl = options.createGL !== undefined ? options.createGL(canvas) : createRealGL(rawContext, (message) => options.onGlError?.(message));
  const session = options.resources !== undefined ? createResourceSessionGL(rawGl, options.resources) : null;
  const gl = session !== null ? session.facade : options.journal !== undefined ? withJournal(rawGl, options.journal) : rawGl;
  const arena = createUniformArena(options.arenaFloats ?? 64 * 1024);
  const ctx = createCompileContext(arena, "codegen", options.drawRing ?? 1);
  const segments = createSegmentStore(256);
  const clears = [options.clear ?? DEFAULT_CLEAR2];
  const executor = createExecutor({
    gl,
    arena,
    commands: ctx.commands,
    clears,
    segments,
    uniformStrategy: options.uniformStrategy ?? "auto",
    multiDraw: options.multiDraw ?? true
  });
  const epoch = createEpoch();
  const layoutGuard = createLayoutGuard();
  const uploads = createUploadScheduler(options.uploads ?? {});
  const transients = createTransientPool();
  const feeds = new Set;
  const builtinValues = createPassBuiltins();
  const writer = createTapeWriter(64);
  const [initW, initH] = getCanvasCssSize(canvas);
  const size = signal([initW, initH]);
  const aspect = derive(() => size.value[0] / size.value[1]);
  const time = signal(0);
  const frameCtx = { time: 0, dt: 0, aspect: 1, size: [1, 1], resized: false };
  let pendingPresentRefresh = false;
  const lives = [];
  const frameCallbacks = [];
  const startedAt = (options.now ?? defaultNow)();
  let lastNow = startedAt;
  let running = false;
  let cancelScheduled = null;
  let lastCssWidth = -1;
  let lastCssHeight = -1;
  let lastBufferW = -1;
  let lastBufferH = -1;
  let dprOpt = options.dpr;
  let lastDpr = canvasDpr(canvas, dprOpt);
  let dprPollFrame = 0;
  let disposed = false;
  let contextLost = false;
  let resumeOnRestore = false;
  const onContextLost = (event) => {
    event.preventDefault?.();
    resumeOnRestore = running;
    contextLost = true;
    running = false;
    options.onGlError?.(session !== null ? "WebGL context lost — rendering stopped (the browser/driver dropped this canvas's context; the journal will replay automatically on webglcontextrestored)" : "WebGL context lost — rendering stopped (the browser/driver dropped this canvas's context; re-boot the backend toggle to recover)");
  };
  const onContextRestored = () => {
    if (!contextLost || disposed)
      return;
    if (session === null) {
      options.onGlError?.("WebGL context restored — but this renderer runs WITHOUT the resource journal (the plain path): the textures died with the old context and cannot be replayed. Re-boot the renderer to recover (a renderer built with resources: createResourceJournal() recovers automatically here)");
      return;
    }
    try {
      rawGl.resetAfterContextRestore?.();
      const report = session.restore();
      executor.invalidate?.();
      contextLost = false;
      frameErrorCount = 0;
      lastGlErrorKey = "";
      lastCssWidth = -1;
      lastCssHeight = -1;
      options.onGlError?.(`WebGL context restored — ${report.opsReplayed} journal ops replayed (${report.textureIds.length} textures, ${report.viewIds.length} views, ${report.targetIds.length} targets); the loop resumes`);
      if (resumeOnRestore)
        start();
    } catch (error) {
      options.onGlError?.(`WebGL context restore failed: ${error instanceof Error ? error.message : String(error)} — re-boot the renderer to recover`);
    }
  };
  if (rawContext !== null && typeof canvas.addEventListener === "function") {
    canvas.addEventListener("webglcontextlost", onContextLost);
    canvas.addEventListener("webglcontextrestored", onContextRestored);
  }
  const [startW, startH] = getCanvasCssSize(canvas);
  resize(startW, startH);
  const resizeObserver = observeSize(canvas, options);
  const textureRegistry = makeTextureFinalizationRegistry((textureId) => {
    if (session !== null) {
      const raw = session.rawId(textureId);
      if (raw !== undefined)
        rawGl.deleteTexture(raw);
      return;
    }
    gl.deleteTexture(textureId);
  });
  const ownStatsCollector = options.stats ?? null;
  const statsCollector = ownStatsCollector ?? createStatsCollector(options.now);
  function command(spec) {
    return compileDrawSpec(spec, ctx);
  }
  function surface(surfaceOptions = {}) {
    const width = surfaceOptions.width ?? 512;
    const height = surfaceOptions.height ?? 512;
    const depth2 = surfaceOptions.depth ?? false;
    const color = surfaceOptions.color ?? (options.clear ?? DEFAULT_CLEAR2).color;
    const isLayerSurface = surfaceOptions.layerTexture !== undefined;
    if (isLayerSurface) {
      if (surfaceOptions.layer === undefined) {
        throw new Error("rune: surface — layerTexture requires layer (which array layer to attach)");
      }
      if ((surfaceOptions.colors?.length ?? 0) > 0) {
        throw new Error("rune: surface — a layer surface cannot carry MRT extras (the layer axis is attachment-0 only)");
      }
      if (surfaceOptions.samples !== undefined && surfaceOptions.samples > 1) {
        throw new Error("rune: surface — a layer surface cannot be multisampled (the MSAA resolve path is 2D-only)");
      }
      const info = gl.textureInfo(surfaceOptions.layerTexture);
      if (info.layers < 1) {
        throw new Error("rune: surface — layerTexture must be an array texture (created with layers)");
      }
      if (surfaceOptions.layer < 0 || surfaceOptions.layer >= info.layers) {
        throw new Error(`rune: surface — layer ${surfaceOptions.layer} out of bounds for ${info.layers} layers`);
      }
      const requestedGl = surfaceOptions.format === undefined ? undefined : surfaceFormatToGl(surfaceOptions.format);
      if (requestedGl === undefined || requestedGl !== info.format) {
        throw new Error(`rune: surface — the layer surface's format '${surfaceOptions.format}' must match the array texture's storage ('${info.format}')`);
      }
    }
    const formatGl = surfaceOptions.format !== undefined ? surfaceFormatToGl(surfaceOptions.format) : "rgba8";
    if (formatGl === undefined) {
      throw new Error(`rune: surface — format '${surfaceOptions.format}' has no WebGL2 surface path (the supported set: rgba8unorm, rgba16float, rgba32float, r32float)`);
    }
    const formatName = surfaceOptions.format ?? "rgba8unorm";
    const textureId = isLayerSurface ? surfaceOptions.layerTexture : gl.createTexture(width, height, { format: formatGl });
    const extraColors = surfaceOptions.colors ?? [];
    if (extraColors.length > 3) {
      gl.deleteTexture(textureId);
      throw new Error(`rune: surface — ${extraColors.length} extra color attachments exceeds the 4-target MRT contract (attachment 0 + 3)`);
    }
    const extraTextureIds = [];
    for (const extraFormat of extraColors) {
      const extraGl = surfaceFormatToGl(extraFormat);
      if (extraGl === undefined) {
        gl.deleteTexture(textureId);
        for (const extraTextureId of extraTextureIds)
          gl.deleteTexture(extraTextureId);
        throw new Error(`rune: surface — MRT format '${extraFormat}' has no WebGL2 surface path (the supported set: rgba8unorm, rgba16float, rgba32float, r32float)`);
      }
      extraTextureIds.push(gl.createTexture(width, height, { format: extraGl }));
    }
    const depthTextureId = surfaceOptions.depthTexture === true && depth2 ? gl.createTexture(width, height, { format: "depth32f" }) : undefined;
    const requestedSamples = surfaceOptions.samples !== undefined && surfaceOptions.samples > 1 ? surfaceOptions.samples : 1;
    const samples = pickSampleCount(requestedSamples, gl.supportedSampleCounts());
    const targetId = gl.createTarget(textureId, width, height, depth2, color, surfaceOptions.depthBits, depthTextureId, samples, extraTextureIds, surfaceOptions.layer);
    let surfaceDisposed = false;
    const textures = [
      { textureId, width, height },
      ...extraTextureIds.map((extraTextureId) => ({ textureId: extraTextureId, width, height }))
    ];
    const formats = [formatName, ...extraColors];
    const result = {
      targetId,
      texture: { textureId, width, height },
      ...textures.length > 1 ? { textures } : {},
      ...surfaceOptions.format !== undefined || extraColors.length > 0 ? { formats } : {},
      ...depthTextureId !== undefined ? { depthTextureId } : {},
      ...samples !== requestedSamples || samples > 1 ? { samples } : {},
      width,
      height,
      pass: (fragment, passOptions = {}) => createPassCommand(fragment, passOptions, targetId, () => [width, height]),
      capture: (command2, captureOptions = {}) => withTarget(command2, targetId, captureOptions.clear !== false),
      read: () => {
        if (surfaceDisposed) {
          return Promise.reject(new Error("rune: surface.read() after dispose — the surface is already released"));
        }
        try {
          return Promise.resolve({ width, height, data: gl.readTargetPixels(targetId) });
        } catch (e) {
          return Promise.reject(e);
        }
      },
      dispose: () => {
        if (surfaceDisposed)
          return;
        surfaceDisposed = true;
        gl.deleteTarget(targetId);
        if (!isLayerSurface)
          gl.deleteTexture(textureId);
        for (const extraTextureId of extraTextureIds)
          gl.deleteTexture(extraTextureId);
        if (depthTextureId !== undefined)
          gl.deleteTexture(depthTextureId);
      }
    };
    return result;
  }
  function pass(fragment, passOptions = {}) {
    return createPassCommand(fragment, passOptions, 0, () => {
      const [w, h] = size.peek();
      const dprNow = canvasDpr(canvas, dprOpt);
      return [Math.max(1, Math.round(w * dprNow)), Math.max(1, Math.round(h * dprNow))];
    });
  }
  function createPassCommand(fragment, passOptions, targetId, resolutionSource) {
    const builtins = scanBuiltins(fragment);
    const uniforms = { ...passOptions.uniforms };
    applyBuiltins(uniforms, builtins, builtinValues, resolutionSource);
    const textures = {};
    for (const [name, ref] of Object.entries(passOptions.inputs ?? {})) {
      textures[name] = { textureId: ref.textureId };
    }
    const compiled = compileDrawSpec({
      shader: { glsl: { vertex: PASS_VERT_GLSL, fragment } },
      pipeline: { depth: { test: "always", write: false }, raster: { cull: "none" } },
      attributes: {
        position: { data: FULLSCREEN_QUAD.positions, size: 2 },
        uv: { data: FULLSCREEN_QUAD.uvs, size: 2 }
      },
      uniforms,
      textures,
      count: FULLSCREEN_QUAD.vertexCount
    }, ctx);
    return withTarget(compiled, targetId, passOptions.clear === true);
  }
  function texture(width, height, options2) {
    const mipLevels = options2?.mipLevels ?? 1;
    const format = options2?.format;
    const textureId = gl.createTexture(width, height, { mipLevels, maxAnisotropy: options2?.maxAnisotropy, format, layers: options2?.layers });
    const bytesPerPixel2 = format === "rgba16f" ? 8 : format === "rgba32f" ? 16 : 4;
    const memBytes = Math.round(width * height * (options2?.layers ?? 1) * bytesPerPixel2 * (mipLevels > 1 ? 4 / 3 : 1));
    statsCollector?.addMemory(memBytes);
    const handle = makeTextureHandle(textureId, width, height, mipLevels, memBytes);
    textureRegistry.register(handle, textureId);
    return handle;
  }
  function attachTexture(textureId, width, height, mipLevels = 1) {
    return makeTextureHandle(textureId, width, height, Math.max(1, mipLevels), 0);
  }
  function makeTextureViewHandle(viewId, textureId, baseMipLevel, mipLevelCount, onDispose) {
    let viewDisposed = false;
    return {
      viewId,
      textureId,
      baseMipLevel,
      mipLevelCount,
      dispose: () => {
        if (viewDisposed)
          return;
        viewDisposed = true;
        onDispose?.();
        try {
          gl.deleteTextureView(viewId);
        } catch {}
      }
    };
  }
  function attachView(viewId, textureId, baseMipLevel = 0, mipLevelCount) {
    return makeTextureViewHandle(viewId, textureId, baseMipLevel, mipLevelCount);
  }
  function makeTextureHandle(textureId, width, height, mipLevels, memBytes) {
    let manuallyDisposed = false;
    const subViews = new Set;
    const handle = {
      textureId,
      width,
      height,
      mipLevels,
      upload: (source, options2 = {}) => streamTexture(uploads, source, width, height, (tile, bytes) => gl.texSubImage2D(textureId, tile.x, tile.y, tile.width, tile.height, bytes), options2),
      uploadImage: (source, options2) => gl.texImage2DFromSource(textureId, source, options2),
      uploadSubImage: (x, y, source, options2) => gl.texSubImage2DFromSource(textureId, x, y, source, options2),
      uploadMip: (level, source, options2) => gl.texImage2DLevel(textureId, level, source, options2),
      createView: (viewOptions) => {
        const viewId = gl.createTextureView(textureId, viewOptions);
        const view = makeTextureViewHandle(viewId, textureId, viewOptions?.baseMipLevel ?? 0, viewOptions?.mipLevelCount, () => {
          subViews.delete(view);
        });
        subViews.add(view);
        return view;
      },
      dispose: () => {
        if (manuallyDisposed)
          return;
        manuallyDisposed = true;
        for (const view of subViews)
          view.dispose();
        subViews.clear();
        gl.deleteTexture(textureId);
        if (memBytes > 0)
          statsCollector?.subMemory(memBytes);
        textureRegistry.unregister(handle);
      }
    };
    return handle;
  }
  function live(spec, deps = [], props = {}) {
    const compiled = compileDrawSpec(spec, ctx);
    const liveCommand = createLiveCommand(segments, (w) => compiled.record(props, frameCtx, w), deps);
    lives.push(liveCommand);
    return liveCommand;
  }
  function frame(callback) {
    frameCallbacks.push(callback);
    frameCallbacksVersion++;
    return { cancel: () => {
      removeItem(frameCallbacks, callback);
      frameCallbacksVersion++;
    } };
  }
  let frameCallbacksVersion = 0;
  let frameCallbacksSnapshot = [];
  let frameCallbacksSnapshotVersion = -1;
  function setDpr(dpr) {
    if (!(dpr > 0) || !Number.isFinite(dpr))
      return;
    const next = Math.min(8, dpr);
    if (next === dprOpt)
      return;
    dprOpt = next;
    resize(lastCssWidth, lastCssHeight);
  }
  function resize(cssWidth, cssHeight) {
    const dprNow = canvasDpr(canvas, dprOpt);
    if (cssWidth === lastCssWidth && cssHeight === lastCssHeight && dprNow === lastDpr)
      return;
    lastCssWidth = cssWidth;
    lastCssHeight = cssHeight;
    lastDpr = dprNow;
    const bufferWidth = Math.max(1, Math.round(cssWidth * dprNow));
    const bufferHeight = Math.max(1, Math.round(cssHeight * dprNow));
    if (canvas.width !== bufferWidth)
      canvas.width = bufferWidth;
    if (canvas.height !== bufferHeight)
      canvas.height = bufferHeight;
    lastBufferW = canvas.width;
    lastBufferH = canvas.height;
    size.value = [cssWidth, cssHeight];
    pendingPresentRefresh = true;
    gl.setViewport(bufferWidth, bufferHeight);
  }
  function syncCanvasState() {
    const w = canvas.width;
    const h = canvas.height;
    if (w !== lastBufferW || h !== lastBufferH) {
      options.onGlError?.(`canvas state heal: the drawing buffer moved to ${w}x${h} (tracked ${lastBufferW}x${lastBufferH}) without our resize — the viewport re-synced`);
      lastBufferW = w;
      lastBufferH = h;
      lastCssWidth = -1;
      pendingPresentRefresh = true;
      gl.setViewport(w, h);
    }
    if ((++dprPollFrame & 63) === 0 && dprOpt === undefined && !isOffscreenCanvas(canvas) && canvas.clientWidth > 0) {
      const live2 = canvasDpr(canvas, undefined);
      if (live2 !== lastDpr) {
        lastCssWidth = -1;
        resize(canvas.clientWidth, canvas.clientHeight);
      }
    }
  }
  function step(nowMs2) {
    updateFrameContext(nowMs2);
    statsCollector?.beginFrame();
    transients.beginFrame();
    syncCanvasState();
    try {
      stepFrame();
      frameErrorCount = 0;
    } catch (error) {
      frameErrorCount++;
      options.onGlError?.(`frame error: ${error instanceof Error ? error.message : String(error)}`);
      if (frameErrorCount >= 3) {
        running = false;
        options.onGlError?.(`detected ${frameErrorCount} consecutive frame errors — rendering stopped`);
        return;
      }
    }
    statsCollector?.endFrame();
    drainGlErrors();
  }
  function service(nowMs2) {
    updateFrameContext(nowMs2);
    statsCollector?.beginFrame();
    transients.beginFrame();
    syncCanvasState();
    statsCollector?.endFrame();
    drainGlErrors();
  }
  let frameErrorCount = 0;
  let frameRecorded = false;
  function stepFrame() {
    epoch.frame(() => {
      options.transport?.sampleAll();
      for (const feed2 of feeds)
        feed2.sync();
      time.value = frameCtx.time;
      writer.reset();
      writer.emit(OpCode.BeginPass, 0, 0, 0, 0);
      buildFrame(lives, writer);
      emitFrameCallbacks();
      if (frameRecorded || lives.length > 0) {
        writer.emit(OpCode.EndPass, 0, 0, 0, 0);
        executor.run(writerView(writer));
      } else {
        writer.reset();
      }
      pendingPresentRefresh = false;
      frameRecorded = false;
      uploads.drain();
    });
  }
  let lastGlErrorKey = "";
  let drainTick = 0;
  let drainHunting = false;
  function drainGlErrors() {
    if (rawContext === null)
      return;
    if (!drainHunting && (++drainTick & 7) !== 0)
      return;
    const codes = [];
    for (let i = 0;i < 16; i++) {
      const code = rawContext.getError();
      if (code === 0)
        break;
      codes.push(code);
    }
    if (codes.length === 0) {
      lastGlErrorKey = "";
      drainHunting = false;
      return;
    }
    const key = codes.join(",");
    drainHunting = true;
    if (key === lastGlErrorKey)
      return;
    lastGlErrorKey = key;
    const described = codes.map((c) => `${glErrorName(c)} (0x${c.toString(16)})`).join(", ");
    options.onGlError?.(`GL error: ${described} — an error accumulated in the last frame (texture creation/uploads/draw)`);
  }
  function updateFrameContext(nowMs2) {
    frameCtx.time = (nowMs2 - startedAt) / 1000;
    frameCtx.dt = (nowMs2 - lastNow) / 1000;
    frameCtx.aspect = aspect.peek();
    frameCtx.size = size.peek();
    frameCtx.resized = pendingPresentRefresh;
    lastNow = nowMs2;
  }
  function emitFrameCallbacks() {
    if (frameCallbacksSnapshotVersion !== frameCallbacksVersion) {
      frameCallbacksSnapshot = [...frameCallbacks];
      frameCallbacksSnapshotVersion = frameCallbacksVersion;
    }
    for (const callback of frameCallbacksSnapshot)
      callback(frameCtx, recordIntoWriter);
  }
  function recordIntoWriter(command2, props = {}) {
    command2.record(props, frameCtx, writer);
    statsCollector?.addDrawCall();
    frameRecorded = true;
  }
  function start() {
    if (running)
      return;
    if (contextLost) {
      options.onGlError?.("renderer.start() after a WebGL context loss — the context is dead; re-boot the renderer on a NEW canvas to recover");
      return;
    }
    running = true;
    scheduleNext();
  }
  function scheduleNext() {
    const request = options.requestFrame ?? requestFrameDefault;
    cancelScheduled = request((timestamp) => {
      if (!running || contextLost)
        return;
      step(timestamp);
      if (!running || contextLost)
        return;
      scheduleNext();
    });
  }
  function stop() {
    running = false;
    cancelScheduled?.();
    cancelScheduled = null;
  }
  function observeSize(canvas2, options2) {
    if (options2.observeResize === false)
      return null;
    if (isOffscreenCanvas(canvas2))
      return null;
    if (typeof ResizeObserver === "undefined")
      return null;
    const observer = new ResizeObserver(() => {
      if (canvas2.clientWidth <= 0 || canvas2.clientHeight <= 0)
        return;
      const [cssW, cssH] = getCanvasCssSize(canvas2);
      const verdict = layoutGuard.classify(cssW, cssH);
      if (verdict.verdict !== "apply")
        return;
      resize(verdict.cssWidth, verdict.cssHeight);
    });
    observer.observe(canvas2);
    return observer;
  }
  function feed(feedOptions) {
    const rendererFeed = createRendererFeedGL(gl, feedOptions);
    feeds.add(rendererFeed);
    return rendererFeed;
  }
  function dispose() {
    if (disposed)
      return;
    disposed = true;
    stop();
    resizeObserver?.disconnect();
    for (const rendererFeed of feeds)
      rendererFeed.dispose();
    feeds.clear();
    if (rawContext !== null) {
      try {
        canvas.removeEventListener?.("webglcontextlost", onContextLost);
      } catch {}
      try {
        canvas.removeEventListener?.("webglcontextrestored", onContextRestored);
      } catch {}
      try {
        const code = rawContext.getError();
        if (code !== 0 && String(code) !== lastGlErrorKey) {
          options.onGlError?.(`GL error: ${glErrorName(code)} (0x${code.toString(16)}) — drained at dispose (an error accumulated in the renderer's final frames)`);
        }
      } catch {}
      try {
        const lose = rawContext.getExtension?.("WEBGL_lose_context");
        lose?.loseContext?.();
        contextLost = true;
      } catch {}
    }
  }
  const multiDrawActive = (options.multiDraw ?? true) && (typeof gl.multiDrawArraysInstanced === "function" || typeof gl.multiDrawElementsInstanced === "function");
  const probedCaps = (() => {
    if (options.caps !== undefined)
      return options.caps;
    if (rawContext === null)
      return null;
    try {
      const query = probeGLCaps(makeGLProbe(rawContext));
      if (query.features.has("timestamp-query")) {
        const timer = createGLGpuTimer(rawContext);
        if (timer !== null) {
          statsCollector.setGpuTimer(timer);
        }
      }
      return createCaps(query, () => statsCollector.snapshot());
    } catch {
      return null;
    }
  })();
  return {
    gl,
    rendererInfo,
    caps: probedCaps,
    get multiDraw() {
      return multiDrawActive;
    },
    size,
    aspect,
    time,
    uploads,
    transients,
    transport: options.transport ?? null,
    feed,
    texture,
    attachTexture,
    attachView,
    restoreResources: session !== null ? (options2) => session.restore(options2?.workingSet) : undefined,
    ensureResident: session !== null ? (resourceId) => session.ensureResident(resourceId) : undefined,
    evictLRU: session !== null ? (options2) => session.evictLRU(options2) : undefined,
    residencyStats: session !== null ? () => session.residencyStats() : undefined,
    command,
    pass,
    surface,
    live,
    frame,
    resize,
    setDpr,
    step,
    service,
    start,
    stop,
    dispose,
    get info() {
      return statsCollector.snapshot();
    }
  };
}
function acquireWebGL2(canvas, overrides) {
  const attempts = [
    { antialias: true, preserveDrawingBuffer: true, alpha: false, powerPreference: "high-performance" },
    { antialias: false, preserveDrawingBuffer: true, alpha: false, powerPreference: "high-performance" },
    { alpha: false, powerPreference: "high-performance" }
  ];
  for (const base of attempts) {
    const gl = canvas.getContext("webgl2", { ...base, ...overrides });
    if (gl !== null)
      return gl;
  }
  const inIframe = typeof window !== "undefined" && window.self !== window.top;
  throw new Error(inIframe ? "rune: WebGL2 is unavailable inside this preview window (an iframe without GPU access). " + "Open the page directly in the browser — in a new Chrome/Edge/Safari tab." : "rune: WebGL2 is unavailable. Enable hardware acceleration in the browser settings " + "(system → Use hardware acceleration, restart) or open the file in an " + "up-to-date Chrome/Edge/Firefox.");
}
function defaultNow() {
  return performance.now();
}
function glErrorName(code) {
  switch (code) {
    case 1280:
      return "INVALID_ENUM";
    case 1281:
      return "INVALID_VALUE";
    case 1282:
      return "INVALID_OPERATION";
    case 1283:
      return "STACK_OVERFLOW";
    case 1284:
      return "STACK_UNDERFLOW";
    case 1285:
      return "OUT_OF_MEMORY";
    case 1286:
      return "INVALID_FRAMEBUFFER_OPERATION";
    case 37442:
      return "CONTEXT_LOST_WEBGL";
    default:
      return `UNKNOWN_${code}`;
  }
}
function requestFrameDefault(callback) {
  const id = requestAnimationFrame(callback);
  return () => cancelAnimationFrame(id);
}
function removeItem(list, item) {
  const at = list.indexOf(item);
  if (at >= 0)
    list.splice(at, 1);
}
function makeTextureFinalizationRegistry(disposeGpu) {
  if (typeof FinalizationRegistry === "undefined") {
    return { register: () => {}, unregister: () => {} };
  }
  const registry = new FinalizationRegistry((textureId) => {
    try {
      disposeGpu(textureId);
    } catch {}
  });
  return {
    register: (target, heldValue) => registry.register(target, heldValue),
    unregister: (target) => registry.unregister(target)
  };
}

// packages/gl/src/webgpuRenderer.ts
init_src();

// packages/webgpu/src/wgslReflect.ts
function alignOf(type) {
  const arr = arrayOf(type);
  return alignOfBase(arr !== null ? arr.elem : type);
}
function alignOfBase(type) {
  if (type.startsWith("mat4x4"))
    return 16;
  if (type.startsWith("vec4"))
    return 16;
  if (type.startsWith("vec3"))
    return 16;
  if (type.startsWith("vec2"))
    return 8;
  return 4;
}
function sizeOf(type) {
  const arr = arrayOf(type);
  if (arr !== null) {
    const elemSize = sizeOfBase(arr.elem);
    const stride = Math.ceil(elemSize / alignOfBase(arr.elem)) * alignOfBase(arr.elem);
    return stride * arr.count;
  }
  return sizeOfBase(type);
}
function sizeOfBase(type) {
  if (type.startsWith("mat4x4"))
    return 64;
  if (type.startsWith("vec4"))
    return 16;
  if (type.startsWith("vec3"))
    return 12;
  if (type.startsWith("vec2"))
    return 8;
  return 4;
}
function arrayOf(type) {
  const match = /^array\s*<\s*(mat4x4|vec4|vec3|vec2|f32)\s*(?:<\s*f32\s*>)?\s*,\s*(\d+)\s*>$/.exec(type.trim());
  if (match === null)
    return null;
  return { elem: match[1] === "f32" ? "f32" : `${match[1]}<f32>`, count: Number(match[2]) };
}
var reflectionCache3 = new Map;
var CACHE_LIMIT3 = 512;
function reflectWgsl2(wgsl) {
  const cached = reflectionCache3.get(wgsl);
  if (cached !== undefined)
    return cached;
  const uniforms = scanUniforms2(wgsl);
  const reflection = {
    uniforms,
    attributes: [...scanAttributes2(wgsl)].sort(byLocation2),
    textures: scanTextures(wgsl),
    storages: scanStorages(wgsl),
    uniformBytes: uniformBytes(uniforms)
  };
  if (reflectionCache3.size < CACHE_LIMIT3)
    reflectionCache3.set(wgsl, reflection);
  return reflection;
}
function scanUniforms2(wgsl) {
  const varMatch = /@group\(0\)\s*@binding\(0\)\s*var<uniform>\s+(\w+)\s*:\s*(\w+)/.exec(wgsl);
  if (varMatch === null)
    return [];
  const structName = varMatch[2];
  const structRe = new RegExp(`struct\\s+${structName}\\s*\\{([\\s\\S]*?)\\}`);
  const structMatch = structRe.exec(wgsl);
  if (structMatch === null)
    return [];
  const fields = [];
  let cursor = 0;
  for (const raw of splitStructFields(structMatch[1])) {
    const normalized = raw.trim().replace(/\s+/g, " ");
    const field = /^(\w+)\s*:\s*(.+)$/.exec(normalized);
    if (field === null)
      continue;
    const type = field[2].trim().replace(/,\s*$/, "");
    cursor = align(cursor, alignOf(type));
    fields.push({ name: field[1], offset: cursor, size: sizeOf(type), type });
    cursor += sizeOf(type);
  }
  return fields;
}
function splitStructFields(body) {
  const out = [];
  let depth2 = 0;
  let start = 0;
  for (let i = 0;i < body.length; i++) {
    const c = body.charCodeAt(i);
    if (c === 60)
      depth2++;
    else if (c === 62)
      depth2--;
    else if (c === 44 && depth2 === 0) {
      out.push(body.slice(start, i));
      start = i + 1;
    }
  }
  const tail = body.slice(start);
  if (tail.trim() !== "")
    out.push(tail);
  return out;
}
function scanAttributes2(wgsl) {
  const found = [];
  const vertexFn = /@vertex\s+fn\s+\w+\s*\(([\s\S]*?)\)\s*->/.exec(wgsl);
  if (vertexFn === null)
    return [];
  const re = /@location\((\d+)\)\s*(\w+)\s*:\s*(?:(vec2|vec3|vec4)<f32>|f32)/g;
  for (const match of vertexFn[1].matchAll(re)) {
    const size = match[3] === undefined ? 1 : vecSize2(match[3]);
    found.push({ name: match[2], location: Number(match[1]), size });
  }
  return found;
}
function scanTextures(wgsl) {
  const found = [];
  for (const match of wgsl.matchAll(/@group\(1\)[^\n;]*var\s+(\w+)\s*:\s*(texture_2d<f32>|texture_2d_array<f32>|sampler)/g)) {
    const bMatch = /@binding\((\d+)\)/.exec(match[0]);
    found.push({
      name: match[1],
      kind: match[2] === "sampler" ? "sampler" : "texture_2d",
      binding: bMatch !== null ? Number(bMatch[1]) : -1
    });
  }
  return found;
}
function scanStorages(wgsl) {
  const found = [];
  for (const match of wgsl.matchAll(/var<storage,\s*read>\s+(\w+)/g)) {
    const at = match.index ?? 0;
    const from = Math.max(wgsl.lastIndexOf(";", at), wgsl.lastIndexOf("{", at), wgsl.lastIndexOf("}", at)) + 1;
    const head = wgsl.slice(from, at);
    const g = /@group\((\d+)\)/.exec(head);
    if (g === null)
      continue;
    const b = /@binding\((\d+)\)/.exec(head);
    found.push({ name: match[1], group: Number(g[1]), binding: b !== null ? Number(b[1]) : -1 });
  }
  return found;
}
function uniformBytes(fields) {
  if (fields.length === 0)
    return 0;
  const last = fields[fields.length - 1];
  return align(last.offset + last.size, 16);
}
function align(value, alignment) {
  return Math.ceil(value / alignment) * alignment;
}
function vecSize2(type) {
  if (type === "vec4")
    return 4;
  if (type === "vec3")
    return 3;
  if (type === "vec2")
    return 2;
  return 1;
}
function byLocation2(a, b) {
  return a.location - b.location;
}
// packages/webgpu/src/sliceArena.ts
var ALIGN = 256;
function createSliceArena(capacityBytes) {
  const bytes = new Uint8Array(capacityBytes);
  const floats = new Float32Array(bytes.buffer);
  let cursor = 0;
  let dirty = [];
  function alloc(sizeBytes) {
    const size = Math.max(ALIGN, Math.ceil(sizeBytes / ALIGN) * ALIGN);
    if (cursor + size > capacityBytes) {
      throw new Error(`rune: slice arena overflowed (${capacityBytes} B)`);
    }
    const offset = cursor;
    cursor += size;
    return offset;
  }
  function allocSlice(sizeBytes) {
    const base = Math.ceil(cursor / ALIGN) * ALIGN;
    if (base + sizeBytes > capacityBytes) {
      throw new Error(`rune: slice arena overflowed (${capacityBytes} B)`);
    }
    cursor = base + sizeBytes;
    return { base, bytes: sizeBytes };
  }
  function slotAt(slice, offset, size) {
    return { offset: slice.base + offset, size };
  }
  function writeVec4(slot, x, y, z, w) {
    const at = slot.offset >> 2;
    if (Math.fround(x) !== floats[at] || Math.fround(y) !== floats[at + 1] || Math.fround(z) !== floats[at + 2] || Math.fround(w) !== floats[at + 3]) {
      floats[at] = x;
      floats[at + 1] = y;
      floats[at + 2] = z;
      floats[at + 3] = w;
      markDirty(slot.offset, slot.offset + slot.size);
    }
  }
  function markDirty(from, to) {
    for (const range of dirty) {
      if (from >= range.from && to <= range.to)
        return;
    }
    dirty.push({ from, to });
  }
  function dirtyRanges() {
    if (dirty.length === 0)
      return [];
    const sorted = [...dirty].sort((a, b) => a.from - b.from);
    const merged = [];
    for (const range of sorted) {
      const last = merged[merged.length - 1];
      if (last !== undefined && range.from - last.to < ALIGN) {
        if (range.to > last.to)
          last.to = range.to;
      } else {
        merged.push({ from: range.from, to: range.to });
      }
    }
    return merged;
  }
  function clearDirty() {
    dirty = [];
  }
  function reset() {
    cursor = 0;
  }
  function used() {
    return cursor;
  }
  return {
    bytes,
    floats,
    alloc,
    allocSlice,
    slotAt,
    writeVec4,
    dirtyRanges,
    clearDirty,
    reset,
    used,
    get usedBytes() {
      return cursor;
    }
  };
}
// packages/webgpu/src/pipeline/pipelineCache.ts
function createPipelineCache() {
  const ids = new Map;
  let next = 1;
  return {
    get size() {
      return next - 1;
    },
    idOf(desc, shaderId, layoutKey) {
      const key = structuralKey(desc, shaderId, layoutKey);
      const known = ids.get(key);
      if (known !== undefined)
        return known;
      const id = next++;
      ids.set(key, id);
      return id;
    }
  };
}
function structuralKey(desc, shaderId, layoutKey) {
  return shaderId + "|" + depthKey(desc.depth) + "|" + blendKey(desc.blend) + "|" + rasterKey(desc.raster) + "|" + (desc.primitive ?? "triangles") + "|" + (layoutKey ?? "layout:default");
}
function depthKey(depth2) {
  if (depth2 === false)
    return "off";
  if (depth2 === undefined)
    return "less:1";
  const test = depth2.test;
  if (test === undefined || test === null)
    return depth2.write === false ? "less:0" : "less:1";
  return test + ":" + (depth2.write === false ? 0 : 1);
}
function blendKey(blend) {
  if (blend === false || blend === undefined)
    return "off";
  return blend.src + "/" + blend.dst + "/" + (blend.equation ?? "add");
}
function rasterKey(raster) {
  if (raster === undefined)
    return "off";
  const cull = raster.cull;
  const front = raster.frontFace;
  return (cull === undefined || cull === null ? "none" : cull) + "/" + (front === undefined || front === null ? "ccw" : front);
}
// packages/webgpu/src/command.ts
init_src();
function createWgpuContext(arena, drawRing = 1) {
  const ring2 = Math.max(1, Math.floor(drawRing));
  let nextPipeline = 1;
  const cache = createPipelineCache();
  const shaderIds = new Map;
  let nextShaderId = 1;
  let pendingUploads = null;
  const commands = [];
  return {
    arena,
    commands,
    drawRing: ring2,
    get pendingUploads() {
      return pendingUploads;
    },
    activateUploadQueue() {
      if (pendingUploads === null) {
        pendingUploads = [];
        for (const command of commands) {
          if (command.needsUpload)
            pendingUploads.push(command);
        }
      }
      return pendingUploads;
    },
    pipelineOf(desc, wgsl, layoutKey) {
      let shaderId = shaderIds.get(wgsl);
      if (shaderId === undefined) {
        shaderId = nextShaderId++;
        shaderIds.set(wgsl, shaderId);
      }
      return cache.idOf(desc ?? {}, shaderId, layoutKey);
    },
    nextPipelineId: () => nextPipeline++
  };
}
function compileWgslSpec(spec, ctx) {
  const reflection = reflectWgsl2(spec.shader.wgsl);
  const id = ctx.commands.length;
  let recordCursor = 0;
  const attrOrder = orderedAttributes(reflection, spec);
  const pipelineId = ctx.pipelineOf(spec.pipeline, spec.shader.wgsl, vertexLayoutKey(attrOrder));
  if (reflection.storages.length > 1) {
    throw new Error(`rune: a command's WGSL declares ${reflection.storages.length} read-only storage vars — the render path's contract is exactly one, at @group(2) @binding(0)`);
  }
  if (reflection.storages.length === 1) {
    const s = reflection.storages[0];
    if (s.group !== 2 || s.binding !== 0) {
      throw new Error(`rune: the storage "${s.name}" must be declared @group(2) @binding(0) (got group ${s.group}, binding ${s.binding}) — the render path's fixed slot`);
    }
    if (spec.storage === undefined) {
      throw new Error(`rune: the WGSL declares the storage "${s.name}" but the spec has no storage: { bufferId } — bind the source (e.g. the scene's visibility bitset) or drop the declaration`);
    }
  }
  if (reflection.storages.length === 0 && spec.storage !== undefined) {
    throw new Error("rune: spec.storage is set but the WGSL declares no @group(2) @binding(0) var<storage, read> — the binding would be dead");
  }
  const uniformBytes2 = Math.max(256, reflection.uniformBytes);
  const sliceOffsets = [];
  for (let i = 0;i < ctx.drawRing; i++)
    sliceOffsets.push(ctx.arena.alloc(uniformBytes2));
  const sliceOffset = sliceOffsets[0];
  const sliceBytes = uniformBytes2;
  const dirtySlots = new Uint8Array(ctx.drawRing);
  const bindings = reflection.uniforms.map((field) => ({
    name: field.name,
    shape: shapeOf(field.type ?? ""),
    slot: { offset: field.offset, size: field.size }
  }));
  const usedBytes = reflection.uniforms.length > 0 ? reflection.uniforms[reflection.uniforms.length - 1].offset + reflection.uniforms[reflection.uniforms.length - 1].size : 0;
  const fields = reflection.uniforms.map((info) => {
    const declared = spec.uniforms?.[info.name];
    const kindCode = declared === undefined ? 3 : typeof declared === "function" ? 0 : typeof declared === "object" && declared !== null && ("peek" in declared) ? 1 : 2;
    return {
      name: info.name,
      offset: info.offset,
      size: info.size,
      type: info.type,
      declared,
      kindCode,
      stable: spec.stableUniforms?.includes(info.name) === true,
      frozen: spec.frozenUniforms?.includes(info.name) === true,
      lastRefs: new Array(ctx.drawRing)
    };
  });
  const countStatic = typeof spec.count === "number" ? spec.count : null;
  const instancesStatic = spec.instances !== undefined && typeof spec.instances === "number" ? spec.instances : null;
  const floats = ctx.arena.floats;
  const laneSliceBase = sliceOffset >> 2;
  function recordSingleRing(props, frameCtx, writer) {
    const queue2 = ctx.pendingUploads;
    for (let f = 0;f < fields.length; f++) {
      const field = fields[f];
      let value;
      switch (field.kindCode) {
        case 0:
          value = field.declared(props, frameCtx);
          break;
        case 1:
          value = field.declared.peek();
          break;
        case 2:
          value = field.declared;
          break;
        default:
          continue;
      }
      if (value === undefined)
        continue;
      if (field.stable || field.frozen) {
        const last = field.lastRefs[0];
        if (field.frozen ? last !== undefined : last === value)
          continue;
        field.lastRefs[0] = value;
      }
      const base = laneSliceBase + (field.offset >> 2);
      let changed = false;
      if (value instanceof Float32Array) {
        const lanes = field.size >> 2;
        const n = value.length < lanes ? value.length : lanes;
        let at = 0;
        let b = base;
        for (;at + 4 <= n; at += 4, b += 4) {
          let next = value[at], cur = floats[b];
          if (next !== cur && !(next !== next && cur !== cur)) {
            floats[b] = next;
            changed = true;
          }
          next = value[at + 1];
          cur = floats[b + 1];
          if (next !== cur && !(next !== next && cur !== cur)) {
            floats[b + 1] = next;
            changed = true;
          }
          next = value[at + 2];
          cur = floats[b + 2];
          if (next !== cur && !(next !== next && cur !== cur)) {
            floats[b + 2] = next;
            changed = true;
          }
          next = value[at + 3];
          cur = floats[b + 3];
          if (next !== cur && !(next !== next && cur !== cur)) {
            floats[b + 3] = next;
            changed = true;
          }
        }
        for (;at < n; at++, b++) {
          const next = value[at], cur = floats[b];
          if (next !== cur && !(next !== next && cur !== cur)) {
            floats[b] = next;
            changed = true;
          }
        }
        for (;at < lanes; at++, b++) {
          if (floats[b] !== 0) {
            floats[b] = 0;
            changed = true;
          }
        }
      } else if (typeof value === "number") {
        const lanes = field.size >> 2;
        const f0 = Math.fround(value);
        for (let at = 0;at < lanes; at++) {
          const next = at === 0 ? f0 : 0;
          const b = base + at;
          const cur = floats[b];
          if (next !== next && cur !== cur)
            continue;
          if (next !== cur) {
            floats[b] = next;
            changed = true;
          }
        }
      } else {
        const numbers = value;
        const first = numbers[0];
        if (first !== null && first !== undefined && typeof first === "object" && (Array.isArray(first) || ArrayBuffer.isView(first))) {
          const rows = numbers;
          const lanes = field.size >> 2;
          let lane = 0;
          for (let row = 0;row < rows.length && lane < lanes; row++) {
            const r = rows[row];
            if (r !== null && r !== undefined && typeof r === "object" && (Array.isArray(r) || ArrayBuffer.isView(r))) {
              const entries = r;
              for (let j = 0;j < entries.length && lane < lanes; j++) {
                const next = entries[j] ?? 0;
                const b = base + lane;
                const cur = floats[b];
                if (!(next !== next && cur !== cur) && Math.fround(next) !== cur) {
                  floats[b] = next;
                  changed = true;
                }
                lane++;
              }
            } else {
              const next = typeof r === "number" ? r : r ?? 0;
              const b = base + lane;
              const cur = floats[b];
              if (!(next !== next && cur !== cur) && Math.fround(next) !== cur) {
                floats[b] = next;
                changed = true;
              }
              lane++;
            }
          }
          for (;lane < lanes; lane++) {
            const b = base + lane;
            if (floats[b] !== 0) {
              floats[b] = 0;
              changed = true;
            }
          }
        } else {
          const lanes = field.size >> 2;
          for (let at = 0;at < lanes; at++) {
            const next = numbers[at] ?? 0;
            const b = base + at;
            const cur = floats[b];
            if (next !== next && cur !== cur)
              continue;
            if (Math.fround(next) !== cur) {
              floats[b] = next;
              changed = true;
            }
          }
        }
      }
      if (changed)
        markSlotDirty(command, 0, queue2);
    }
    const count = countStatic !== null ? countStatic : resolveNumber2(spec.count, props, frameCtx);
    const instances = instancesStatic !== null ? instancesStatic : spec.instances === undefined ? 1 : resolveNumber2(spec.instances, props, frameCtx);
    writer.emit(OpCode.Draw, id, 0, count, instances);
  }
  function recordRing(props, frameCtx, writer) {
    const queue2 = ctx.pendingUploads;
    const ringIndex = recordCursor % ctx.drawRing;
    recordCursor = recordCursor + 1;
    const sliceBase = sliceOffsets[ringIndex];
    for (let f = 0;f < fields.length; f++) {
      const field = fields[f];
      let value;
      switch (field.kindCode) {
        case 0:
          value = field.declared(props, frameCtx);
          break;
        case 1:
          value = field.declared.peek();
          break;
        case 2:
          value = field.declared;
          break;
        default:
          continue;
      }
      if (value === undefined)
        continue;
      if (field.stable || field.frozen) {
        const last = field.lastRefs[ringIndex];
        if (field.frozen ? last !== undefined : last === value)
          continue;
        field.lastRefs[ringIndex] = value;
      }
      const base = sliceBase + field.offset >> 2;
      let changed = false;
      if (value instanceof Float32Array) {
        const lanes = field.size >> 2;
        const n = value.length < lanes ? value.length : lanes;
        let at = 0;
        for (;at + 4 <= n; at += 4) {
          const b = base + at;
          let next = value[at], cur = floats[b];
          if (next !== cur && !(next !== next && cur !== cur)) {
            floats[b] = next;
            changed = true;
          }
          next = value[at + 1];
          cur = floats[b + 1];
          if (next !== cur && !(next !== next && cur !== cur)) {
            floats[b + 1] = next;
            changed = true;
          }
          next = value[at + 2];
          cur = floats[b + 2];
          if (next !== cur && !(next !== next && cur !== cur)) {
            floats[b + 2] = next;
            changed = true;
          }
          next = value[at + 3];
          cur = floats[b + 3];
          if (next !== cur && !(next !== next && cur !== cur)) {
            floats[b + 3] = next;
            changed = true;
          }
        }
        for (;at < n; at++) {
          const b = base + at;
          const next = value[at], cur = floats[b];
          if (next !== cur && !(next !== next && cur !== cur)) {
            floats[b] = next;
            changed = true;
          }
        }
        for (;at < lanes; at++) {
          const b = base + at;
          if (floats[b] !== 0) {
            floats[b] = 0;
            changed = true;
          }
        }
      } else if (typeof value === "number") {
        const lanes = field.size >> 2;
        for (let at = 0;at < lanes; at++) {
          const next = at === 0 ? value : 0;
          const b = base + at;
          const cur = floats[b];
          if (next !== next && cur !== cur)
            continue;
          if (Math.fround(next) !== cur) {
            floats[b] = next;
            changed = true;
          }
        }
      } else {
        const numbers = value;
        const first = numbers[0];
        if (first !== null && first !== undefined && typeof first === "object" && (Array.isArray(first) || ArrayBuffer.isView(first))) {
          const rows = numbers;
          const lanes = field.size >> 2;
          let lane = 0;
          for (let row = 0;row < rows.length && lane < lanes; row++) {
            const r = rows[row];
            if (r !== null && r !== undefined && typeof r === "object" && (Array.isArray(r) || ArrayBuffer.isView(r))) {
              const entries = r;
              for (let j = 0;j < entries.length && lane < lanes; j++) {
                const next = entries[j] ?? 0;
                const b = base + lane;
                const cur = floats[b];
                if (!(next !== next && cur !== cur) && Math.fround(next) !== cur) {
                  floats[b] = next;
                  changed = true;
                }
                lane++;
              }
            } else {
              const next = typeof r === "number" ? r : r ?? 0;
              const b = base + lane;
              const cur = floats[b];
              if (!(next !== next && cur !== cur) && Math.fround(next) !== cur) {
                floats[b] = next;
                changed = true;
              }
              lane++;
            }
          }
          for (;lane < lanes; lane++) {
            const b = base + lane;
            if (floats[b] !== 0) {
              floats[b] = 0;
              changed = true;
            }
          }
        } else {
          const lanes = field.size >> 2;
          for (let at = 0;at < lanes; at++) {
            const next = numbers[at] ?? 0;
            const b = base + at;
            const cur = floats[b];
            if (next !== next && cur !== cur)
              continue;
            if (Math.fround(next) !== cur) {
              floats[b] = next;
              changed = true;
            }
          }
        }
      }
      if (changed)
        markSlotDirty(command, ringIndex, queue2);
    }
    const count = countStatic !== null ? countStatic : resolveNumber2(spec.count, props, frameCtx);
    const instances = instancesStatic !== null ? instancesStatic : spec.instances === undefined ? 1 : resolveNumber2(spec.instances, props, frameCtx);
    writer.emit(OpCode.Draw, id, ringIndex, count, instances);
  }
  const command = {
    id,
    pipelineId,
    wgsl: spec.shader.wgsl,
    attrOrder,
    indices: spec.indices,
    storageId: spec.storage?.bufferId,
    pipeline: spec.pipeline ?? {},
    textureIds: boundTextures(reflection, spec),
    fields,
    bindings,
    slice: { base: sliceOffset, size: sliceBytes },
    sliceOffset,
    sliceBytes,
    sliceOffsets,
    uniformBytes: usedBytes,
    dirtySlots,
    uploadQueued: false,
    needsUpload: true,
    pipelineReady: false,
    record: ctx.drawRing === 1 ? recordSingleRing : recordRing
  };
  ctx.commands.push(command);
  const queue = ctx.pendingUploads;
  if (queue !== null) {
    command.uploadQueued = true;
    queue.push(command);
  }
  return command;
}
function shapeOf(type) {
  if (type.startsWith("mat4x4"))
    return "m4";
  if (type.startsWith("mat3x3"))
    return "m3";
  if (type.startsWith("mat2x2"))
    return "m2";
  if (type.startsWith("vec4"))
    return "f4";
  if (type.startsWith("vec3"))
    return "f3";
  if (type.startsWith("vec2"))
    return "f2";
  return "f";
}
function resolve2(declared, props, frameCtx) {
  if (declared === undefined)
    return;
  if (typeof declared === "function")
    return declared(props, frameCtx);
  if (typeof declared === "object" && declared !== null && "peek" in declared) {
    return declared.peek();
  }
  return declared;
}
function resolveNumber2(declared, props, frameCtx) {
  const value = resolve2(declared, props, frameCtx);
  return typeof value === "number" ? value : 0;
}
function orderedAttributes(reflection, spec) {
  return reflection.attributes.map((attr) => ({
    data: spec.attributes?.[attr.name]?.data ?? new Float32Array(attr.size),
    size: spec.attributes?.[attr.name]?.size ?? attr.size,
    stride: spec.attributes?.[attr.name]?.stride,
    offset: spec.attributes?.[attr.name]?.offset,
    step: spec.attributes?.[attr.name]?.step,
    bufferId: spec.attributes?.[attr.name]?.bufferId
  }));
}
function vertexLayoutKey(attrOrder) {
  return attrOrder.map((a) => `${a.size}:${a.stride ?? a.size * 4}:${a.offset ?? 0}:${a.step === "instance" ? "i" : "v"}`).join(",");
}
function boundTextures(reflection, spec) {
  const ids = [];
  for (const texture of reflection.textures) {
    if (texture.kind !== "texture_2d")
      continue;
    const handle = spec.textures?.[texture.name];
    if (handle !== undefined)
      ids.push(handle.textureId);
  }
  return ids;
}
function markSlotDirty(command, ringIndex, queue) {
  command.dirtySlots[ringIndex] = 1;
  command.needsUpload = true;
  if (queue !== null && !command.uploadQueued) {
    command.uploadQueued = true;
    queue.push(command);
  }
}
// packages/webgpu/src/executor.ts
function createGpuExecutor(options) {
  const gpu = options.gpu;
  const arena = options.arena;
  const commands = options.commands;
  const queue = options.context !== undefined ? options.context.activateUploadQueue() : null;
  const tierOn = options.multiDraw ?? true;
  const multiFn = gpu.multiDraw;
  const multiIndexedFn = gpu.multiDrawIndexed;
  const MAX_BATCH = 512;
  const runArgs = new Uint32Array(MAX_BATCH * 4);
  const dirtyScratch = [];
  let runCommand;
  let runLen = 0;
  let runRing = 0;
  const runIndexedArgs = new Uint32Array(MAX_BATCH * 5);
  let runIndexedCommand;
  let runIndexedLen = 0;
  let runIndexedRing = 0;
  function flushRun() {
    if (runLen === 0) {
      runCommand = undefined;
      return;
    }
    if (runLen === 1 || multiFn === undefined) {
      gpu.draw(runArgs[0], runArgs[1]);
    } else {
      const emitted = multiFn(runArgs, runLen);
      if (!emitted) {
        for (let m = 0;m < runLen; m++) {
          const b = m * 4;
          gpu.draw(runArgs[b], runArgs[b + 1]);
        }
      }
    }
    runLen = 0;
    runCommand = undefined;
  }
  function flushRunIndexed() {
    if (runIndexedLen === 0) {
      runIndexedCommand = undefined;
      return;
    }
    if (runIndexedLen === 1 || multiIndexedFn === undefined) {
      gpu.drawIndexed(runIndexedArgs[0], runIndexedArgs[1]);
    } else {
      const emitted = multiIndexedFn(runIndexedArgs, runIndexedLen);
      if (!emitted) {
        for (let m = 0;m < runIndexedLen; m++) {
          const b = m * 5;
          gpu.drawIndexed(runIndexedArgs[b], runIndexedArgs[b + 1]);
        }
      }
    }
    runIndexedLen = 0;
    runIndexedCommand = undefined;
  }
  function run(view) {
    uploadDirtySlices(view);
    for (let at = 0;at < view.count; at++) {
      const op = view.op[at];
      if (op === 1) {
        flushRunIndexed();
        flushRun();
        beginPass();
      } else if (op === 2)
        drawCommand(commands[view.a[at]], view.b[at], view.c[at], view.d[at]);
      else if (op === 3) {
        flushRunIndexed();
        flushRun();
        gpu.endPass();
      } else if (op === 4) {
        flushRunIndexed();
        flushRun();
        gpu.bindTarget(view.a[at], view.b[at] === 1);
      }
    }
    flushRunIndexed();
    flushRun();
    gpu.submit();
  }
  function uploadDirtySlices(view) {
    const dirty = dirtyScratch;
    dirty.length = 0;
    if (queue !== null) {
      for (let at = 0;at < queue.length; at++) {
        const command = queue[at];
        if (command !== undefined && command.needsUpload)
          dirty.push(command);
      }
      queue.length = 0;
    } else {
      for (let at = 0;at < view.count; at++) {
        if (view.op[at] !== 2)
          continue;
        const command = commands[view.a[at]];
        if (command !== undefined && command.needsUpload)
          dirty.push(command);
      }
    }
    if (dirty.length === 0)
      return;
    if (dirty.length > 1) {
      let sorted = true;
      let last = dirty[0].sliceOffset;
      for (let di = 1;di < dirty.length; di++) {
        const off = dirty[di].sliceOffset;
        if (off < last) {
          sorted = false;
          break;
        }
        last = off;
      }
      if (!sorted)
        dirty.sort(bySliceOffset);
    }
    let from = 0;
    let to = 0;
    let window2 = 0;
    let members = 0;
    let loneView;
    const flushRun2 = () => {
      if (members === 1 && loneView !== undefined) {
        gpu.uploadUniforms(from, loneView);
      } else if (members > 1) {
        gpu.uploadUniforms(from, arena.bytes.subarray(from, to), window2);
      }
      members = 0;
      loneView = undefined;
    };
    for (let di = 0;di < dirty.length; di++) {
      const command = dirty[di];
      const slots = command.dirtySlots;
      const offsets = command.sliceOffsets;
      const ringCount = offsets.length;
      const actualBytes = Math.min(command.uniformBytes ?? command.sliceBytes, command.sliceBytes);
      if (slots !== undefined && ringCount > 1) {
        for (let idx = 0;idx < ringCount; idx++) {
          if (slots[idx] !== 1)
            continue;
          const offset2 = offsets[idx];
          if (command.sliceViews === undefined)
            command.sliceViews = new Array(ringCount);
          if (command.sliceViews[idx] === undefined) {
            command.sliceViews[idx] = arena.bytes.subarray(offset2, offset2 + actualBytes);
          }
          const view2 = command.sliceViews[idx];
          slots[idx] = 0;
          const w2 = Math.ceil(view2.length / 256) * 256;
          if (members > 0 && offset2 - to < 256) {
            if (w2 > window2)
              window2 = w2;
            if (offset2 + view2.length > to)
              to = offset2 + view2.length;
            members++;
          } else {
            flushRun2();
            from = offset2;
            to = offset2 + view2.length;
            window2 = w2;
            members = 1;
            loneView = view2;
          }
        }
        command.uploadQueued = false;
        command.needsUpload = false;
        continue;
      }
      if (command.sliceView === undefined) {
        command.sliceView = arena.bytes.subarray(command.sliceOffset, command.sliceOffset + actualBytes);
      }
      command.needsUpload = false;
      command.uploadQueued = false;
      if (slots !== undefined)
        slots.fill(0);
      const offset = command.sliceOffset;
      const bytes = command.sliceView.length;
      const w = Math.ceil(bytes / 256) * 256;
      if (members > 0 && offset - to < 256) {
        if (w > window2)
          window2 = w;
        if (offset + bytes > to)
          to = offset + bytes;
        members++;
      } else {
        flushRun2();
        from = offset;
        to = offset + bytes;
        window2 = w;
        members = 1;
        loneView = command.sliceView;
      }
    }
    flushRun2();
  }
  function beginPass() {
    gpu.beginPass(0);
  }
  function drawCommand(command, ringIndex, count, instances) {
    if (command === undefined)
      return;
    const indexed = command.indices !== undefined;
    let member0Pending = false;
    let member0IndexedPending = false;
    if (tierOn && count > 0 && instances > 0) {
      if (!indexed) {
        if (command === runCommand && ringIndex === runRing && runLen < MAX_BATCH) {
          if (multiFn !== undefined) {
            const b = runLen * 4;
            runArgs[b] = count;
            runArgs[b + 1] = instances;
            runLen++;
            return;
          }
          gpu.draw(count, instances);
          return;
        }
        flushRunIndexed();
        flushRun();
        runCommand = command;
        runRing = ringIndex;
        runArgs[0] = count;
        runArgs[1] = instances;
        if (multiFn !== undefined) {
          runLen = 1;
          member0Pending = true;
        } else {
          runLen = 0;
        }
      } else {
        if (command === runIndexedCommand && ringIndex === runIndexedRing && runIndexedLen < MAX_BATCH) {
          if (multiIndexedFn !== undefined) {
            const b = runIndexedLen * 5;
            runIndexedArgs[b] = count;
            runIndexedArgs[b + 1] = instances;
            runIndexedLen++;
            return;
          }
          gpu.drawIndexed(count, instances);
          return;
        }
        flushRun();
        flushRunIndexed();
        runIndexedCommand = command;
        runIndexedRing = ringIndex;
        runIndexedArgs[0] = count;
        runIndexedArgs[1] = instances;
        if (multiIndexedFn !== undefined) {
          runIndexedLen = 1;
          member0IndexedPending = true;
        } else {
          runIndexedLen = 0;
        }
      }
    } else {
      flushRunIndexed();
      flushRun();
    }
    if (!command.pipelineReady) {
      gpu.ensurePipeline(command.pipelineId, command.wgsl, command.attrOrder.map((a) => a.stride !== undefined || a.step !== undefined ? { size: a.size, stride: a.stride, offset: a.offset ?? 0, step: a.step } : a.size), command.textureIds.length > 0, command.pipeline);
      command.pipelineReady = true;
    }
    gpu.usePipeline(command.pipelineId);
    gpu.bindUniforms(command.sliceOffsets[ringIndex] ?? command.sliceOffset);
    const storageId = command.storageId;
    if (storageId !== undefined)
      gpu.bindStorageBuffer(storageId);
    const attrOrder = command.attrOrder;
    for (let slot = 0;slot < attrOrder.length; slot++) {
      const attribute = attrOrder[slot];
      if (attribute.bufferId !== undefined)
        gpu.bindExternalVertexBuffer(slot, attribute.bufferId);
      else
        gpu.bindVertexBuffer(slot, attribute.data, attribute.size);
    }
    gpu.bindCommandTextures(command.textureIds);
    const indices = command.indices;
    if (indices !== undefined) {
      gpu.bindIndexBuffer(indices.data);
      if (!member0IndexedPending)
        gpu.drawIndexed(count, instances);
      return;
    }
    if (!member0Pending)
      gpu.draw(count, instances);
  }
  return { run };
}
function bySliceOffset(a, b) {
  return a.sliceOffset - b.sliceOffset;
}
// packages/webgpu/src/facade.ts
function externalImageSize(source) {
  if (typeof HTMLVideoElement !== "undefined" && source instanceof HTMLVideoElement) {
    return [source.videoWidth || 0, source.videoHeight || 0];
  }
  const vf = source;
  if (typeof vf.displayWidth === "number" && typeof vf.displayHeight === "number" && vf.displayWidth > 0) {
    return [vf.displayWidth, vf.displayHeight];
  }
  if (typeof vf.codedWidth === "number" && typeof vf.codedHeight === "number" && vf.codedWidth > 0) {
    return [vf.codedWidth, vf.codedHeight];
  }
  const s = source;
  return [s.width ?? 0, s.height ?? 0];
}
// packages/webgpu/src/gpuTimer.ts
function createGpuGpuTimer(device) {
  try {
    if (!device.features.has("timestamp-query"))
      return null;
  } catch {
    return null;
  }
  let querySet;
  try {
    querySet = device.createQuerySet({ type: "timestamp", count: 2 });
  } catch {
    return null;
  }
  const MAP_READ = globalThis.GPUBufferUsage?.MAP_READ ?? 1;
  const COPY_DST = globalThis.GPUBufferUsage?.COPY_DST ?? 8;
  const COPY_SRC = globalThis.GPUBufferUsage?.COPY_SRC ?? 4;
  const QUERY_RESOLVE = globalThis.GPUBufferUsage?.QUERY_RESOLVE ?? 32;
  let resolveBuffer;
  let readBuffer;
  try {
    resolveBuffer = device.createBuffer({
      size: 16,
      usage: QUERY_RESOLVE | COPY_SRC
    });
    readBuffer = device.createBuffer({
      size: 16,
      usage: COPY_DST | MAP_READ
    });
  } catch {
    return null;
  }
  const MAP_READ_MODE = globalThis.GPUMapMode?.READ ?? 1;
  let lastResult = null;
  let pendingResolve = false;
  let mapping = false;
  let alive = true;
  function safeBegin() {
    if (!alive)
      return;
    if (!pendingResolve || mapping)
      return;
    mapping = true;
    readBuffer.mapAsync(MAP_READ_MODE).then(() => {
      try {
        const view = new BigInt64Array(readBuffer.getMappedRange());
        const start = Number(view[0]);
        const end = Number(view[1]);
        if (Number.isFinite(start) && Number.isFinite(end) && end >= start) {
          lastResult = (end - start) / 1e6;
        }
        readBuffer.unmap();
      } catch {
        try {
          readBuffer.unmap();
        } catch {}
      } finally {
        mapping = false;
        pendingResolve = false;
      }
    }).catch(() => {
      mapping = false;
      pendingResolve = false;
      alive = false;
    });
  }
  function safeEnd() {}
  function safeResult() {
    if (!alive)
      return null;
    return lastResult;
  }
  function onBeginPass(pass) {
    if (!alive)
      return;
    try {
      pass.writeTimestamp(querySet, 0);
    } catch {
      alive = false;
    }
  }
  function onEndPass(pass) {
    if (!alive)
      return;
    try {
      pass.writeTimestamp(querySet, 1);
    } catch {
      alive = false;
    }
  }
  function onSubmit(encoder) {
    if (!alive)
      return;
    try {
      encoder.resolveQuerySet(querySet, 0, 2, resolveBuffer, 0);
      encoder.copyBufferToBuffer(resolveBuffer, 0, readBuffer, 0, 16);
      pendingResolve = true;
    } catch {
      alive = false;
    }
  }
  const timer = {
    begin: safeBegin,
    end: safeEnd,
    result: safeResult
  };
  const handle = { onBeginPass, onEndPass, onSubmit };
  return { timer, handle };
}

// packages/webgpu/src/formats.ts
init_src();
var CORE = true;
var GPU_FORMATS = {
  r8unorm: { gpu: "r8unorm", copySrc: CORE, copyDst: CORE, renderAttachment: CORE, blendable: CORE, filterable: CORE, multisample: true, storageWrite: false },
  r8snorm: { gpu: "r8snorm", copySrc: CORE, copyDst: CORE, renderAttachment: "texture-formats-tier1", blendable: CORE, filterable: CORE, multisample: true, storageWrite: false },
  r8uint: { gpu: "r8uint", copySrc: CORE, copyDst: CORE, renderAttachment: CORE, blendable: false, filterable: false, multisample: true, storageWrite: "texture-formats-tier1" },
  r8sint: { gpu: "r8sint", copySrc: CORE, copyDst: CORE, renderAttachment: CORE, blendable: false, filterable: false, multisample: true, storageWrite: "texture-formats-tier1" },
  rg8unorm: { gpu: "rg8unorm", copySrc: CORE, copyDst: CORE, renderAttachment: CORE, blendable: CORE, filterable: CORE, multisample: true, storageWrite: false },
  rg8snorm: { gpu: "rg8snorm", copySrc: CORE, copyDst: CORE, renderAttachment: "texture-formats-tier1", blendable: CORE, filterable: CORE, multisample: true, storageWrite: false },
  rg8uint: { gpu: "rg8uint", copySrc: CORE, copyDst: CORE, renderAttachment: CORE, blendable: false, filterable: false, multisample: true, storageWrite: false },
  rg8sint: { gpu: "rg8sint", copySrc: CORE, copyDst: CORE, renderAttachment: CORE, blendable: false, filterable: false, multisample: true, storageWrite: false },
  rgba8unorm: { gpu: "rgba8unorm", copySrc: CORE, copyDst: CORE, renderAttachment: CORE, blendable: CORE, filterable: CORE, multisample: true, storageWrite: CORE },
  "rgba8unorm-srgb": { gpu: "rgba8unorm-srgb", copySrc: CORE, copyDst: CORE, renderAttachment: CORE, blendable: CORE, filterable: CORE, multisample: true, storageWrite: false },
  rgba8snorm: { gpu: "rgba8snorm", copySrc: CORE, copyDst: CORE, renderAttachment: "texture-formats-tier1", blendable: CORE, filterable: CORE, multisample: true, storageWrite: CORE },
  rgba8uint: { gpu: "rgba8uint", copySrc: CORE, copyDst: CORE, renderAttachment: CORE, blendable: false, filterable: false, multisample: true, storageWrite: CORE },
  rgba8sint: { gpu: "rgba8sint", copySrc: CORE, copyDst: CORE, renderAttachment: CORE, blendable: false, filterable: false, multisample: true, storageWrite: CORE },
  bgra8unorm: { gpu: "bgra8unorm", copySrc: CORE, copyDst: CORE, renderAttachment: CORE, blendable: CORE, filterable: CORE, multisample: true, storageWrite: "bgra8unorm-storage" },
  "bgra8unorm-srgb": { gpu: "bgra8unorm-srgb", copySrc: CORE, copyDst: CORE, renderAttachment: CORE, blendable: CORE, filterable: CORE, multisample: true, storageWrite: false, requiredFeature: "core-features-and-limits" },
  r16uint: { gpu: "r16uint", copySrc: CORE, copyDst: CORE, renderAttachment: CORE, blendable: false, filterable: false, multisample: true, storageWrite: "texture-formats-tier1" },
  r16sint: { gpu: "r16sint", copySrc: CORE, copyDst: CORE, renderAttachment: CORE, blendable: false, filterable: false, multisample: true, storageWrite: "texture-formats-tier1" },
  r16float: { gpu: "r16float", copySrc: CORE, copyDst: CORE, renderAttachment: CORE, blendable: CORE, filterable: CORE, multisample: true, storageWrite: "texture-formats-tier1" },
  rg16uint: { gpu: "rg16uint", copySrc: CORE, copyDst: CORE, renderAttachment: CORE, blendable: false, filterable: false, multisample: true, storageWrite: false },
  rg16sint: { gpu: "rg16sint", copySrc: CORE, copyDst: CORE, renderAttachment: CORE, blendable: false, filterable: false, multisample: true, storageWrite: false },
  rg16float: { gpu: "rg16float", copySrc: CORE, copyDst: CORE, renderAttachment: CORE, blendable: CORE, filterable: CORE, multisample: true, storageWrite: false },
  rgba16uint: { gpu: "rgba16uint", copySrc: CORE, copyDst: CORE, renderAttachment: CORE, blendable: false, filterable: false, multisample: true, storageWrite: CORE },
  rgba16sint: { gpu: "rgba16sint", copySrc: CORE, copyDst: CORE, renderAttachment: CORE, blendable: false, filterable: false, multisample: true, storageWrite: CORE },
  rgba16float: { gpu: "rgba16float", copySrc: CORE, copyDst: CORE, renderAttachment: CORE, blendable: CORE, filterable: CORE, multisample: true, storageWrite: CORE },
  r16unorm: { gpu: "r16unorm", copySrc: CORE, copyDst: CORE, renderAttachment: CORE, blendable: CORE, filterable: false, multisample: true, storageWrite: CORE, requiredFeature: "texture-formats-tier1" },
  r16snorm: { gpu: "r16snorm", copySrc: CORE, copyDst: CORE, renderAttachment: CORE, blendable: CORE, filterable: CORE, multisample: true, storageWrite: CORE, requiredFeature: "texture-formats-tier1" },
  rg16unorm: { gpu: "rg16unorm", copySrc: CORE, copyDst: CORE, renderAttachment: CORE, blendable: CORE, filterable: false, multisample: true, storageWrite: CORE, requiredFeature: "texture-formats-tier1" },
  rg16snorm: { gpu: "rg16snorm", copySrc: CORE, copyDst: CORE, renderAttachment: CORE, blendable: CORE, filterable: CORE, multisample: true, storageWrite: CORE, requiredFeature: "texture-formats-tier1" },
  rgba16unorm: { gpu: "rgba16unorm", copySrc: CORE, copyDst: CORE, renderAttachment: CORE, blendable: CORE, filterable: false, multisample: true, storageWrite: CORE, requiredFeature: "texture-formats-tier1" },
  rgba16snorm: { gpu: "rgba16snorm", copySrc: CORE, copyDst: CORE, renderAttachment: CORE, blendable: CORE, filterable: CORE, multisample: true, storageWrite: CORE, requiredFeature: "texture-formats-tier1" },
  r32uint: { gpu: "r32uint", copySrc: CORE, copyDst: CORE, renderAttachment: CORE, blendable: false, filterable: false, multisample: false, storageWrite: CORE },
  r32sint: { gpu: "r32sint", copySrc: CORE, copyDst: CORE, renderAttachment: CORE, blendable: false, filterable: false, multisample: false, storageWrite: CORE },
  r32float: { gpu: "r32float", copySrc: CORE, copyDst: CORE, renderAttachment: CORE, blendable: "float32-blendable", filterable: "float32-filterable", multisample: false, storageWrite: CORE },
  rg32uint: { gpu: "rg32uint", copySrc: CORE, copyDst: CORE, renderAttachment: CORE, blendable: false, filterable: false, multisample: false, storageWrite: false },
  rg32sint: { gpu: "rg32sint", copySrc: CORE, copyDst: CORE, renderAttachment: CORE, blendable: false, filterable: false, multisample: false, storageWrite: false },
  rg32float: { gpu: "rg32float", copySrc: CORE, copyDst: CORE, renderAttachment: CORE, blendable: "float32-blendable", filterable: "float32-filterable", multisample: false, storageWrite: false },
  rgba32uint: { gpu: "rgba32uint", copySrc: CORE, copyDst: CORE, renderAttachment: CORE, blendable: false, filterable: false, multisample: false, storageWrite: CORE },
  rgba32sint: { gpu: "rgba32sint", copySrc: CORE, copyDst: CORE, renderAttachment: CORE, blendable: false, filterable: false, multisample: false, storageWrite: CORE },
  rgba32float: { gpu: "rgba32float", copySrc: CORE, copyDst: CORE, renderAttachment: CORE, blendable: "float32-blendable", filterable: "float32-filterable", multisample: false, storageWrite: CORE },
  rgb10a2uint: { gpu: "rgb10a2uint", copySrc: CORE, copyDst: CORE, renderAttachment: CORE, blendable: false, filterable: false, multisample: true, storageWrite: "texture-formats-tier1" },
  rgb10a2unorm: { gpu: "rgb10a2unorm", copySrc: CORE, copyDst: CORE, renderAttachment: CORE, blendable: CORE, filterable: CORE, multisample: true, storageWrite: "texture-formats-tier1" },
  rg11b10ufloat: { gpu: "rg11b10ufloat", copySrc: CORE, copyDst: CORE, renderAttachment: "rg11b10ufloat-renderable", blendable: "texture-formats-tier1", filterable: CORE, multisample: false, storageWrite: "texture-formats-tier1" },
  rgb9e5ufloat: { gpu: "rgb9e5ufloat", copySrc: CORE, copyDst: CORE, renderAttachment: false, blendable: false, filterable: CORE, multisample: false, storageWrite: false },
  stencil8: { gpu: "stencil8", copySrc: CORE, copyDst: CORE, renderAttachment: CORE, blendable: false, filterable: false, multisample: true, storageWrite: false },
  depth16unorm: { gpu: "depth16unorm", copySrc: CORE, copyDst: CORE, renderAttachment: CORE, blendable: false, filterable: false, multisample: true, storageWrite: false },
  depth24plus: { gpu: "depth24plus", copySrc: false, copyDst: false, renderAttachment: CORE, blendable: false, filterable: false, multisample: true, storageWrite: false },
  "depth24plus-stencil8": { gpu: "depth24plus-stencil8", copySrc: false, copyDst: false, renderAttachment: CORE, blendable: false, filterable: false, multisample: true, storageWrite: false },
  depth32float: { gpu: "depth32float", copySrc: CORE, copyDst: false, renderAttachment: CORE, blendable: false, filterable: false, multisample: true, storageWrite: false },
  "depth32float-stencil8": { gpu: "depth32float-stencil8", copySrc: CORE, copyDst: false, renderAttachment: CORE, blendable: false, filterable: false, multisample: true, storageWrite: false },
  "bc1-rgba-unorm": bc("bc1-rgba-unorm"),
  "bc1-rgba-unorm-srgb": bc("bc1-rgba-unorm-srgb"),
  "bc2-rgba-unorm": bc("bc2-rgba-unorm"),
  "bc2-rgba-unorm-srgb": bc("bc2-rgba-unorm-srgb"),
  "bc3-rgba-unorm": bc("bc3-rgba-unorm"),
  "bc3-rgba-unorm-srgb": bc("bc3-rgba-unorm-srgb"),
  "bc4-r-unorm": bc("bc4-r-unorm"),
  "bc4-r-snorm": bc("bc4-r-snorm"),
  "bc5-rg-unorm": bc("bc5-rg-unorm"),
  "bc5-rg-snorm": bc("bc5-rg-snorm"),
  "bc6h-rgb-ufloat": bc("bc6h-rgb-ufloat"),
  "bc6h-rgb-float": bc("bc6h-rgb-float"),
  "bc7-rgba-unorm": bc("bc7-rgba-unorm"),
  "bc7-rgba-unorm-srgb": bc("bc7-rgba-unorm-srgb"),
  "etc2-rgb8unorm": etc("etc2-rgb8unorm"),
  "etc2-rgb8unorm-srgb": etc("etc2-rgb8unorm-srgb"),
  "etc2-rgb8a1unorm": etc("etc2-rgb8a1unorm"),
  "etc2-rgb8a1unorm-srgb": etc("etc2-rgb8a1unorm-srgb"),
  "etc2-rgba8unorm": etc("etc2-rgba8unorm"),
  "etc2-rgba8unorm-srgb": etc("etc2-rgba8unorm-srgb"),
  "eac-r11unorm": etc("eac-r11unorm"),
  "eac-r11snorm": etc("eac-r11snorm"),
  "eac-rg11unorm": etc("eac-rg11unorm"),
  "eac-rg11snorm": etc("eac-rg11snorm"),
  ...astcEntries()
};
function bc(gpu) {
  return { gpu, copySrc: CORE, copyDst: CORE, renderAttachment: false, blendable: false, filterable: CORE, multisample: false, storageWrite: false, requiredFeature: "texture-compression-bc" };
}
function etc(gpu) {
  return { gpu, copySrc: CORE, copyDst: CORE, renderAttachment: false, blendable: false, filterable: CORE, multisample: false, storageWrite: false, requiredFeature: "texture-compression-etc2" };
}
function astcEntries() {
  const out = {};
  const sizes = ["4x4", "5x4", "5x5", "6x5", "6x6", "8x5", "8x6", "8x8", "10x5", "10x6", "10x8", "10x10", "12x10", "12x12"];
  for (const size of sizes) {
    for (const suffix of ["unorm", "unorm-srgb"]) {
      const id = `astc-${size}-${suffix}`;
      out[id] = { gpu: id, copySrc: CORE, copyDst: CORE, renderAttachment: false, blendable: false, filterable: CORE, multisample: false, storageWrite: false, requiredFeature: "texture-compression-astc" };
    }
  }
  return out;
}

// packages/webgpu/src/realGPU.ts
init_src();
async function createRealGPU(canvas, onGpuError, onDeviceLost, hints) {
  const adapter = await navigator.gpu.requestAdapter();
  if (adapter === null)
    throw new Error("rune: WebGPU adapter unavailable");
  const requiredFeatures = [];
  if (adapter.features.has("timestamp-query")) {
    requiredFeatures.push("timestamp-query");
  }
  if (adapter.features.has("float32-filterable")) {
    requiredFeatures.push("float32-filterable");
  }
  let device;
  try {
    device = await adapter.requestDevice({ requiredFeatures });
  } catch {
    device = await adapter.requestDevice();
  }
  device.addEventListener("uncapturederror", (event) => {
    onGpuError?.(String(event.error.message ?? event));
  });
  const adapterInfo = adapter.info;
  const softwareAdapter = adapterInfo !== undefined && /swiftshader|llvmpipe|lavapipe|software|basicrender/i.test(`${adapterInfo.vendor ?? ""} ${adapterInfo.architecture ?? ""} ${adapterInfo.device ?? ""} ${adapterInfo.description ?? ""}`);
  if (!softwareAdapter) {
    device.lost.then((info) => {
      if (facadeDisposed)
        return;
      onDeviceLost?.(info.reason);
    });
  }
  const encoderProto = typeof GPURenderPassEncoder === "function" ? GPURenderPassEncoder.prototype : null;
  const hasDrawIndirectCount = encoderProto !== null && typeof encoderProto.drawIndirectCount === "function";
  const hasDrawIndexedIndirectCount = encoderProto !== null && typeof encoderProto.drawIndexedIndirectCount === "function";
  const context = canvas.getContext("webgpu");
  if (context === null)
    throw new Error("rune: webgpu canvas context unavailable");
  const gpuContext = context;
  const format = navigator.gpu.getPreferredCanvasFormat();
  const textureRecords = [undefined];
  const textureViews = new Map;
  const pipelineRecords = [undefined];
  const vertexBuffers = new Map;
  const textureBindGroups = new Map;
  const shaderModules = new Map;
  const bindGroupLayouts = new Map;
  const pipelineLayouts = new Map;
  const samplers = new Map;
  function cachedLayout(key, make) {
    let l = bindGroupLayouts.get(key);
    if (l === undefined) {
      l = make();
      bindGroupLayouts.set(key, l);
    }
    return l;
  }
  function cachedPipelineLayout(key, layouts, shapes) {
    const key2 = "pl:" + shapes.join("|");
    let pl = pipelineLayouts.get(key2);
    if (pl === undefined) {
      pl = device.createPipelineLayout({ bindGroupLayouts: layouts });
      pipelineLayouts.set(key2, pl);
    }
    return pl;
  }
  const passDescriptorCache = new Map;
  const targets = new Map;
  const targetExtraTextureIds = new Map;
  let nextTextureId = 1;
  let nextTargetId = 1;
  let nextTextureViewId = 1e6;
  let width = 0;
  let height = 0;
  let canvasClearR = 0.07;
  let canvasClearG = 0.08;
  let canvasClearB = 0.11;
  let canvasClearA = 1;
  let canvasDepthClear = 1;
  let depthTexture = null;
  let depthView = null;
  const canvasAntialias = hints?.antialias === true;
  const MSAA_SAMPLES = 4;
  let canvasPassesThisSubmit = 0;
  let msaaColorTexture = null;
  let msaaColorView = null;
  let msaaDepthTexture = null;
  let msaaDepthView = null;
  let ubo = null;
  let uboSize = 0;
  let uboSpanSeen = 0;
  let uboGroup = null;
  let uboBindingWindow = 256;
  let encoder = null;
  let pass = null;
  let currentPipeline = null;
  let currentPipelineId = -1;
  let passGen = 0;
  let currentTarget = 0;
  let passHasDepth = true;
  let passSamples = 1;
  let currentTargetFormat = null;
  let currentTargetExtraFormats = [];
  let currentDepthFormat = null;
  let computePass = null;
  let computeGroup = null;
  let computePipeline = null;
  const vertexBindMemo = [];
  const sabStaging = new Map;
  let sabDirect = null;
  function ensureSabDirectProbe() {
    if (sabDirect !== null)
      return;
    try {
      const probeView = new Float32Array(new SharedArrayBuffer(16));
      const probeBuffer = device.createBuffer({ size: 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC });
      device.pushErrorScope("validation");
      let threw = false;
      try {
        device.queue.writeBuffer(probeBuffer, 0, probeView);
      } catch {
        threw = true;
      }
      probeBuffer.destroy();
      if (threw) {
        sabDirect = false;
        return;
      }
      device.popErrorScope().then((error) => {
        sabDirect = error === null;
      }, () => {
        sabDirect = false;
      });
    } catch {
      sabDirect = false;
    }
  }
  const indexBuffers = new Map;
  let indexMemo = null;
  const pendingTextureIds = [];
  const dynamicOffsetScratch = new Uint32Array(1);
  let boundGroup0Offset = -1;
  let boundGroup1 = null;
  let boundStorageId = -1;
  const storageBindGroups = new Map;
  let storageGroup2Layout = null;
  let emptyGroup1Layout = null;
  let emptyGroup1BindGroup = null;
  let timerHandle = null;
  const timerBundle = createGpuGpuTimer(device);
  const gpuTimer = timerBundle === null ? null : timerBundle.timer;
  if (timerBundle !== null) {
    timerHandle = timerBundle.handle;
  }
  function configure(w, h) {
    gpuContext.configure({ device, format, alphaMode: "opaque" });
    resize(w, h);
  }
  function resize(w, h) {
    if (w === width && h === height && depthTexture !== null)
      return;
    width = w;
    height = h;
    depthTexture?.destroy();
    depthTexture = device.createTexture({
      size: [w, h],
      format: "depth24plus",
      usage: GPUTextureUsage.RENDER_ATTACHMENT
    });
    depthView = depthTexture.createView();
    if (canvasAntialias) {
      msaaColorTexture?.destroy();
      msaaDepthTexture?.destroy();
      msaaColorTexture = device.createTexture({
        size: [w, h],
        format,
        sampleCount: MSAA_SAMPLES,
        usage: GPUTextureUsage.RENDER_ATTACHMENT
      });
      msaaColorView = msaaColorTexture.createView();
      msaaDepthTexture = device.createTexture({
        size: [w, h],
        format: "depth24plus",
        sampleCount: MSAA_SAMPLES,
        usage: GPUTextureUsage.RENDER_ATTACHMENT
      });
      msaaDepthView = msaaDepthTexture.createView();
    }
  }
  function resolveGpuFormat(id) {
    const info = GPU_FORMATS[id];
    if (info === undefined) {
      throw new TypeError(`WebGPU does not support format '${id}' (GL-only or out of catalog)`);
    }
    return info.gpu;
  }
  function createTexture(w, h, textureFormat = "rgba8unorm", options) {
    const mipLevels = options?.mipLevels ?? 1;
    const layers = options?.layers ?? 0;
    const isArray = layers > 0;
    const gpuFormat = textureFormat === "canvas" ? format : resolveGpuFormat(textureFormat);
    const filterable = !String(gpuFormat).startsWith("depth") && (textureFormat !== "rgba32float" || device.features.has("float32-filterable"));
    const texture = device.createTexture({
      size: [w, h, ...isArray ? [layers] : []],
      format: gpuFormat,
      usage: String(gpuFormat).startsWith("depth") ? GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC | GPUTextureUsage.RENDER_ATTACHMENT : GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.COPY_SRC | GPUTextureUsage.RENDER_ATTACHMENT,
      mipLevelCount: mipLevels
    });
    let appliedAniso = 1;
    if (mipLevels > 1) {
      const requested = options?.maxAnisotropy ?? 16;
      const limit = 16;
      const clamped = Math.max(1, Math.min(requested, limit));
      appliedAniso = clamped;
    }
    const samplerKey = `${filterable ? "f" : "n"}|${mipLevels > 1 && filterable ? "m" : "0"}|${options?.wrap === "repeat" ? "r" : "c"}|${appliedAniso}`;
    let sampler = samplers.get(samplerKey);
    if (sampler === undefined) {
      sampler = device.createSampler({
        magFilter: filterable ? "linear" : "nearest",
        minFilter: filterable ? "linear" : "nearest",
        mipmapFilter: mipLevels > 1 && filterable ? "linear" : "nearest",
        addressModeU: options?.wrap === "repeat" ? "repeat" : "clamp-to-edge",
        addressModeV: options?.wrap === "repeat" ? "repeat" : "clamp-to-edge",
        ...appliedAniso > 1 ? { maxAnisotropy: appliedAniso } : {}
      });
      samplers.set(samplerKey, sampler);
    }
    const id = nextTextureId++;
    textureRecords[id] = {
      texture,
      sampler,
      view: isArray ? texture.createView({ dimension: "2d-array" }) : texture.createView(),
      format: gpuFormat,
      filterable,
      width: w,
      height: h,
      ...isArray ? { layers } : {}
    };
    return id;
  }
  function textureInfo(textureId) {
    const record = textureRecords[textureId];
    if (record === undefined)
      throw new Error(`rune: textureInfo — texture ${textureId} not found`);
    return { width: record.width, height: record.height, format: record.format, layers: record.layers ?? 0 };
  }
  function texSubImage2D(textureId, x, y, w, h, bytes) {
    const record = textureRecords[textureId];
    if (record === undefined)
      return;
    const bytesPerPixel2 = record.format === "rgba16float" ? 8 : record.format === "rgba32float" ? 16 : 4;
    const rowBytes = w * bytesPerPixel2;
    const alignedRow = Math.ceil(rowBytes / 256) * 256;
    let data = bytes;
    if (alignedRow !== rowBytes && h > 1) {
      data = new Uint8Array(alignedRow * h);
      for (let row = 0;row < h; row++) {
        data.set(bytes.subarray(row * rowBytes, (row + 1) * rowBytes), row * alignedRow);
      }
    }
    device.queue.writeTexture({ texture: record.texture, origin: { x, y, z: 0 } }, data, { bytesPerRow: alignedRow, rowsPerImage: h }, { width: w, height: h, depthOrArrayLayers: 1 });
  }
  function copyExternalImageToTexture(textureId, source, dstX, dstY, copyWidth, copyHeight, flipY) {
    const record = textureRecords[textureId];
    if (record === undefined)
      return;
    try {
      device.queue.copyExternalImageToTexture({ source, flipY: flipY === true }, { texture: record.texture, mipLevel: 0, origin: { x: dstX, y: dstY, z: 0 }, premultipliedAlpha: false }, { width: copyWidth, height: copyHeight, depthOrArrayLayers: 1 });
    } catch (error) {
      onGpuError?.(`copyExternalImageToTexture rejected: ${errorMessage(error)} — the texture was NOT uploaded (the device may be lost; check for a device-loss report)`);
      throw error;
    }
  }
  function copyExternalImageToTextureMip(textureId, mipLevel, source, dstX, dstY, copyWidth, copyHeight, flipY) {
    const record = textureRecords[textureId];
    if (record === undefined)
      return;
    try {
      device.queue.copyExternalImageToTexture({ source, flipY: flipY === true }, { texture: record.texture, mipLevel, origin: { x: dstX, y: dstY, z: 0 }, premultipliedAlpha: false }, { width: copyWidth, height: copyHeight, depthOrArrayLayers: 1 });
    } catch (error) {
      onGpuError?.(`copyExternalImageToTextureMip (level ${mipLevel}) rejected: ${errorMessage(error)} — the texture was NOT uploaded (the device may be lost; check for a device-loss report)`);
      throw error;
    }
  }
  function uploadUniforms(offset, data, bindingWindow) {
    const window2 = bindingWindow ?? Math.ceil(data.length / 256) * 256;
    if (window2 > uboBindingWindow) {
      uboBindingWindow = window2;
      uboGroup = null;
    }
    const extent = offset + data.length;
    if (extent > uboSpanSeen)
      uboSpanSeen = extent;
    ensureUBO(uboSpanSeen + uboBindingWindow);
    try {
      device.queue.writeBuffer(ubo, offset, data);
    } catch (error) {
      onGpuError?.(`writeBuffer(uniforms, ${data.length} bytes @${offset}) rejected: ${errorMessage(error)}`);
    }
  }
  function ensureUBO(needed) {
    const rounded = Math.ceil(needed / 256) * 256;
    const grow = ubo === null || rounded > uboSize;
    if (!grow && uboGroup !== null)
      return;
    if (grow) {
      const size = Math.max(65536, rounded);
      const next = device.createBuffer({ size, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      if (ubo !== null)
        ubo.destroy();
      ubo = next;
      uboSize = size;
      uboGroup = null;
      currentPipeline = null;
    }
    const layout = cachedLayout("g0:uniform-dynamic", () => device.createBindGroupLayout({
      entries: [{
        binding: 0,
        visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
        buffer: { type: "uniform", hasDynamicOffset: true }
      }]
    }));
    uboGroup = device.createBindGroup({
      layout,
      entries: [{ binding: 0, resource: { buffer: ubo, size: uboBindingWindow } }]
    });
    boundGroup0Offset = -1;
  }
  function ensurePipeline(pipelineId, wgsl, attrs, hasTextures, desc) {
    if (pipelineRecords[pipelineId] !== undefined)
      return;
    const record = {
      wgsl,
      attrs,
      hasTextures,
      hasStorage: /@group\(2\)[^\n;]*var<storage,\s*read>/.test(wgsl),
      textureBindings: hasTextures ? group1TextureBindings(wgsl) : [],
      textureArrayBindings: hasTextures ? group1ArrayTextureBindings(wgsl) : [],
      textureCount: hasTextures ? countGroup1TextureBindings(wgsl) : 0,
      desc: desc ?? {},
      variants: new Map
    };
    pipelineRecords[pipelineId] = record;
    record.variants.set(`float|1|${format}|1|depth24plus`, buildPipeline(record, "float", true, [format], 1, "depth24plus"));
  }
  function buildPipeline(record, variant, withDepth, targetFormats, samples = 1, depthFormat2 = "depth24plus") {
    const wgsl = record.wgsl;
    const attrs = record.attrs;
    const desc = record.desc;
    let module = shaderModules.get(wgsl);
    if (module === undefined) {
      module = device.createShaderModule({ code: wgsl });
      shaderModules.set(wgsl, module);
    }
    module.getCompilationInfo().then((info) => {
      for (const message of info.messages) {
        if (message.type === "error")
          onGpuError?.(`WGSL: ${message.message} (line ${message.lineNum})`);
      }
    }).catch(() => {});
    const group0Shape = "g0:uniform-dynamic";
    const group0 = cachedLayout(group0Shape, () => device.createBindGroupLayout({
      entries: [{
        binding: 0,
        visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
        buffer: { type: "uniform", hasDynamicOffset: true }
      }]
    }));
    const layouts = [group0];
    const layoutShapes = [group0Shape];
    if (record.hasTextures) {
      const textureEntries = [];
      const arrayBindings = record.textureArrayBindings ?? [];
      for (const binding of record.textureBindings.length > 0 ? record.textureBindings : [1]) {
        textureEntries.push({
          binding,
          visibility: GPUShaderStage.FRAGMENT,
          texture: {
            sampleType: variant,
            ...arrayBindings.includes(binding) ? { viewDimension: "2d-array" } : {}
          }
        });
      }
      const g1Shape = `g1:${variant}|${(record.textureBindings.length > 0 ? record.textureBindings : [1]).join(",")}|${arrayBindings.join(".")}`;
      layouts.push(cachedLayout(g1Shape, () => device.createBindGroupLayout({
        entries: [
          { binding: 0, visibility: GPUShaderStage.FRAGMENT, sampler: { type: variant === "float" ? "filtering" : "non-filtering" } },
          ...textureEntries
        ]
      })));
      layoutShapes.push(g1Shape);
      if (variant === "unfilterable-float" && /\btextureSample\s*\(/.test(wgsl)) {
        onGpuError?.("rgba32float without feature float32-filterable: WGSL calls textureSample — it requires a filterable texture (sampleType float). For unfilterable-float, textureSampleLevel(t, s, uv, level) is allowed — it is valid for filterable textures too (level 0 = base mip).");
      }
    } else if (record.hasStorage) {
      layouts.push(cachedLayout("g1:empty", () => device.createBindGroupLayout({ entries: [] })));
      layoutShapes.push("g1:empty");
    }
    if (record.hasStorage) {
      layouts.push(cachedLayout("g2:storage-ro", () => device.createBindGroupLayout({
        entries: [{
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: "read-only-storage" }
        }]
      })));
      layoutShapes.push("g2:storage-ro");
    }
    return device.createRenderPipeline({
      layout: cachedPipelineLayout("", layouts, layoutShapes),
      vertex: {
        module,
        entryPoint: "vsMain",
        buffers: attrs.map((slot, i) => {
          const f = slotFormat(slot);
          const offset = typeof slot === "number" ? 0 : slot.offset ?? 0;
          const step = typeof slot === "number" ? "vertex" : slot.step === "instance" ? "instance" : "vertex";
          return { arrayStride: f.stride, attributes: [{ shaderLocation: i, offset, format: f.format }], stepMode: step };
        })
      },
      fragment: {
        module,
        entryPoint: "fsMain",
        targets: targetFormats.map((targetFormat) => ({
          format: targetFormat,
          blend: desc.blend === undefined || desc.blend === false ? undefined : {
            color: { srcFactor: desc.blend.src, dstFactor: desc.blend.dst, operation: desc.blend.equation ?? "add" },
            alpha: { srcFactor: desc.blend.src, dstFactor: desc.blend.dst, operation: desc.blend.equation ?? "add" }
          }
        }))
      },
      primitive: {
        topology: desc.primitive === "triangle-strip" ? "triangle-strip" : desc.primitive === "lines" ? "line-list" : desc.primitive === "points" ? "point-list" : "triangle-list",
        cullMode: desc.raster?.cull === "back" || desc.raster?.cull === "front" ? desc.raster.cull : "none",
        frontFace: desc.raster?.frontFace === "cw" ? "cw" : "ccw"
      },
      depthStencil: withDepth ? {
        format: depthFormat2,
        depthWriteEnabled: desc.depth === false ? false : desc.depth?.write ?? true,
        depthCompare: desc.depth === false ? "always" : depthCompareOf(desc.depth?.test)
      } : undefined,
      multisample: samples > 1 ? { count: samples } : undefined
    });
  }
  function depthCompareOf(test) {
    switch (test) {
      case "never":
        return "never";
      case "equal":
        return "equal";
      case "lequal":
        return "less-equal";
      case "greater":
        return "greater";
      case "notequal":
        return "not-equal";
      case "gequal":
        return "greater-equal";
      case "always":
        return "always";
      default:
        return "less";
    }
  }
  function vertexFormat(size) {
    if (size >= 4)
      return "float32x4";
    if (size === 3)
      return "float32x3";
    if (size === 2)
      return "float32x2";
    return "float32";
  }
  function slotFormat(slot) {
    if (typeof slot === "number")
      return { format: vertexFormat(slot), stride: slot * 4 };
    if (slot.format !== undefined) {
      const stride = slot.stride ?? (slot.format === "snorm16x4" ? 8 : 4);
      return { format: slot.format, stride };
    }
    return { format: vertexFormat(slot.size), stride: slot.stride ?? slot.size * 4 };
  }
  function usePipeline(pipelineId) {
    const record = pipelineRecords[pipelineId];
    if (record === undefined)
      return;
    currentPipelineId = pipelineId;
    pendingTextureIds.length = 0;
    setPipelineVariant(record, "float");
  }
  function setPipelineVariant(record, variant) {
    if (record.lastVariantGen === passGen && record.lastVariantCode === variant) {
      const cached = record.lastVariantPipeline;
      if (cached !== undefined) {
        if (cached === currentPipeline)
          return;
        currentPipeline = cached;
        pass?.setPipeline(cached);
        return;
      }
    }
    const targetFormat = currentTargetFormat ?? format;
    const targetFormats = [targetFormat, ...currentTargetExtraFormats];
    const depthFormat2 = currentDepthFormat ?? "depth24plus";
    const key = `${variant}|${passHasDepth ? 1 : 0}|${targetFormats.join(",")}|${passSamples}|${depthFormat2}`;
    let pipeline = record.variants.get(key);
    if (pipeline === undefined) {
      pipeline = buildPipeline(record, variant, passHasDepth, targetFormats, passSamples, depthFormat2);
      record.variants.set(key, pipeline);
    }
    record.lastVariantGen = passGen;
    record.lastVariantCode = variant;
    record.lastVariantPipeline = pipeline;
    if (pipeline === currentPipeline)
      return;
    currentPipeline = pipeline;
    pass?.setPipeline(pipeline);
  }
  function bindUniforms(dynamicOffset) {
    if (pass !== null && dynamicOffset === boundGroup0Offset)
      return;
    dynamicOffsetScratch[0] = dynamicOffset;
    pass?.setBindGroup(0, uboGroup, dynamicOffsetScratch);
    if (pass !== null)
      boundGroup0Offset = dynamicOffset;
  }
  let lastVertexData;
  let lastVertexBuffer;
  function bindVertexBuffer(slot, data, _size) {
    let buffer = data === lastVertexData ? lastVertexBuffer : vertexBuffers.get(data);
    if (buffer === undefined) {
      buffer = device.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
      guardedWriteVertex(buffer, data, data.byteLength);
      vertexBuffers.set(data, buffer);
    }
    lastVertexData = data;
    lastVertexBuffer = buffer;
    if (pass === null)
      return;
    if (vertexBindMemo[slot] === buffer)
      return;
    pass.setVertexBuffer(slot, buffer);
    vertexBindMemo[slot] = buffer;
  }
  function syncVertexBuffer(data, byteLength, byteOffset = 0) {
    let buffer = data === lastVertexData ? lastVertexBuffer : vertexBuffers.get(data);
    if (buffer === undefined) {
      buffer = device.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
      vertexBuffers.set(data, buffer);
    }
    if (byteLength <= 0)
      return;
    guardedWriteVertex(buffer, data, byteLength, byteOffset);
  }
  function guardedWriteVertex(buffer, data, byteLength, byteOffset = 0) {
    const capped = Math.min(byteLength, buffer.size - byteOffset);
    if (capped !== byteLength) {
      onGpuError?.(`writeBuffer(vertex) clamp: ${byteLength} → ${capped} bytes (buffer size ${buffer.size})`);
    }
    if (capped <= 0)
      return;
    try {
      const isSabView = typeof SharedArrayBuffer !== "undefined" && data.buffer instanceof SharedArrayBuffer;
      if (isSabView) {
        ensureSabDirectProbe();
        if (sabDirect === true) {
          try {
            if ((byteOffset & 3) === 0 && (data.byteOffset & 3) === 0 && (capped & 3) === 0) {
              device.queue.writeBuffer(buffer, byteOffset, data, byteOffset >> 2, capped >> 2);
            } else {
              device.queue.writeBuffer(buffer, byteOffset, new Uint8Array(data.buffer, data.byteOffset + byteOffset, capped));
            }
            return;
          } catch (error) {
            sabDirect = false;
            onGpuError?.(`writeBuffer(vertex SAB-direct) rejected: ${errorMessage(error)}`);
          }
        }
        const dataKey = data;
        let staging = sabStaging.get(dataKey);
        if (staging === undefined || staging.byteLength < capped) {
          staging = new Uint8Array(new ArrayBuffer(capped));
          sabStaging.set(dataKey, staging);
        }
        staging.set(new Uint8Array(data.buffer, data.byteOffset + byteOffset, capped));
        device.queue.writeBuffer(buffer, byteOffset, staging, 0, capped);
        return;
      }
      if (byteOffset === 0 && data.byteOffset === 0 && capped === data.byteLength) {
        device.queue.writeBuffer(buffer, 0, data);
        return;
      }
      device.queue.writeBuffer(buffer, byteOffset, data.buffer, data.byteOffset + byteOffset, capped);
    } catch (error) {
      onGpuError?.(`writeBuffer(vertex, ${capped} bytes @${byteOffset}) rejected: ${errorMessage(error)}`);
    }
  }
  function bindTexture(textureOrViewId) {
    const record = pipelineOfTexture();
    const resolved = resolveTexture(textureOrViewId);
    if (resolved === undefined)
      return;
    if (record !== undefined && record.hasTextures) {
      setPipelineVariant(record, resolved.filterable ? "float" : "unfilterable-float");
    }
    if (pendingTextureIds.length < 32)
      pendingTextureIds.push(textureOrViewId);
  }
  function pipelineOfTexture() {
    return currentPipelineId >= 0 ? pipelineRecords[currentPipelineId] : undefined;
  }
  const resolveScratch = { view: null, sampler: null, filterable: false };
  function resolveTexture(textureOrViewId) {
    const subView = textureOrViewId >= SUB_VIEW_ID_BASE ? textureViews.get(textureOrViewId) : undefined;
    if (subView !== undefined) {
      const record2 = textureRecords[subView.textureId];
      if (record2 === undefined)
        return;
      resolveScratch.view = subView.view;
      resolveScratch.sampler = record2.sampler;
      resolveScratch.filterable = record2.filterable;
      return resolveScratch;
    }
    const record = textureRecords[textureOrViewId];
    if (record === undefined)
      return;
    resolveScratch.view = record.view;
    resolveScratch.sampler = record.sampler;
    resolveScratch.filterable = record.filterable;
    return resolveScratch;
  }
  const FLUSH_MEMO_SLOTS = 4;
  const flushMemoRing = new Array(FLUSH_MEMO_SLOTS).fill(null);
  let flushMemoCursor = 0;
  function bindCommandTextures(textureIds) {
    if (textureIds.length === 0)
      return;
    for (let t = 0;t < textureIds.length; t++)
      bindTexture(textureIds[t]);
  }
  function flushTextureBindGroup() {
    if (pendingTextureIds.length === 0)
      return;
    if (pass === null) {
      pendingTextureIds.length = 0;
      return;
    }
    const record = pipelineOfTexture();
    const bindings = record !== undefined && record.textureBindings.length > 0 ? record.textureBindings : [1];
    const count = bindings.length;
    for (let at = 0;at < FLUSH_MEMO_SLOTS; at++) {
      const memo = flushMemoRing[at];
      if (memo === null || memo.pipelineId !== currentPipelineId || memo.count !== count || memo.ids.length !== pendingTextureIds.length)
        continue;
      let same = true;
      for (let e = 0;e < memo.ids.length; e++) {
        if (memo.ids[e] !== pendingTextureIds[e]) {
          same = false;
          break;
        }
      }
      if (same) {
        if (boundGroup1 !== memo.group) {
          pass.setBindGroup(1, memo.group);
          boundGroup1 = memo.group;
        }
        pendingTextureIds.length = 0;
        return;
      }
    }
    const key = `${currentPipelineId}:${count}:${pendingTextureIds.join(",")}`;
    let group = textureBindGroups.get(key);
    if (group === undefined) {
      const first = resolveTexture(pendingTextureIds[0]);
      if (first === undefined) {
        pendingTextureIds.length = 0;
        return;
      }
      const variant = first.filterable ? "float" : "unfilterable-float";
      const arrayBindings = record !== undefined ? record.textureArrayBindings ?? [] : [];
      const entries = [{ binding: 0, resource: first.sampler }];
      for (let slot = 0;slot < count; slot++) {
        const id = pendingTextureIds[Math.min(slot, pendingTextureIds.length - 1)];
        const resolved = resolveTexture(id);
        if (resolved === undefined) {
          pendingTextureIds.length = 0;
          return;
        }
        entries.push({ binding: bindings[slot], resource: resolved.view });
      }
      const layout = device.createBindGroupLayout({
        entries: [
          { binding: 0, visibility: GPUShaderStage.FRAGMENT, sampler: { type: variant === "float" ? "filtering" : "non-filtering" } },
          ...bindings.map((binding) => ({
            binding,
            visibility: GPUShaderStage.FRAGMENT,
            texture: {
              sampleType: variant,
              ...arrayBindings.includes(binding) ? { viewDimension: "2d-array" } : {}
            }
          }))
        ]
      });
      group = device.createBindGroup({ layout, entries });
      textureBindGroups.set(key, group);
    }
    pass.setBindGroup(1, group);
    boundGroup1 = group;
    flushMemoRing[flushMemoCursor] = { pipelineId: currentPipelineId, count, ids: pendingTextureIds.slice(), group };
    flushMemoCursor = flushMemoCursor + 1 & 3;
    pendingTextureIds.length = 0;
  }
  function beginPass(_clearIndex) {
    bindTarget(0, true);
  }
  function setCanvasClearColor(color, depth2) {
    const [r, g, b, a] = color;
    if (![r, g, b, a].every((v) => Number.isFinite(v))) {
      throw new Error(`rune: setCanvasClearColor — the color must be finite rgba (got [${r}, ${g}, ${b}, ${a}])`);
    }
    if (depth2 !== undefined && !Number.isFinite(depth2)) {
      throw new Error(`rune: setCanvasClearColor — depth must be a finite number (got ${depth2})`);
    }
    canvasClearR = r;
    canvasClearG = g;
    canvasClearB = b;
    canvasClearA = a;
    canvasDepthClear = depth2 ?? 1;
  }
  function createTarget(textureId, targetWidth, targetHeight, depth2, color, depthTextureId, samples, extraColorTextureIds, layer) {
    const record = textureRecords[textureId];
    if (record === undefined)
      throw new Error(`rune: createTarget — texture ${textureId} not found`);
    if (layer !== undefined) {
      if (record.layers === undefined)
        throw new Error(`rune: createTarget — texture ${textureId} is not an array texture (created without layers)`);
      if (layer < 0 || layer >= record.layers)
        throw new Error(`rune: createTarget — layer ${layer} out of bounds for ${record.layers} layers`);
      if (samples !== undefined && samples > 1)
        throw new Error("rune: createTarget — a layer surface cannot be multisampled (the MSAA resolve path is 2D-only)");
      if (extraColorTextureIds !== undefined && extraColorTextureIds.length > 0)
        throw new Error("rune: createTarget — a layer surface cannot carry MRT extras (the layer axis is attachment-0 only)");
    }
    const extraIds = extraColorTextureIds ?? [];
    if (extraIds.length > 3) {
      throw new Error(`rune: createTarget — ${extraIds.length} extra color attachments exceeds the 4-target MRT contract (attachment 0 + 3)`);
    }
    const extraViews = [];
    for (const extraId of extraIds) {
      const extra = textureRecords[extraId];
      if (extra === undefined)
        throw new Error(`rune: createTarget — extra color texture ${extraId} not found`);
      if (extra.width !== record.width || extra.height !== record.height) {
        throw new Error(`rune: createTarget — extra color texture ${extraId} (${extra.width}x${extra.height}) does not match attachment 0 (${record.width}x${record.height})`);
      }
      extraViews.push(extra.view);
    }
    const targetSamples = samples !== undefined && samples > 1 ? samples : 1;
    if (targetSamples > 1 && depthTextureId !== undefined) {
      throw new Error("rune: createTarget — samples > 1 cannot carry a depthTextureId: the WebGPU spec has no depth resolve " + "(depth24plus is not a valid resolveTarget). Boot the surface with samples: 1 when the A6 depth harvest is required, " + "or drop depthTexture on the multisampled leg (the still-camera reuse declines honestly to the feedback fill).");
    }
    let msaaColorTexture2 = null;
    let msaaColorView2 = null;
    let msaaDepthTexture2 = null;
    let msaaDepthView2 = null;
    const extraMsaaViews = [];
    const extraMsaaTextures = [];
    if (targetSamples > 1) {
      msaaColorTexture2 = device.createTexture({
        size: [targetWidth, targetHeight],
        format: record.format,
        sampleCount: targetSamples,
        usage: GPUTextureUsage.RENDER_ATTACHMENT
      });
      msaaColorView2 = msaaColorTexture2.createView();
      for (const extraId of extraIds) {
        const extra = textureRecords[extraId];
        const twin = device.createTexture({
          size: [targetWidth, targetHeight],
          format: extra.format,
          sampleCount: targetSamples,
          usage: GPUTextureUsage.RENDER_ATTACHMENT
        });
        extraMsaaTextures.push(twin);
        extraMsaaViews.push(twin.createView());
      }
      if (depth2) {
        msaaDepthTexture2 = device.createTexture({
          size: [targetWidth, targetHeight],
          format: "depth24plus",
          sampleCount: targetSamples,
          usage: GPUTextureUsage.RENDER_ATTACHMENT
        });
        msaaDepthView2 = msaaDepthTexture2.createView();
      }
    }
    let targetDepthView = null;
    let targetDepthTexture = null;
    let targetDepthFormat = "depth24plus";
    if (depth2) {
      if (depthTextureId !== undefined) {
        const depthRecord = textureRecords[depthTextureId];
        if (depthRecord === undefined)
          throw new Error(`rune: createTarget — depth texture ${depthTextureId} not found`);
        if (!String(depthRecord.format).startsWith("depth")) {
          throw new Error(`rune: createTarget — depthTextureId ${depthTextureId} is '${depthRecord.format}', not a depth format (createTexture(w, h, 'depth32float'))`);
        }
        if (depthRecord.width !== targetWidth || depthRecord.height !== targetHeight) {
          throw new Error(`rune: createTarget — the depth texture ${depthTextureId} (${depthRecord.width}x${depthRecord.height}) does not match the target ${targetWidth}x${targetHeight}`);
        }
        targetDepthView = depthRecord.view;
        targetDepthTexture = depthRecord.texture;
        targetDepthFormat = depthRecord.format;
      } else {
        targetDepthTexture = device.createTexture({
          size: [targetWidth, targetHeight],
          format: "depth24plus",
          usage: GPUTextureUsage.RENDER_ATTACHMENT
        });
        targetDepthView = targetDepthTexture.createView();
      }
    }
    const id = nextTargetId++;
    targets.set(id, {
      view: layer !== undefined && record.layers !== undefined ? record.texture.createView({ dimension: "2d", baseArrayLayer: layer, arrayLayerCount: 1 }) : record.view,
      ...layer !== undefined && record.layers !== undefined ? { layer } : {},
      depthView: targetDepthView,
      depthTexture: targetDepthTexture,
      depthFormat: targetDepthFormat,
      color,
      width: targetWidth,
      height: targetHeight,
      textureId,
      msaaColorView: msaaColorView2,
      msaaColorTexture: msaaColorTexture2,
      msaaDepthView: msaaDepthView2,
      msaaDepthTexture: msaaDepthTexture2,
      samples: targetSamples,
      extraViews,
      extraMsaaViews,
      extraMsaaTextures
    });
    targetExtraTextureIds.set(id, extraIds);
    return id;
  }
  function supportedSampleCounts() {
    return WEBGPU_SAMPLE_COUNTS;
  }
  function bindTarget(targetId, clear) {
    if (targetId === currentTarget && pass !== null && !clear)
      return;
    passGen++;
    closeComputePass();
    vertexBindMemo.length = 0;
    boundGroup0Offset = -1;
    boundGroup1 = null;
    boundStorageId = -1;
    indexMemo = null;
    if (pass !== null) {
      if (timerHandle !== null)
        timerHandle.onEndPass(pass);
      pass.end();
      pass = null;
    }
    currentTarget = targetId;
    currentTargetFormat = targetId === 0 ? format : textureRecords[targets.get(targetId)?.textureId ?? -1]?.format ?? format;
    const extraIdsNow = targetId === 0 ? [] : targetExtraTextureIds.get(targetId) ?? [];
    const extraFormats = [];
    for (const extraId of extraIdsNow) {
      extraFormats.push(textureRecords[extraId]?.format ?? format);
    }
    currentTargetExtraFormats = extraFormats;
    currentDepthFormat = targetId === 0 ? "depth24plus" : targets.get(targetId)?.depthFormat ?? "depth24plus";
    encoder ??= device.createCommandEncoder();
    const loadOp = clear ? "clear" : "load";
    let colorView;
    let resolveTarget;
    let storeOp = "store";
    let depthAttachment;
    let clearValue;
    let targetExtraColorViews = [];
    let passDescriptor;
    if (targetId === 0) {
      if (canvasAntialias && canvasPassesThisSubmit >= 1) {
        throw new Error("rune: the canvas-pass law — a SECOND render pass on the canvas in one submit under antialias. " + "The MSAA path discards the 4x texture at every pass end (the resolve already carried the pixels); " + "a following loadOp:load reads UNDEFINED contents and the second resolve overwrites the first pass — " + "black screens on mobile tilers, garbage on desktops. Render your layers into an offscreen surface " + "and present with ONE blit pass (device.blitToCanvas), or boot the renderer with antialias: false.");
      }
      canvasPassesThisSubmit++;
      passSamples = canvasAntialias ? MSAA_SAMPLES : 1;
      const canvasView = gpuContext.getCurrentTexture().createView();
      clearValue = { r: canvasClearR, g: canvasClearG, b: canvasClearB, a: canvasClearA };
      if (canvasAntialias && msaaColorView !== null) {
        colorView = msaaColorView;
        resolveTarget = canvasView;
        storeOp = "discard";
        depthAttachment = msaaDepthView !== null ? {
          view: msaaDepthView,
          depthClearValue: canvasDepthClear,
          depthLoadOp: loadOp,
          depthStoreOp: "store"
        } : undefined;
      } else {
        colorView = canvasView;
        depthAttachment = depthView !== null ? {
          view: depthView,
          depthClearValue: canvasDepthClear,
          depthLoadOp: loadOp,
          depthStoreOp: "store"
        } : undefined;
      }
      passDescriptor = {
        colorAttachments: [{
          view: colorView,
          resolveTarget,
          clearValue,
          loadOp,
          storeOp
        }, ...targetExtraColorViews],
        depthStencilAttachment: depthAttachment
      };
    } else {
      const target = targets.get(targetId);
      if (target === undefined) {
        passSamples = 1;
        return;
      }
      passSamples = target.samples;
      const cacheKey = targetId * 2 + (clear ? 1 : 0);
      const cachedPass = passDescriptorCache.get(cacheKey);
      const extraViewsNow = [];
      for (let e = 0;e < target.extraViews.length; e++) {
        extraViewsNow.push(target.extraMsaaViews[e] ?? null);
      }
      const colorViewNow = target.samples > 1 && target.msaaColorView !== null ? target.msaaColorView : target.view;
      const depthViewNow = target.samples > 1 ? target.msaaDepthView ?? null : target.depthView ?? null;
      const reuse = cachedPass !== undefined && cachedPass.colorView === colorViewNow && (cachedPass.resolveTarget ?? null) === (target.samples > 1 && target.msaaColorView !== null ? target.view : null) && cachedPass.depthView === depthViewNow && cachedPass.clearR === target.color[0] && cachedPass.clearG === target.color[1] && cachedPass.clearB === target.color[2] && cachedPass.clearA === target.color[3] && cachedPass.extraViews.length === extraViewsNow.length;
      if (reuse) {
        for (let e = 0;e < extraViewsNow.length; e++) {
          if (cachedPass.extraViews[e] !== extraViewsNow[e]) {
            passDescriptorCache.delete(cacheKey);
            break;
          }
        }
      }
      const stillCached = passDescriptorCache.get(cacheKey);
      if (stillCached !== undefined) {
        passDescriptor = stillCached.descriptor;
      } else {
        const clearValue2 = { r: target.color[0], g: target.color[1], b: target.color[2], a: target.color[3] };
        let depthAttachment2;
        let resolveTarget2;
        let colorView2;
        if (target.samples > 1 && target.msaaColorView !== null) {
          colorView2 = target.msaaColorView;
          resolveTarget2 = target.view;
          depthAttachment2 = target.msaaDepthView !== null ? {
            view: target.msaaDepthView,
            depthClearValue: 1,
            depthLoadOp: loadOp,
            depthStoreOp: "store"
          } : undefined;
        } else {
          colorView2 = target.view;
          depthAttachment2 = target.depthView !== null ? {
            view: target.depthView,
            depthClearValue: 1,
            depthLoadOp: loadOp,
            depthStoreOp: "store"
          } : undefined;
        }
        const extraColorViews = [];
        for (let e = 0;e < target.extraViews.length; e++) {
          const extraView = target.extraViews[e];
          const extraMsaaView = target.extraMsaaViews[e] ?? null;
          extraColorViews.push(extraMsaaView !== null ? { view: extraMsaaView, resolveTarget: extraView, clearValue: clearValue2, loadOp, storeOp } : { view: extraView, clearValue: clearValue2, loadOp, storeOp });
        }
        targetExtraColorViews = extraColorViews;
        passDescriptor = {
          colorAttachments: [{
            view: colorView2,
            resolveTarget: resolveTarget2,
            clearValue: clearValue2,
            loadOp,
            storeOp
          }, ...extraColorViews],
          depthStencilAttachment: depthAttachment2
        };
        passDescriptorCache.set(cacheKey, {
          descriptor: passDescriptor,
          colorView: colorView2,
          resolveTarget: resolveTarget2 ?? null,
          depthView: depthAttachment2?.view ?? null,
          extraViews: extraViewsNow,
          clearR: target.color[0],
          clearG: target.color[1],
          clearB: target.color[2],
          clearA: target.color[3]
        });
      }
    }
    pass = encoder.beginRenderPass(passDescriptor);
    passHasDepth = passDescriptor.depthStencilAttachment !== undefined;
    if (timerHandle !== null)
      timerHandle.onBeginPass(pass);
    currentPipelineId = -1;
    currentPipeline = null;
  }
  function draw(count, instances) {
    flushTextureBindGroup();
    pass?.draw(count, instances);
  }
  function bindIndexBuffer(data) {
    let buffer = indexBuffers.get(data);
    if (buffer === undefined) {
      buffer = device.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
      try {
        device.queue.writeBuffer(buffer, 0, data.buffer, data.byteOffset, data.byteLength);
      } catch (error) {
        onGpuError?.(`writeBuffer(index, ${data.byteLength} bytes) rejected: ${errorMessage(error)}`);
      }
      indexBuffers.set(data, buffer);
    }
    if (pass === null)
      return;
    if (indexMemo === buffer)
      return;
    pass.setIndexBuffer(buffer, data instanceof Uint16Array ? "uint16" : "uint32");
    indexMemo = buffer;
  }
  function drawIndexed(indexCount, instances) {
    flushTextureBindGroup();
    pass?.drawIndexed(indexCount, instances);
  }
  function externalIndirectBuffer(bufferId, method) {
    const buffer = externalBuffers.get(bufferId);
    if (buffer === undefined) {
      onGpuError?.(`${method}(${bufferId}) — no such external buffer`);
      return null;
    }
    const indirect = typeof GPUBufferUsage !== "undefined" ? GPUBufferUsage.INDIRECT : 256;
    if ((buffer.usage & indirect) === 0) {
      onGpuError?.(`${method}(${bufferId}) — the buffer lacks INDIRECT usage (createExternalBuffer needs it in the flags; the args are GPU-written, the draw is GPU-driven)`);
      return null;
    }
    return buffer;
  }
  function drawIndexedIndirect(bufferId, byteOffset = 0) {
    const buffer = externalIndirectBuffer(bufferId, "drawIndexedIndirect");
    if (buffer === null)
      return;
    flushTextureBindGroup();
    pass?.drawIndexedIndirect(buffer, byteOffset);
  }
  function drawIndirect(bufferId, byteOffset = 0) {
    const buffer = externalIndirectBuffer(bufferId, "drawIndirect");
    if (buffer === null)
      return;
    flushTextureBindGroup();
    pass?.drawIndirect(buffer, byteOffset);
  }
  let indirectArgsBuffer = null;
  let indirectCountBuffer = null;
  let indirectIndexedArgsBuffer = null;
  const INDIRECT_RING = 512;
  let indirectRingSlot = 0;
  const indirectCountScratch = new Uint32Array(1);
  function multiDraw(args, drawCount) {
    if (indirectRingSlot + drawCount > INDIRECT_RING)
      return false;
    if (indirectArgsBuffer === null || indirectCountBuffer === null) {
      indirectArgsBuffer = device.createBuffer({
        size: INDIRECT_RING * 16,
        usage: GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST
      });
      indirectCountBuffer = device.createBuffer({
        size: INDIRECT_RING * 4,
        usage: GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST
      });
    }
    const byteOffset = indirectRingSlot * 16;
    device.queue.writeBuffer(indirectArgsBuffer, byteOffset, args.buffer, args.byteOffset, drawCount * 16);
    indirectCountScratch[0] = drawCount;
    device.queue.writeBuffer(indirectCountBuffer, indirectRingSlot * 4, indirectCountScratch.buffer, 0, 4);
    pass?.drawIndirectCount?.(indirectArgsBuffer, byteOffset, indirectCountBuffer, indirectRingSlot * 4, drawCount);
    indirectRingSlot += drawCount;
    return true;
  }
  function multiDrawIndexed(args, drawCount) {
    if (indirectRingSlot + drawCount > INDIRECT_RING)
      return false;
    if (indirectIndexedArgsBuffer === null || indirectCountBuffer === null) {
      indirectIndexedArgsBuffer = device.createBuffer({
        size: INDIRECT_RING * 20,
        usage: GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST
      });
      if (indirectCountBuffer === null) {
        indirectCountBuffer = device.createBuffer({
          size: INDIRECT_RING * 4,
          usage: GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST
        });
      }
    }
    const byteOffset = indirectRingSlot * 20;
    device.queue.writeBuffer(indirectIndexedArgsBuffer, byteOffset, args.buffer, args.byteOffset, drawCount * 20);
    indirectCountScratch[0] = drawCount;
    device.queue.writeBuffer(indirectCountBuffer, indirectRingSlot * 4, indirectCountScratch.buffer, 0, 4);
    pass?.drawIndexedIndirectCount?.(indirectIndexedArgsBuffer, byteOffset, indirectCountBuffer, indirectRingSlot * 4, drawCount);
    indirectRingSlot += drawCount;
    return true;
  }
  function endPass() {
    if (pass !== null && timerHandle !== null)
      timerHandle.onEndPass(pass);
    pass?.end();
    pass = null;
    vertexBindMemo.length = 0;
    indexMemo = null;
    boundGroup0Offset = -1;
    boundGroup1 = null;
    boundStorageId = -1;
  }
  function submit() {
    if (encoder === null)
      return;
    closeComputePass();
    if (timerHandle !== null)
      timerHandle.onSubmit(encoder);
    device.queue.submit([encoder.finish()]);
    encoder = null;
    canvasPassesThisSubmit = 0;
    indirectRingSlot = 0;
  }
  function readbackBytesPerPixel(format2) {
    if (format2 === "rgba16float")
      return 8;
    if (format2 === "rgba32float")
      return 16;
    if (format2 === "rgba8unorm" || format2 === "rgba8unorm-srgb" || format2 === "bgra8unorm" || format2 === "bgra8unorm-srgb")
      return 4;
    return null;
  }
  function clampByte(v) {
    if (v !== v)
      return 0;
    return Math.max(0, Math.min(255, Math.round(v * 255)));
  }
  function readTargetPixels(targetId) {
    return new Promise((resolve3, reject) => {
      if (targetId === 0) {
        reject(new Error("rune: readTargetPixels(0) — the canvas cannot be read (a presented texture lives one frame). Read the SURFACE: renderer.surface(...) → capture/passes → surface.read()"));
        return;
      }
      const target = targets.get(targetId);
      if (target === undefined) {
        reject(new Error(`rune: readTargetPixels — target ${targetId} not found (deleted or never created)`));
        return;
      }
      const record = textureRecords[target.textureId];
      if (record === undefined) {
        reject(new Error(`rune: readTargetPixels — texture ${target.textureId} of target ${targetId} not found`));
        return;
      }
      try {
        const w = target.width;
        const h = target.height;
        if (pass !== null) {
          if (timerHandle !== null)
            timerHandle.onEndPass(pass);
          pass.end();
          pass = null;
          vertexBindMemo.length = 0;
          boundGroup0Offset = -1;
          boundGroup1 = null;
          boundStorageId = -1;
        }
        closeComputePass();
        encoder ??= device.createCommandEncoder();
        const readbackBpp = readbackBytesPerPixel(record.format);
        if (readbackBpp === null) {
          reject(new Error(`rune: readTargetPixels — format '${record.format}' has no readback contract (the SurfaceRead shape covers 8-bit RGBA/BGRA and float RGBA targets)`));
          return;
        }
        const rowBytes = w * readbackBpp;
        const bytesPerRow = Math.ceil(rowBytes / 256) * 256;
        const buffer = device.createBuffer({
          size: bytesPerRow * h,
          usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST
        });
        const readLayer = target.layer ?? 0;
        encoder.copyTextureToBuffer({ texture: record.texture, origin: { x: 0, y: 0, z: readLayer } }, { buffer, bytesPerRow, rowsPerImage: h }, [w, h, 1]);
        const swizzle = record.format === "bgra8unorm" || record.format === "bgra8unorm-srgb";
        const halfRow = readbackBpp === 8;
        const floatRow = readbackBpp === 8 || readbackBpp === 16;
        const srcRowWords = rowBytes >> 2;
        submit();
        buffer.mapAsync(GPUMapMode.READ).then(() => {
          try {
            const mapped = new Uint8Array(buffer.getMappedRange());
            const out = new Uint8Array(w * 4 * h);
            const mappedWords = new Uint32Array(mapped.buffer, mapped.byteOffset, bytesPerRow * h >> 2);
            const srcWords = new Float32Array(mapped.buffer, mapped.byteOffset, mappedWords.length);
            for (let y = 0;y < h; y++) {
              const src = y * bytesPerRow;
              const srcW = y * srcRowWords;
              const dst = y * w * 4;
              if (floatRow) {
                for (let x = 0;x < w; x++) {
                  const dst4 = x * 4;
                  let r, g, bl, a;
                  if (halfRow) {
                    const packed0 = mappedWords[srcW + x * 2];
                    const packed1 = mappedWords[srcW + x * 2 + 1];
                    r = halfBitsToFloat(packed0 & 65535);
                    g = halfBitsToFloat(packed0 >>> 16);
                    bl = halfBitsToFloat(packed1 & 65535);
                    a = halfBitsToFloat(packed1 >>> 16);
                  } else {
                    const w4 = x * 4;
                    r = srcWords[srcW + w4];
                    g = srcWords[srcW + w4 + 1];
                    bl = srcWords[srcW + w4 + 2];
                    a = srcWords[srcW + w4 + 3];
                  }
                  out[dst + dst4] = clampByte(r);
                  out[dst + dst4 + 1] = clampByte(g);
                  out[dst + dst4 + 2] = clampByte(bl);
                  out[dst + dst4 + 3] = clampByte(a);
                }
              } else if (swizzle) {
                for (let x = 0;x < rowBytes; x += 4) {
                  out[dst + x] = mapped[src + x + 2];
                  out[dst + x + 1] = mapped[src + x + 1];
                  out[dst + x + 2] = mapped[src + x];
                  out[dst + x + 3] = mapped[src + x + 3];
                }
              } else {
                out.set(mapped.subarray(src, src + rowBytes), dst);
              }
            }
            buffer.unmap();
            buffer.destroy();
            resolve3(out);
          } catch (e) {
            try {
              buffer.destroy();
            } catch {}
            reject(e instanceof Error ? e : new Error(String(e)));
          }
        }, (e) => {
          try {
            buffer.destroy();
          } catch {}
          reject(e instanceof Error ? e : new Error(`readTargetPixels: mapAsync rejected (${String(e)})`));
        });
      } catch (e) {
        reject(e instanceof Error ? e : new Error(String(e)));
      }
    });
  }
  function deleteTexture(textureId) {
    const record = textureRecords[textureId];
    if (record === undefined)
      return;
    for (let at = 0;at < FLUSH_MEMO_SLOTS; at++) {
      const memo = flushMemoRing[at];
      if (memo !== null && memo.ids.includes(textureId))
        flushMemoRing[at] = null;
    }
    for (const key of textureBindGroups.keys()) {
      const parts = key.split(":");
      if (parts.length > 2 && parts[2].split(",").includes(String(textureId))) {
        textureBindGroups.delete(key);
      }
    }
    for (const [viewId, sv] of textureViews) {
      if (sv.textureId === textureId) {
        invalidateTextureViewBindGroups(viewId);
        textureViews.delete(viewId);
      }
    }
    record.texture.destroy();
    textureRecords[textureId] = undefined;
  }
  function invalidateTextureViewBindGroups(viewId) {
    for (let at = 0;at < FLUSH_MEMO_SLOTS; at++) {
      const memo = flushMemoRing[at];
      if (memo !== null && memo.ids.includes(viewId))
        flushMemoRing[at] = null;
    }
    for (const key of textureBindGroups.keys()) {
      const parts = key.split(":");
      if (parts.length > 2 && parts[2].split(",").includes(String(viewId))) {
        textureBindGroups.delete(key);
      }
    }
  }
  function createTextureView(textureId, options) {
    const record = textureRecords[textureId];
    if (record === undefined) {
      throw new Error(`rune: createTextureView — texture ${textureId} not found`);
    }
    const view = record.texture.createView({
      baseMipLevel: options?.baseMipLevel ?? 0,
      mipLevelCount: options?.mipLevelCount,
      baseArrayLayer: options?.baseArrayLayer,
      arrayLayerCount: options?.arrayLayerCount,
      dimension: "2d",
      aspect: "all"
    });
    const viewId = nextTextureViewId++;
    textureViews.set(viewId, { textureId, view });
    return viewId;
  }
  function deleteTextureView(viewId) {
    const sv = textureViews.get(viewId);
    if (sv === undefined)
      return;
    invalidateTextureViewBindGroups(viewId);
    textureViews.delete(viewId);
  }
  function deleteTarget(targetId) {
    const target = targets.get(targetId);
    if (target === undefined)
      return;
    target.depthTexture?.destroy();
    target.msaaColorTexture?.destroy();
    target.msaaDepthTexture?.destroy();
    for (const twin of target.extraMsaaTextures)
      twin.destroy();
    targets.delete(targetId);
    targetExtraTextureIds.delete(targetId);
  }
  let facadeDisposed = false;
  function installTimer(handle) {
    const prev = timerHandle;
    timerHandle = handle;
    return prev;
  }
  function dispose() {
    if (facadeDisposed)
      return;
    facadeDisposed = true;
    timerHandle = null;
    for (const record of textureRecords) {
      if (record !== undefined)
        record.texture.destroy();
    }
    textureRecords.length = 0;
    textureBindGroups.clear();
    textureViews.clear();
    depthTexture?.destroy();
    depthTexture = null;
    depthView = null;
    msaaColorTexture?.destroy();
    msaaColorTexture = null;
    msaaColorView = null;
    msaaDepthTexture?.destroy();
    msaaDepthTexture = null;
    msaaDepthView = null;
    for (const target of targets.values()) {
      target.depthTexture?.destroy();
    }
    targets.clear();
    ubo?.destroy();
    ubo = null;
    uboSize = 0;
    uboGroup = null;
    uboBindingWindow = 256;
    for (const buf of vertexBuffers.values()) {
      buf.destroy();
    }
    vertexBuffers.clear();
    lastVertexData = undefined;
    lastVertexBuffer = undefined;
    shaderModules.clear();
    bindGroupLayouts.clear();
    pipelineLayouts.clear();
    samplers.clear();
    for (const buf of indexBuffers.values()) {
      buf.destroy();
    }
    indexBuffers.clear();
    indexMemo = null;
    pipelineRecords.length = 0;
    encoder = null;
    pass = null;
    currentPipeline = null;
    currentTarget = 0;
    indirectArgsBuffer?.destroy();
    indirectArgsBuffer = null;
    indirectCountBuffer?.destroy();
    indirectCountBuffer = null;
    indirectRingSlot = 0;
    computePass = null;
    computeGroup = null;
    vertexBindMemo.length = 0;
    boundGroup0Offset = -1;
    boundGroup1 = null;
    boundStorageId = -1;
    sabStaging.clear();
    device.destroy();
  }
  const externalBuffers = new Map;
  let nextExternalId = 1;
  function createExternalBuffer(byteLength, usage) {
    if (!Number.isFinite(byteLength) || byteLength <= 0) {
      onGpuError?.(`createExternalBuffer: byteLength must be > 0 (got ${byteLength})`);
      return -1;
    }
    const buffer = device.createBuffer({ size: Math.ceil(byteLength / 4) * 4, usage });
    const id = nextExternalId++;
    externalBuffers.set(id, buffer);
    return id;
  }
  function externalBufferOf(id) {
    return externalBuffers.get(id);
  }
  function writeExternalBuffer(id, data, byteOffset = 0, byteLength = data.byteLength) {
    const buffer = externalBuffers.get(id);
    if (buffer === undefined) {
      onGpuError?.(`writeExternalBuffer(${id}): no such external buffer`);
      return;
    }
    const capped = Math.min(byteLength, buffer.size - byteOffset);
    if (capped !== byteLength) {
      onGpuError?.(`writeExternalBuffer(${id}) clamp: ${byteLength} @${byteOffset} → ${capped} (buffer size ${buffer.size})`);
    }
    if (capped <= 0)
      return;
    const isSabView = typeof SharedArrayBuffer !== "undefined" && data.buffer instanceof SharedArrayBuffer;
    if (isSabView) {
      ensureSabDirectProbe();
      if (sabDirect === true) {
        try {
          if ((byteOffset & 3) === 0 && (data.byteOffset & 3) === 0 && (capped & 3) === 0) {
            device.queue.writeBuffer(buffer, byteOffset, data, 0, capped >> 2);
          } else {
            device.queue.writeBuffer(buffer, byteOffset, new Uint8Array(data.buffer, data.byteOffset, capped));
          }
          return;
        } catch (error) {
          sabDirect = false;
          onGpuError?.(`writeExternalBuffer(${id}, SAB-direct) rejected: ${errorMessage(error)}`);
        }
      }
      const staging = new Uint8Array(capped);
      staging.set(new Uint8Array(data.buffer, data.byteOffset, capped));
      device.queue.writeBuffer(buffer, byteOffset, staging);
      return;
    }
    try {
      device.queue.writeBuffer(buffer, byteOffset, data.buffer, data.byteOffset, capped);
    } catch (error) {
      onGpuError?.(`writeExternalBuffer(${id}, ${capped} bytes) rejected: ${errorMessage(error)}`);
    }
  }
  function readExternalBuffer(id, byteLength) {
    return new Promise((resolve3, reject) => {
      const buffer = externalBuffers.get(id);
      if (buffer === undefined) {
        reject(new Error(`rune: readExternalBuffer(${id}) — no such external buffer`));
        return;
      }
      const capped = Math.min(byteLength, buffer.size);
      const staging = device.createBuffer({ size: Math.max(16, Math.ceil(capped / 256) * 256), usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
      const enc = device.createCommandEncoder();
      enc.copyBufferToBuffer(buffer, 0, staging, 0, Math.ceil(capped / 4) * 4);
      device.queue.submit([enc.finish()]);
      staging.mapAsync(GPUMapMode.READ).then(() => {
        const bytes = new Uint8Array(staging.getMappedRange().slice(0));
        staging.unmap();
        staging.destroy();
        resolve3(new Float32Array(bytes.buffer, 0, Math.floor(capped / 4)));
      }, (error) => {
        staging.destroy();
        reject(error instanceof Error ? error : new Error(String(error)));
      });
    });
  }
  function deleteExternalBuffer(id) {
    const buffer = externalBuffers.get(id);
    if (buffer === undefined)
      return;
    externalBuffers.delete(id);
    buffer.destroy();
  }
  function bindStorageBuffer(bufferId) {
    if (pass === null)
      return;
    const record = currentPipelineId >= 0 ? pipelineRecords[currentPipelineId] : undefined;
    if (record !== undefined && record.hasStorage && !record.hasTextures) {
      if (emptyGroup1Layout === null) {
        emptyGroup1Layout = device.createBindGroupLayout({ entries: [] });
        emptyGroup1BindGroup = device.createBindGroup({ layout: emptyGroup1Layout, entries: [] });
      }
      const empty2 = emptyGroup1BindGroup;
      if (empty2 !== null && boundGroup1 !== empty2) {
        pass.setBindGroup(1, empty2);
        boundGroup1 = empty2;
      }
    }
    if (boundStorageId === bufferId)
      return;
    let group = storageBindGroups.get(bufferId);
    if (group === undefined) {
      const buffer = externalBuffers.get(bufferId);
      if (buffer === undefined) {
        onGpuError?.(`bindStorageBuffer(${bufferId}): no such external buffer`);
        return;
      }
      if (storageGroup2Layout === null) {
        storageGroup2Layout = device.createBindGroupLayout({
          entries: [{
            binding: 0,
            visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
            buffer: { type: "read-only-storage" }
          }]
        });
      }
      group = device.createBindGroup({
        layout: storageGroup2Layout,
        entries: [{ binding: 0, resource: { buffer } }]
      });
      storageBindGroups.set(bufferId, group);
    }
    pass.setBindGroup(2, group);
    boundStorageId = bufferId;
  }
  function bindExternalVertexBuffer(slot, bufferId) {
    const buffer = externalBuffers.get(bufferId);
    if (buffer === undefined) {
      onGpuError?.(`bindExternalVertexBuffer(${slot}, ${bufferId}): no such external buffer`);
      return;
    }
    if (pass === null)
      return;
    if (vertexBindMemo[slot] === buffer)
      return;
    pass.setVertexBuffer(slot, buffer);
    vertexBindMemo[slot] = buffer;
  }
  const computeFamilies = new Map;
  let nextComputeId = 1;
  function createCompute(wgsl, uniformBytes2, bufferIds, textures) {
    const module = device.createShaderModule({ code: wgsl });
    module.getCompilationInfo().then((info) => {
      for (const message of info.messages) {
        if (message.type === "error")
          onGpuError?.(`compute WGSL: ${message.message} (line ${message.lineNum})`);
      }
    }).catch(() => {});
    const STORAGE_TYPES = ["storage", "read-only-storage", "storage", "read-only-storage", "storage"];
    const bufferCount = Math.min(bufferIds.length, STORAGE_TYPES.length);
    const entries = [
      { binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: "uniform" } }
    ];
    for (let b = 0;b < bufferCount; b++) {
      entries.push({ binding: b + 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: STORAGE_TYPES[b] } });
    }
    const texBindings = textures ?? [];
    for (let t = 0;t < texBindings.length; t++) {
      const record = textureRecords[texBindings[t].textureId];
      if (record === undefined) {
        onGpuError?.(`createCompute: texture slot ${6 + t} — no texture ${texBindings[t].textureId}`);
        return -1;
      }
      if (texBindings[t].kind === "depth" && !String(record.format).startsWith("depth")) {
        onGpuError?.(`createCompute: texture slot ${6 + t} — kind 'depth' needs a depth-format texture (got '${record.format}')`);
        return -1;
      }
      entries.push({
        binding: 6 + t,
        visibility: GPUShaderStage.COMPUTE,
        texture: { sampleType: texBindings[t].kind === "depth" ? "depth" : "unfilterable-float" }
      });
    }
    const layout = device.createBindGroupLayout({ entries });
    const uniformSize = Math.max(16, Math.ceil(uniformBytes2 / 16) * 16);
    const uniform = device.createBuffer({ size: uniformSize, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const groupEntries = [{ binding: 0, resource: { buffer: uniform } }];
    for (let b = 0;b < bufferCount; b++) {
      const buffer = externalBuffers.get(bufferIds[b]);
      if (buffer === undefined) {
        onGpuError?.(`createCompute: binding ${b + 1} — no external buffer ${bufferIds[b]}`);
        return -1;
      }
      groupEntries.push({ binding: b + 1, resource: { buffer } });
    }
    for (let t = 0;t < texBindings.length; t++) {
      const tex = texBindings[t];
      const record = textureRecords[tex.textureId];
      if (record === undefined)
        continue;
      const view = tex.baseMipLevel !== undefined || tex.mipLevelCount !== undefined ? record.texture.createView({ baseMipLevel: tex.baseMipLevel ?? 0, mipLevelCount: tex.mipLevelCount }) : record.view;
      groupEntries.push({ binding: 6 + t, resource: view });
    }
    const group = device.createBindGroup({ layout, entries: groupEntries });
    const id = nextComputeId++;
    computeFamilies.set(id, { module, layout, group, uniform, uniformBytes: uniformSize, pipelines: new Map, lastUniform: null });
    return id;
  }
  function ensureComputePass() {
    if (computePass === null) {
      encoder ??= device.createCommandEncoder();
      computePass = encoder.beginComputePass();
      computeGroup = null;
      computePipeline = null;
    }
    return computePass;
  }
  function closeComputePass() {
    if (computePass !== null) {
      computePass.end();
      computePass = null;
    }
  }
  function deleteCompute(computeId) {
    const family = computeFamilies.get(computeId);
    if (family === undefined)
      return;
    computeFamilies.delete(computeId);
    try {
      family.uniform.destroy();
    } catch {}
  }
  function runCompute(computeId, entry, uniformData, workgroups) {
    const family = computeFamilies.get(computeId);
    if (family === undefined) {
      onGpuError?.(`runCompute(${computeId}): no such compute family`);
      return;
    }
    if (pass !== null) {
      onGpuError?.(`runCompute(${entry}): a render pass is open — compute must run BEFORE the frame's draws (the tape contract: step() in the frame callback, record/draw after)`);
      return;
    }
    let pipeline = family.pipelines.get(entry);
    if (pipeline === undefined) {
      try {
        pipeline = device.createComputePipeline({ layout: device.createPipelineLayout({ bindGroupLayouts: [family.layout] }), compute: { module: family.module, entryPoint: entry } });
      } catch (error) {
        onGpuError?.(`createComputePipeline(${entry}) rejected: ${errorMessage(error)}`);
        return;
      }
      family.pipelines.set(entry, pipeline);
    }
    const bytes = Math.min(uniformData.byteLength, family.uniformBytes);
    if (uniformData.byteLength > family.uniformBytes) {
      onGpuError?.(`runCompute(${entry}) uniform clamp: ${uniformData.byteLength} → ${family.uniformBytes} bytes (the staging was sized at createCompute)`);
    }
    const floats = bytes >> 2;
    const last = family.lastUniform;
    let skipWrite = false;
    if (last !== null && last.length === floats) {
      const base = uniformData.byteOffset >> 2;
      skipWrite = true;
      for (let i = 0;i < floats; i++) {
        if (last[i] !== uniformData[base + i]) {
          skipWrite = false;
          break;
        }
      }
    }
    if (!skipWrite) {
      device.queue.writeBuffer(family.uniform, 0, uniformData.buffer, uniformData.byteOffset, bytes);
      family.lastUniform = uniformData.slice(0, floats);
    }
    if (workgroups <= 0)
      return;
    const cp = ensureComputePass();
    if (computePipeline !== pipeline) {
      cp.setPipeline(pipeline);
      computePipeline = pipeline;
    }
    if (computeGroup !== family.group) {
      cp.setBindGroup(0, family.group);
      computeGroup = family.group;
    }
    cp.dispatchWorkgroups(workgroups);
  }
  return {
    configure,
    resize,
    setCanvasClearColor,
    supportedSampleCounts,
    createTexture,
    textureInfo,
    texSubImage2D,
    copyExternalImageToTexture,
    copyExternalImageToTextureMip,
    uploadUniforms,
    ensurePipeline,
    usePipeline,
    bindUniforms,
    bindVertexBuffer,
    syncVertexBuffer,
    bindIndexBuffer,
    drawIndexed,
    drawIndexedIndirect,
    drawIndirect,
    bindExternalVertexBuffer,
    bindStorageBuffer,
    bindTexture,
    bindCommandTextures,
    beginPass,
    draw,
    ...hasDrawIndirectCount ? { multiDraw } : {},
    ...hasDrawIndexedIndirectCount ? { multiDrawIndexed } : {},
    endPass,
    submit,
    createExternalBuffer,
    writeExternalBuffer,
    readExternalBuffer,
    deleteExternalBuffer,
    externalBufferOf,
    createCompute,
    runCompute,
    deleteCompute,
    readTargetPixels,
    createTarget,
    bindTarget,
    deleteTexture,
    deleteTarget,
    createTextureView,
    deleteTextureView,
    dispose,
    installTimer,
    get adapter() {
      return adapter;
    },
    get device() {
      return device;
    },
    get preferredFormat() {
      return format;
    },
    get timer() {
      return gpuTimer;
    }
  };
}
function errorMessage(error) {
  return error instanceof Error ? error.message : String(error);
}
var SUB_VIEW_ID_BASE = 1e6;
function countGroup1TextureBindings(wgsl) {
  let count = 0;
  for (const _match of wgsl.matchAll(/@group\(1\)[^\n;]*var\s+\w+\s*:\s*texture_2d/g))
    count++;
  return Math.max(1, count);
}
function group1TextureBindings(wgsl) {
  const found = [];
  for (const match of wgsl.matchAll(/@group\(1\)[^\n;]*var\s+\w+\s*:\s*texture_2d/g)) {
    const bMatch = /@binding\((\d+)\)/.exec(match[0]);
    if (bMatch === null)
      continue;
    const binding = Number(bMatch[1]);
    if (Number.isInteger(binding) && binding >= 0 && !found.includes(binding))
      found.push(binding);
  }
  if (found.length === 0)
    found.push(1);
  return found;
}
function group1ArrayTextureBindings(wgsl) {
  const found = [];
  for (const match of wgsl.matchAll(/@group\(1\)[^\n;]*var\s+\w+\s*:\s*texture_2d_array<f32>/g)) {
    const bMatch = /@binding\((\d+)\)/.exec(match[0]);
    if (bMatch === null)
      continue;
    const binding = Number(bMatch[1]);
    if (Number.isInteger(binding) && binding >= 0 && !found.includes(binding))
      found.push(binding);
  }
  return found;
}
// packages/webgpu/src/capsProbe.ts
function probeGPUCaps(probe) {
  const features = new Set;
  const formatMatrix = new Map;
  const paths = new Map;
  const extensions = new Map;
  const limits = {};
  const featureMap = [
    ["astc", "texture-compression-astc"],
    ["etc2", "texture-compression-etc2"],
    ["bc1", "texture-compression-bc"],
    ["bc3", "texture-compression-bc"],
    ["bc7", "texture-compression-bc"],
    ["depth-clamp", "depth-clamping"],
    ["timestamp-query", "timestamp-query"],
    ["pipeline-stats", "pipeline-statistics-query"],
    ["occlusion-query", "occlusion-query"],
    ["bgra8-storage", "bgra8unorm-storage"],
    ["float32-filterable", "float32-filterable"],
    ["rg11b10ufloat-render", "rg11b10ufloat-render"],
    ["shared-exponent", "rgba8snorm-color-render-.."]
  ];
  for (const [feature, gpuName] of featureMap) {
    if (probe.hasFeature(gpuName)) {
      features.add(feature);
      extensions.set(gpuName, true);
    }
  }
  features.add("instancing");
  features.add("depth-texture");
  features.add("offscreen-canvas");
  if (typeof VideoFrame !== "undefined")
    features.add("video-frame");
  if (typeof GPURenderPassEncoder === "function" && typeof GPURenderPassEncoder.prototype.drawIndirectCount === "function") {
    features.add("multi-draw-indirect");
  }
  const limitNames = [
    "maxTextureDimension1D",
    "maxTextureDimension2D",
    "maxTextureDimension3D",
    "maxTextureArrayLayers",
    "maxBindGroups",
    "maxBindingsPerBindGroup",
    "maxBufferSize",
    "maxDynamicUniformBuffersPerPipelineLayout",
    "maxDynamicStorageBuffersPerPipelineLayout",
    "maxSampledTexturesPerShaderStage",
    "maxSamplersPerShaderStage",
    "maxStorageBuffersPerShaderStage",
    "maxStorageTexturesPerShaderStage",
    "maxUniformBuffersPerShaderStage",
    "maxUniformBufferBindingSize",
    "maxStorageBufferBindingSize",
    "maxVertexBuffers",
    "maxVertexAttributes",
    "maxVertexBufferArrayStride",
    "maxInterStageShaderComponents",
    "maxColorAttachments",
    "maxColorAttachmentBytesPerSample",
    "maxComputeWorkgroupStorageSize",
    "maxComputeInvocationsPerWorkgroup",
    "maxComputeWorkgroupSizeX",
    "maxComputeWorkgroupSizeY",
    "maxComputeWorkgroupSizeZ",
    "maxComputeWorkgroupsPerDimension",
    "maxAnisotropy"
  ];
  for (const name of limitNames) {
    const v = probe.getLimit(name);
    if (typeof v === "number" && Number.isFinite(v)) {
      const alias = name.replace("maxTextureDimension2D", "maxTextureSize2D").replace("maxTextureDimension3D", "maxTextureSize3D").replace("maxTextureDimension1D", "maxTextureSize1D");
      limits[alias] = v;
      limits[name] = v;
    }
  }
  features.add("anisotropic");
  limits["maxAnisotropy"] = 16;
  const msc = probe.getLimit("maxSampleCount");
  if (typeof msc === "number") {
    if (msc >= 2)
      features.add("msaa-2x");
    if (msc >= 4)
      features.add("msaa-4x");
    if (msc >= 8)
      features.add("msaa-8x");
    if (msc >= 16)
      features.add("msaa-16x");
  } else {
    features.add("msaa-2x");
    features.add("msaa-4x");
  }
  const hasFloat32Filter = features.has("float32-filterable");
  const hasRg11b10 = features.has("rg11b10ufloat-render");
  const setFmt = (format, axis, support) => {
    formatMatrix.set(`${format}|${axis}`, support);
  };
  for (const axis of ["sampled", "render", "blend", "filter", "msaa", "storage"]) {
    setFmt("rgba8unorm", axis, "native");
  }
  setFmt("rgba8unorm", "storage", "none");
  for (const axis of ["sampled", "render", "blend", "filter", "msaa"]) {
    setFmt("rgba8unorm-srgb", axis, "native");
  }
  setFmt("rgba8unorm-srgb", "storage", "none");
  for (const axis of ["sampled", "render", "blend", "filter", "msaa"]) {
    setFmt("bgra8unorm", axis, "native");
  }
  setFmt("bgra8unorm", "storage", features.has("bgra8-storage") ? "native" : "none");
  for (const axis of ["sampled", "filter"]) {
    setFmt("r8unorm", axis, "native");
    setFmt("rg8unorm", axis, "native");
  }
  for (const axis of ["render", "blend", "msaa", "storage"]) {
    setFmt("r8unorm", axis, "none");
    setFmt("rg8unorm", axis, "none");
  }
  setFmt("rgba16float", "sampled", "native");
  setFmt("rgba16float", "filter", hasFloat32Filter ? "native" : "none");
  setFmt("rgba16float", "render", hasFloat32Filter ? "native" : "none");
  setFmt("rgba16float", "blend", hasFloat32Filter ? "native" : "none");
  setFmt("rgba16float", "msaa", hasFloat32Filter ? "native" : "none");
  setFmt("rgba16float", "storage", "none");
  setFmt("rgba32float", "sampled", "native");
  setFmt("rgba32float", "filter", hasFloat32Filter ? "native" : "none");
  setFmt("rgba32float", "render", hasFloat32Filter ? "native" : "none");
  setFmt("rgba32float", "blend", hasFloat32Filter ? "native" : "none");
  setFmt("rgba32float", "msaa", "none");
  setFmt("rgba32float", "storage", "none");
  setFmt("rg11b10ufloat", "sampled", "native");
  setFmt("rg11b10ufloat", "filter", "native");
  setFmt("rg11b10ufloat", "render", hasRg11b10 ? "native" : "none");
  setFmt("rg11b10ufloat", "blend", hasRg11b10 ? "native" : "none");
  setFmt("rg11b10ufloat", "msaa", hasRg11b10 ? "native" : "none");
  setFmt("rg11b10ufloat", "storage", "none");
  for (const axis of ["sampled", "render", "msaa"]) {
    setFmt("depth24plus", axis, "native");
  }
  for (const axis of ["filter", "blend", "storage"]) {
    setFmt("depth24plus", axis, "none");
  }
  for (const axis of ["sampled", "render", "msaa"]) {
    setFmt("depth24plus-stencil8", axis, "native");
  }
  for (const axis of ["filter", "blend", "storage"]) {
    setFmt("depth24plus-stencil8", axis, "none");
  }
  paths.set("wgpu-direct", "supported");
  paths.set("wgpu-copy", "supported");
  paths.set("canvas-direct", "supported");
  paths.set("asyncbmp", features.has("offscreen-canvas") ? "supported" : "unsupported");
  return {
    features,
    formatMatrix,
    paths,
    extensions,
    limits,
    backend: "webgpu"
  };
}
function makeGPUProbe(adapter, preferredFormat, device) {
  const features = adapter.features;
  const adapterLimits = adapter.limits;
  const deviceLimits = device?.limits ?? null;
  let infoCache = null;
  const getInfo = () => {
    if (infoCache)
      return infoCache;
    const info = adapter.info;
    if (info && typeof info === "object") {
      infoCache = {
        vendor: info.vendor ?? "",
        architecture: info.architecture ?? "",
        description: info.description ?? ""
      };
    } else {
      infoCache = { vendor: "", architecture: "", description: "" };
    }
    return infoCache;
  };
  return {
    hasFeature: (name) => {
      try {
        return features.has(name);
      } catch {
        return false;
      }
    },
    getLimit: (name) => {
      try {
        const adapterV = adapterLimits[name];
        if (typeof adapterV === "number")
          return adapterV;
        if (deviceLimits !== null) {
          const deviceV = deviceLimits[name];
          if (typeof deviceV === "number")
            return deviceV;
        }
        return;
      } catch {
        return;
      }
    },
    get info() {
      return getInfo();
    },
    preferredFormat
  };
}
// packages/gl/src/webgpuRenderer.ts
init_src();
init_src();

// packages/gl/src/journalGpu.ts
function withJournalGpu(gpu, journal) {
  const rawMultiDraw = gpu.multiDraw;
  const rawMultiDrawIndexed = gpu.multiDrawIndexed;
  const texSizes = new Map;
  return {
    configure: (w, h) => gpu.configure(w, h),
    resize: (w, h) => gpu.resize(w, h),
    setCanvasClearColor: (color, depth2) => gpu.setCanvasClearColor(color, depth2),
    supportedSampleCounts: () => gpu.supportedSampleCounts(),
    textureInfo: (id) => gpu.textureInfo(id),
    createTexture: (width, height, format, options) => {
      const id = gpu.createTexture(width, height, format, options);
      texSizes.set(id, { w: width, h: height });
      journal.record({ kind: "createTexture", id, width, height, format, options });
      return id;
    },
    texSubImage2D: (textureId, x, y, w, h, bytes) => gpu.texSubImage2D(textureId, x, y, w, h, bytes),
    copyExternalImageToTexture: (textureId, source, dstX, dstY, copyWidth, copyHeight, flipY) => {
      gpu.copyExternalImageToTexture(textureId, source, dstX, dstY, copyWidth, copyHeight, flipY);
      const size = texSizes.get(textureId);
      const isFullTexture = size !== undefined && dstX === 0 && dstY === 0 && copyWidth === size.w && copyHeight === size.h;
      if (isFullTexture) {
        journal.record({
          kind: "texImage2DFromSource",
          textureId,
          sourceKind: describeGpuSourceKind(source),
          flipY: flipY === true
        });
      }
    },
    copyExternalImageToTextureMip: (textureId, mipLevel, source, dstX, dstY, copyWidth, copyHeight, flipY) => gpu.copyExternalImageToTextureMip(textureId, mipLevel, source, dstX, dstY, copyWidth, copyHeight, flipY),
    uploadUniforms: (offset, data, bindingWindow) => gpu.uploadUniforms(offset, data, bindingWindow),
    ensurePipeline: (pipelineId, wgsl, attrSizes, hasTextures) => gpu.ensurePipeline(pipelineId, wgsl, attrSizes, hasTextures),
    usePipeline: (pipelineId) => gpu.usePipeline(pipelineId),
    bindUniforms: (dynamicOffset) => gpu.bindUniforms(dynamicOffset),
    bindVertexBuffer: (slot, data, size) => gpu.bindVertexBuffer(slot, data, size),
    syncVertexBuffer: (data, byteLength, byteOffset) => gpu.syncVertexBuffer(data, byteLength, byteOffset),
    bindExternalVertexBuffer: (slot, bufferId) => gpu.bindExternalVertexBuffer(slot, bufferId),
    bindStorageBuffer: (bufferId) => gpu.bindStorageBuffer(bufferId),
    createExternalBuffer: (byteLength, usage) => gpu.createExternalBuffer(byteLength, usage),
    writeExternalBuffer: (id, data, byteOffset, byteLength) => gpu.writeExternalBuffer(id, data, byteOffset, byteLength),
    readExternalBuffer: (id, byteLength) => gpu.readExternalBuffer(id, byteLength),
    deleteExternalBuffer: (id) => gpu.deleteExternalBuffer(id),
    externalBufferOf: (id) => gpu.externalBufferOf(id),
    createCompute: (wgsl, uniformBytes2, bufferIds) => gpu.createCompute(wgsl, uniformBytes2, bufferIds),
    runCompute: (computeId, entry, uniformData, workgroups) => gpu.runCompute(computeId, entry, uniformData, workgroups),
    deleteCompute: (computeId) => gpu.deleteCompute(computeId),
    bindTexture: (textureOrViewId) => gpu.bindTexture(textureOrViewId),
    bindCommandTextures: (textureIds) => gpu.bindCommandTextures(textureIds),
    beginPass: (clearIndex) => gpu.beginPass(clearIndex),
    draw: (count, instances) => gpu.draw(count, instances),
    bindIndexBuffer: (data) => gpu.bindIndexBuffer(data),
    drawIndexed: (indexCount, instances) => gpu.drawIndexed(indexCount, instances),
    drawIndexedIndirect: (bufferId, byteOffset) => gpu.drawIndexedIndirect(bufferId, byteOffset),
    drawIndirect: (bufferId, byteOffset) => gpu.drawIndirect(bufferId, byteOffset),
    ...rawMultiDraw !== undefined ? { multiDraw: (args, drawCount) => rawMultiDraw(args, drawCount) } : {},
    ...rawMultiDrawIndexed !== undefined ? { multiDrawIndexed: (args, drawCount) => rawMultiDrawIndexed(args, drawCount) } : {},
    endPass: () => gpu.endPass(),
    submit: () => gpu.submit(),
    createTarget: (textureId, w, h, depth2, color, depthTextureId) => {
      const id = gpu.createTarget(textureId, w, h, depth2, color, depthTextureId);
      journal.record({ kind: "createTarget", id, textureId, width: w, height: h, depth: depth2, color, ...depthTextureId !== undefined ? { depthTextureId } : {} });
      return id;
    },
    bindTarget: (targetId, clear) => gpu.bindTarget(targetId, clear),
    readTargetPixels: (targetId) => gpu.readTargetPixels(targetId),
    deleteTexture: (textureId) => {
      gpu.deleteTexture(textureId);
      texSizes.delete(textureId);
      journal.record({ kind: "destroyTexture", id: textureId });
    },
    deleteTarget: (targetId) => {
      gpu.deleteTarget(targetId);
      journal.record({ kind: "destroyTarget", id: targetId });
    },
    createTextureView: (textureId, options) => {
      const viewId = gpu.createTextureView(textureId, options);
      journal.record({
        kind: "createTextureView",
        id: viewId,
        textureId,
        baseMipLevel: options?.baseMipLevel,
        mipLevelCount: options?.mipLevelCount
      });
      return viewId;
    },
    deleteTextureView: (viewId) => {
      gpu.deleteTextureView(viewId);
      journal.record({ kind: "destroyTextureView", id: viewId });
    },
    dispose: () => gpu.dispose(),
    installTimer: (handle) => gpu.installTimer(handle),
    get adapter() {
      return gpu.adapter;
    },
    get device() {
      return gpu.device;
    },
    get preferredFormat() {
      return gpu.preferredFormat;
    },
    get timer() {
      return gpu.timer;
    }
  };
}
function replayJournalOnGpu(journal, target, sourceFor) {
  journal.replay((op) => applyGpuOp(op, target, sourceFor));
}
function applyGpuOp(op, gpu, sourceFor) {
  switch (op.kind) {
    case "createTexture":
      gpu.createTexture(op.width, op.height, op.format, op.options);
      break;
    case "createTarget":
      gpu.createTarget(op.textureId, op.width, op.height, op.depth, op.color, op.depthTextureId);
      break;
    case "texImage2DFromSource": {
      const source = sourceFor?.(op.sourceKind) ?? null;
      if (source === null)
        break;
      const [sw, sh] = externalImageSize(source);
      gpu.copyExternalImageToTexture(op.textureId, source, 0, 0, sw, sh, op.flipY);
      break;
    }
    case "createTextureView":
      gpu.createTextureView(op.textureId, {
        baseMipLevel: op.baseMipLevel,
        mipLevelCount: op.mipLevelCount
      });
      break;
    default:
      break;
  }
}
function describeGpuSourceKind(source) {
  if (typeof ImageBitmap !== "undefined" && source instanceof ImageBitmap)
    return "ImageBitmap";
  if (typeof OffscreenCanvas !== "undefined" && source instanceof OffscreenCanvas)
    return "OffscreenCanvas";
  if (typeof HTMLCanvasElement !== "undefined" && source instanceof HTMLCanvasElement)
    return "HTMLCanvasElement";
  if (typeof HTMLVideoElement !== "undefined" && source instanceof HTMLVideoElement)
    return "HTMLVideoElement";
  if (typeof source === "object" && source !== null) {
    if ("displayWidth" in source && "codedWidth" in source)
      return "VideoFrame";
    if ("getContext" in source)
      return "OffscreenCanvas";
    if ("close" in source && "width" in source)
      return "ImageBitmap";
  }
  return source.constructor?.name ?? "unknown";
}

// packages/gl/src/resourceSessionGPU.ts
init_src();
var VIEW_ID_BASE2 = 1e6;
function createResourceSessionGPU(raw, journal) {
  const rawMultiDraw = raw.multiDraw;
  const rawMultiDrawIndexed = raw.multiDrawIndexed;
  const texMap = new Map;
  const viewMap = new Map;
  const targetMap = new Map;
  const texSizes = new Map;
  let useCounter = 0;
  const lastUse = new Map;
  const viewParent = new Map;
  const targetParent = new Map;
  const texMips = new Map;
  const texFormats = new Map;
  let nextTex = 1;
  let nextView = VIEW_ID_BASE2;
  let nextTarget = 1;
  function touch(textureId) {
    lastUse.set(textureId, ++useCounter);
  }
  function touchTexOrView(texOrViewId) {
    touch(texOrViewId >= VIEW_ID_BASE2 ? viewParent.get(texOrViewId) ?? texOrViewId : texOrViewId);
  }
  function seedCounters() {
    nextTex = Math.max(nextTex, journal.maxTextureId() + 1);
    nextView = Math.max(nextView, journal.maxViewId() + 1);
    nextTarget = Math.max(nextTarget, journal.maxTargetId() + 1);
  }
  seedCounters();
  const rawTex = (id) => {
    const mapped = texMap.get(id);
    if (mapped === undefined) {
      throw new Error(`resourceSession: unknown stable textureId=${id}. ` + `The resource was not created in this session (or restore() has not been run after device loss).`);
    }
    return mapped;
  };
  const rawView = (id) => {
    const mapped = viewMap.get(id);
    if (mapped === undefined) {
      throw new Error(`resourceSession: unknown stable viewId=${id}.`);
    }
    return mapped;
  };
  const rawTarget = (id) => {
    const mapped = targetMap.get(id);
    if (mapped === undefined) {
      throw new Error(`resourceSession: unknown stable targetId=${id}.`);
    }
    return mapped;
  };
  const rawTexOrView = (id) => id >= VIEW_ID_BASE2 ? rawView(id) : rawTex(id);
  const facade = {
    configure: (w, h) => raw.configure(w, h),
    resize: (w, h) => raw.resize(w, h),
    setCanvasClearColor: (color, depth2) => raw.setCanvasClearColor(color, depth2),
    supportedSampleCounts: () => raw.supportedSampleCounts(),
    textureInfo: (id) => raw.textureInfo(id),
    createTexture: (width, height, format, options) => {
      const rawId = raw.createTexture(width, height, format, options);
      const id = nextTex++;
      texMap.set(id, rawId);
      texSizes.set(id, { w: width, h: height });
      texMips.set(id, options?.mipLevels ?? 1);
      texFormats.set(id, format);
      touch(id);
      journal.record({ kind: "texture.create", id, width, height, format, options });
      return id;
    },
    texSubImage2D: (textureId, x, y, w, h, bytes) => {
      touch(textureId);
      raw.texSubImage2D(rawTex(textureId), x, y, w, h, bytes);
    },
    copyExternalImageToTexture: (textureId, source, dstX, dstY, copyWidth, copyHeight, flipY) => {
      raw.copyExternalImageToTexture(rawTex(textureId), source, dstX, dstY, copyWidth, copyHeight, flipY);
      touch(textureId);
      const size = texSizes.get(textureId);
      const isFull = size !== undefined && dstX === 0 && dstY === 0 && copyWidth === size.w && copyHeight === size.h;
      const kind = describeGpuSourceKind2(source);
      const content = journal.storeSource(source, kind, copyWidth, copyHeight);
      if (isFull) {
        journal.record({ kind: "texture.write", id: textureId, content, flipY: flipY === true });
      } else {
        journal.record({ kind: "texture.update", id: textureId, x: dstX, y: dstY, w: copyWidth, h: copyHeight, content, flipY: flipY === true });
      }
    },
    copyExternalImageToTextureMip: (textureId, mipLevel, source, dstX, dstY, copyWidth, copyHeight, flipY) => {
      raw.copyExternalImageToTextureMip(rawTex(textureId), mipLevel, source, dstX, dstY, copyWidth, copyHeight, flipY);
      touch(textureId);
      const kind = describeGpuSourceKind2(source);
      const content = journal.storeSource(source, kind, copyWidth, copyHeight);
      journal.record({ kind: "texture.writeMip", id: textureId, level: mipLevel, content, flipY: flipY === true });
    },
    uploadUniforms: (offset, data, bindingWindow) => raw.uploadUniforms(offset, data, bindingWindow),
    ensurePipeline: (pipelineId, wgsl, attrSizes, hasTextures) => raw.ensurePipeline(pipelineId, wgsl, attrSizes, hasTextures),
    usePipeline: (pipelineId) => raw.usePipeline(pipelineId),
    bindUniforms: (dynamicOffset) => raw.bindUniforms(dynamicOffset),
    bindVertexBuffer: (slot, data, size) => raw.bindVertexBuffer(slot, data, size),
    syncVertexBuffer: (data, byteLength, byteOffset) => raw.syncVertexBuffer(data, byteLength, byteOffset),
    bindExternalVertexBuffer: (slot, bufferId) => raw.bindExternalVertexBuffer(slot, bufferId),
    bindStorageBuffer: (bufferId) => raw.bindStorageBuffer(bufferId),
    createExternalBuffer: (byteLength, usage) => raw.createExternalBuffer(byteLength, usage),
    writeExternalBuffer: (id, data, byteOffset, byteLength) => raw.writeExternalBuffer(id, data, byteOffset, byteLength),
    readExternalBuffer: (id, byteLength) => raw.readExternalBuffer(id, byteLength),
    deleteExternalBuffer: (id) => raw.deleteExternalBuffer(id),
    externalBufferOf: (id) => raw.externalBufferOf(id),
    createCompute: (wgsl, uniformBytes2, bufferIds) => raw.createCompute(wgsl, uniformBytes2, bufferIds),
    runCompute: (computeId, entry, uniformData, workgroups) => raw.runCompute(computeId, entry, uniformData, workgroups),
    deleteCompute: (computeId) => raw.deleteCompute(computeId),
    bindCommandTextures: (textureIds) => raw.bindCommandTextures(textureIds),
    bindTexture: (textureOrViewId) => {
      touchTexOrView(textureOrViewId);
      raw.bindTexture(rawTexOrView(textureOrViewId));
    },
    beginPass: (clearIndex) => raw.beginPass(clearIndex),
    draw: (count, instances) => raw.draw(count, instances),
    bindIndexBuffer: (data) => raw.bindIndexBuffer(data),
    drawIndexed: (indexCount, instances) => raw.drawIndexed(indexCount, instances),
    drawIndexedIndirect: (bufferId, byteOffset) => raw.drawIndexedIndirect(bufferId, byteOffset),
    drawIndirect: (bufferId, byteOffset) => raw.drawIndirect(bufferId, byteOffset),
    ...rawMultiDraw !== undefined ? { multiDraw: (args, drawCount) => rawMultiDraw(args, drawCount) } : {},
    ...rawMultiDrawIndexed !== undefined ? { multiDrawIndexed: (args, drawCount) => rawMultiDrawIndexed(args, drawCount) } : {},
    endPass: () => raw.endPass(),
    submit: () => raw.submit(),
    createTarget: (textureId, width, height, depth2, color, depthTextureId) => {
      const rawId = raw.createTarget(rawTex(textureId), width, height, depth2, color, depthTextureId !== undefined ? rawTex(depthTextureId) : undefined);
      const id = nextTarget++;
      targetMap.set(id, rawId);
      targetParent.set(id, textureId);
      touch(textureId);
      journal.record({ kind: "target.create", id, textureId, width, height, depth: depth2, color, ...depthTextureId !== undefined ? { depthTextureId } : {} });
      return id;
    },
    bindTarget: (targetId, clear) => {
      if (targetId !== 0) {
        const parent = targetParent.get(targetId);
        if (parent !== undefined)
          touch(parent);
      }
      raw.bindTarget(targetId === 0 ? 0 : rawTarget(targetId), clear);
    },
    readTargetPixels: (targetId) => raw.readTargetPixels(targetId === 0 ? 0 : rawTarget(targetId)),
    deleteTexture: (textureId) => {
      const mapped = texMap.get(textureId);
      if (mapped !== undefined)
        raw.deleteTexture(mapped);
      texMap.delete(textureId);
      texSizes.delete(textureId);
      texMips.delete(textureId);
      texFormats.delete(textureId);
      lastUse.delete(textureId);
      journal.record({ kind: "texture.destroy", id: textureId });
    },
    deleteTarget: (targetId) => {
      const mapped = targetMap.get(targetId);
      if (mapped !== undefined)
        raw.deleteTarget(mapped);
      targetMap.delete(targetId);
      targetParent.delete(targetId);
      journal.record({ kind: "target.destroy", id: targetId });
    },
    createTextureView: (textureId, options) => {
      const rawViewId = raw.createTextureView(rawTex(textureId), options);
      const id = nextView++;
      viewMap.set(id, rawViewId);
      viewParent.set(id, textureId);
      touch(textureId);
      journal.record({
        kind: "view.create",
        id,
        textureId,
        baseMipLevel: options?.baseMipLevel,
        mipLevelCount: options?.mipLevelCount
      });
      return id;
    },
    deleteTextureView: (viewId) => {
      const mapped = viewMap.get(viewId);
      if (mapped !== undefined)
        raw.deleteTextureView(mapped);
      viewMap.delete(viewId);
      viewParent.delete(viewId);
      journal.record({ kind: "view.destroy", id: viewId });
    },
    dispose: () => raw.dispose(),
    installTimer: (handle) => raw.installTimer(handle),
    get adapter() {
      return raw.adapter;
    },
    get device() {
      return raw.device;
    },
    get preferredFormat() {
      return raw.preferredFormat;
    },
    get timer() {
      return raw.timer;
    }
  };
  function applyOp2(op, acc) {
    switch (op.kind) {
      case "texture.create": {
        const rawId = raw.createTexture(op.width, op.height, op.format, op.options);
        texMap.set(op.id, rawId);
        texSizes.set(op.id, { w: op.width, h: op.height });
        texMips.set(op.id, op.options?.mipLevels ?? 1);
        texFormats.set(op.id, op.format);
        touch(op.id);
        acc.textureIds.push(op.id);
        acc.opsReplayed++;
        break;
      }
      case "texture.write": {
        const source = journal.getSource(op.content.ref);
        if (source === null || !gpuSourceAlive(source)) {
          acc.skipped++;
          break;
        }
        raw.copyExternalImageToTexture(rawTex(op.id), source, 0, 0, op.content.width, op.content.height, op.flipY);
        touch(op.id);
        acc.contentOps++;
        acc.opsReplayed++;
        break;
      }
      case "texture.update": {
        const source = journal.getSource(op.content.ref);
        if (source === null || !gpuSourceAlive(source)) {
          acc.skipped++;
          break;
        }
        raw.copyExternalImageToTexture(rawTex(op.id), source, op.x, op.y, op.w, op.h, op.flipY);
        touch(op.id);
        acc.contentOps++;
        acc.opsReplayed++;
        break;
      }
      case "texture.writeMip": {
        const source = journal.getSource(op.content.ref);
        if (source === null || !gpuSourceAlive(source)) {
          acc.skipped++;
          break;
        }
        raw.copyExternalImageToTextureMip(rawTex(op.id), op.level, source, 0, 0, op.content.width, op.content.height, op.flipY);
        touch(op.id);
        acc.contentOps++;
        acc.opsReplayed++;
        break;
      }
      case "view.create": {
        const rawViewId = raw.createTextureView(rawTex(op.textureId), {
          baseMipLevel: op.baseMipLevel,
          mipLevelCount: op.mipLevelCount
        });
        viewMap.set(op.id, rawViewId);
        viewParent.set(op.id, op.textureId);
        touch(op.textureId);
        acc.viewIds.push(op.id);
        acc.opsReplayed++;
        break;
      }
      case "target.create": {
        const rawId = raw.createTarget(rawTex(op.textureId), op.width, op.height, op.depth, op.color, op.depthTextureId !== undefined ? rawTex(op.depthTextureId) : undefined);
        targetMap.set(op.id, rawId);
        targetParent.set(op.id, op.textureId);
        touch(op.textureId);
        acc.targetIds.push(op.id);
        acc.opsReplayed++;
        break;
      }
      default:
        break;
    }
  }
  function restore(keep) {
    seedCounters();
    texMap.clear();
    viewMap.clear();
    targetMap.clear();
    viewParent.clear();
    targetParent.clear();
    texSizes.clear();
    texMips.clear();
    texFormats.clear();
    lastUse.clear();
    const acc = { opsReplayed: 0, contentOps: 0, skipped: 0, textureIds: [], viewIds: [], targetIds: [] };
    if (keep !== undefined) {
      const sel = selectResidentOps(journal.entries(), keep);
      for (const op of sel.ops)
        applyOp2(op, acc);
      return {
        ...acc,
        deferred: { textures: sel.deferredTextures, views: sel.deferredViews, targets: sel.deferredTargets }
      };
    }
    journal.replay((op) => applyOp2(op, acc));
    return { ...acc };
  }
  function ensureResident(resourceId) {
    if (resourceId >= VIEW_ID_BASE2) {
      if (viewMap.has(resourceId))
        return null;
      const sel2 = selectResidentOps(journal.entries(), { viewIds: [resourceId] });
      const acc2 = { opsReplayed: 0, contentOps: 0, skipped: 0, textureIds: [], viewIds: [], targetIds: [] };
      for (const op of sel2.ops)
        applyOp2(op, acc2);
      return { ...acc2 };
    }
    if (texMap.has(resourceId))
      return null;
    const isTexture = journal.entries().some((op) => op.kind === "texture.create" && op.id === resourceId);
    const sel = selectResidentOps(journal.entries(), isTexture ? { textureIds: [resourceId] } : { targetIds: [resourceId] });
    const acc = { opsReplayed: 0, contentOps: 0, skipped: 0, textureIds: [], viewIds: [], targetIds: [] };
    for (const op of sel.ops)
      applyOp2(op, acc);
    return { ...acc };
  }
  function pinnedTextures(pinned) {
    const pin = new Set(pinned?.textureIds ?? []);
    if (pinned?.viewIds !== undefined || pinned?.targetIds !== undefined) {
      for (const op of journal.entries()) {
        if (op.kind === "view.create" && pinned.viewIds?.includes(op.id))
          pin.add(op.textureId);
        else if (op.kind === "target.create" && pinned.targetIds?.includes(op.id))
          pin.add(op.textureId);
      }
    }
    return pin;
  }
  function residencyEntries() {
    const entries = [];
    for (const id of texMap.keys()) {
      const size = texSizes.get(id);
      const bytes = size !== undefined ? estimateTextureBytes(size.w, size.h, texMips.get(id) ?? 1, texFormats.get(id)) : 0;
      entries.push({ id, bytes, lastUse: lastUse.get(id) ?? 0 });
    }
    return entries;
  }
  function residencyStats() {
    const textures = residencyEntries().sort((a, b) => a.lastUse - b.lastUse || a.id - b.id);
    return {
      textures,
      totalBytes: textures.reduce((sum, e) => sum + e.bytes, 0),
      views: [...viewMap.keys()].sort((a, b) => a - b),
      targets: [...targetMap.keys()].sort((a, b) => a - b)
    };
  }
  function evictLRU(options) {
    const budget = options?.budgetBytes ?? Number.POSITIVE_INFINITY;
    const pin = pinnedTextures(options?.pinned);
    const entries = residencyEntries();
    const plan = selectLRUEvictions(entries, budget, pin);
    const evictedViews = [];
    const evictedTargets = [];
    for (const texId of plan.evictIds) {
      for (const [viewId, parent] of viewParent) {
        if (parent === texId && viewMap.has(viewId)) {
          raw.deleteTextureView(viewMap.get(viewId));
          viewMap.delete(viewId);
          viewParent.delete(viewId);
          evictedViews.push(viewId);
        }
      }
      for (const [targetId, parent] of targetParent) {
        if (parent === texId && targetMap.has(targetId)) {
          raw.deleteTarget(targetMap.get(targetId));
          targetMap.delete(targetId);
          targetParent.delete(targetId);
          evictedTargets.push(targetId);
        }
      }
      const mapped = texMap.get(texId);
      if (mapped !== undefined)
        raw.deleteTexture(mapped);
      texMap.delete(texId);
      texSizes.delete(texId);
      texMips.delete(texId);
      texFormats.delete(texId);
      lastUse.delete(texId);
    }
    return {
      textures: plan.evictIds,
      views: evictedViews,
      targets: evictedTargets,
      freedBytes: plan.freedBytes,
      residentBytes: plan.residentBytes,
      residentTextures: [...texMap.keys()].sort((a, b) => a - b)
    };
  }
  return {
    facade,
    get mapping() {
      return texMap;
    },
    rawId(stableId) {
      if (stableId >= VIEW_ID_BASE2)
        return viewMap.get(stableId);
      return texMap.get(stableId) ?? targetMap.get(stableId);
    },
    restore,
    ensureResident,
    evictLRU,
    residencyStats
  };
}
function describeGpuSourceKind2(source) {
  if (typeof ImageBitmap !== "undefined" && source instanceof ImageBitmap)
    return "ImageBitmap";
  if (typeof OffscreenCanvas !== "undefined" && source instanceof OffscreenCanvas)
    return "OffscreenCanvas";
  if (typeof HTMLCanvasElement !== "undefined" && source instanceof HTMLCanvasElement)
    return "HTMLCanvasElement";
  if (typeof HTMLVideoElement !== "undefined" && source instanceof HTMLVideoElement)
    return "HTMLVideoElement";
  if (typeof source === "object" && source !== null) {
    if ("displayWidth" in source && "codedWidth" in source)
      return "VideoFrame";
    if ("getContext" in source)
      return "OffscreenCanvas";
    if ("close" in source && "width" in source)
      return "ImageBitmap";
  }
  return source.constructor?.name ?? "unknown";
}
function gpuSourceAlive(source) {
  if (source === null || source === undefined)
    return false;
  const s = source;
  if (typeof s.width === "number" && typeof s.height === "number") {
    return s.width > 0 && s.height > 0;
  }
  return true;
}

// packages/gl/src/webgpuRenderer.ts
var ERROR_STORM_LIMIT = 3;
var DEFAULT_CLEAR3 = { color: [0.07, 0.08, 0.11, 1], depth: 1 };
async function createWebGpuRenderer(options) {
  const canvas = resolveCanvasAny(options.canvas);
  const storm = createErrorStorm(options.onGpuError);
  const onDeviceLost = (reason) => {
    storm.fatal(`WebGPU device lost (${reason}) — rendering stopped (device-loss pause); the device is gone and every later submit would silently no-op. Re-boot the renderer (auto mode: a WebGL2 re-boot) to continue.`);
  };
  const rawGpu = options.createGPU !== undefined ? await options.createGPU(canvas, storm.handle, onDeviceLost, { antialias: options.antialias === true }) : await createRealGPU(canvas, storm.handle, onDeviceLost, { antialias: options.antialias === true });
  const session = options.resources !== undefined ? createResourceSessionGPU(rawGpu, options.resources) : null;
  const gpu = session !== null ? session.facade : options.journal !== undefined ? withJournalGpu(rawGpu, options.journal) : rawGpu;
  const epoch = createEpoch();
  const layoutGuard = createLayoutGuard();
  const uploads = createUploadScheduler(options.uploads ?? {});
  const transients = createTransientPool();
  const feeds = new Set;
  const builtinValues = createPassBuiltins();
  const writer = createTapeWriter(64);
  const arena = createSliceArena(options.sliceArenaBytes ?? 1 << 16);
  const wgslCtx = createWgpuContext(arena, options.drawRing ?? 1);
  const executor = createGpuExecutor({ gpu, arena, commands: wgslCtx.commands, clears: [], context: wgslCtx, multiDraw: options.multiDraw });
  const [initW, initH] = getCanvasCssSize(canvas);
  const size = signal([initW, initH]);
  const aspect = derive(() => size.value[0] / size.value[1]);
  const time = signal(0);
  const frameCtx = { time: 0, dt: 0, aspect: 1, size: [1, 1], resized: false };
  let pendingPresentRefresh = false;
  const callbacks = [];
  let callbacksVersion = 0;
  let snapshotVersion = -1;
  let callbacksSnapshot = [];
  const startedAt = (options.now ?? defaultNow2)();
  const statsCollector = createStatsCollector(options.now ?? defaultNow2);
  let lastNow = startedAt;
  let running = false;
  let cancelScheduled = null;
  let frameRecorded = false;
  let lastCssWidth = -1;
  let lastCssHeight = -1;
  let dprOpt = options.dpr;
  let lastDpr = canvasDpr(canvas, dprOpt);
  await gpu.configure(canvas.width, canvas.height);
  const clear = options.clear ?? DEFAULT_CLEAR3;
  gpu.setCanvasClearColor(clear.color, clear.depth ?? 1);
  const [startW, startH] = getCanvasCssSize(canvas);
  resize(startW, startH);
  const resizeObserver = observeSize(canvas, options);
  let disposed = false;
  function frame(callback) {
    callbacks.push(callback);
    callbacksVersion++;
    return {
      cancel: () => {
        removeItem2(callbacks, callback);
        callbacksVersion++;
      }
    };
  }
  function command(spec) {
    return compileWgslSpec(spec, wgslCtx);
  }
  function surface(surfaceOptions = {}) {
    const width = surfaceOptions.width ?? 512;
    const height = surfaceOptions.height ?? 512;
    const depth2 = surfaceOptions.depth ?? false;
    const color = surfaceOptions.color ?? DEFAULT_SURFACE_COLOR;
    const format = surfaceOptions.format ?? "canvas";
    const isLayerSurface = surfaceOptions.layerTexture !== undefined;
    if (isLayerSurface) {
      if (surfaceOptions.layer === undefined) {
        throw new Error("rune: surface — layerTexture requires layer (which array layer to attach)");
      }
      if ((surfaceOptions.colors?.length ?? 0) > 0) {
        throw new Error("rune: surface — a layer surface cannot carry MRT extras (the layer axis is attachment-0 only)");
      }
      if (surfaceOptions.samples !== undefined && surfaceOptions.samples > 1) {
        throw new Error("rune: surface — a layer surface cannot be multisampled (the MSAA resolve path is 2D-only)");
      }
      if (format === "canvas") {
        throw new Error("rune: surface — a layer surface cannot use the canvas format (arrays store explicit formats)");
      }
      const info = gpu.textureInfo(surfaceOptions.layerTexture);
      if (info.layers < 1) {
        throw new Error("rune: surface — layerTexture must be an array texture (created with layers)");
      }
      if (surfaceOptions.layer < 0 || surfaceOptions.layer >= info.layers) {
        throw new Error(`rune: surface — layer ${surfaceOptions.layer} out of bounds for ${info.layers} layers`);
      }
      if (info.format !== format) {
        throw new Error(`rune: surface — the layer surface's format '${format}' must match the array texture's storage ('${info.format}')`);
      }
    }
    const textureId = isLayerSurface ? surfaceOptions.layerTexture : gpu.createTexture(width, height, format);
    const extraColors = surfaceOptions.colors ?? [];
    if (extraColors.length > 3) {
      gpu.deleteTexture(textureId);
      throw new Error(`rune: surface — ${extraColors.length} extra color attachments exceeds the 4-target MRT contract (attachment 0 + 3)`);
    }
    const extraTextureIds = extraColors.map((extraFormat) => gpu.createTexture(width, height, extraFormat));
    const requestedSamples = surfaceOptions.samples !== undefined && surfaceOptions.samples > 1 ? surfaceOptions.samples : 1;
    const samples = pickSampleCount(requestedSamples, gpu.supportedSampleCounts());
    if (samples > 1 && surfaceOptions.depthTexture === true) {
      gpu.deleteTexture(textureId);
      for (const extraTextureId of extraTextureIds)
        gpu.deleteTexture(extraTextureId);
      throw new Error("rune: surface — samples > 1 cannot carry depthTexture on WebGPU (the spec has no depth resolve; " + "depth24plus is not a valid resolveTarget). The still-camera A6 harvest needs samples: 1 — " + "or drop depthTexture and let the reuse decline to the feedback fill.");
    }
    const depthTextureId = surfaceOptions.depthTexture === true && depth2 ? gpu.createTexture(width, height, "depth32float") : undefined;
    const targetId = gpu.createTarget(textureId, width, height, depth2, color, depthTextureId, samples, extraTextureIds, surfaceOptions.layer);
    let surfaceDisposed = false;
    const textures = [
      { textureId, width, height },
      ...extraTextureIds.map((extraTextureId) => ({ textureId: extraTextureId, width, height }))
    ];
    const formats = [format === "canvas" ? "canvas" : format, ...extraColors];
    return {
      targetId,
      texture: { textureId, width, height },
      ...textures.length > 1 ? { textures } : {},
      ...surfaceOptions.format !== undefined || extraColors.length > 0 ? { formats } : {},
      ...depthTextureId !== undefined ? { depthTextureId } : {},
      ...samples !== requestedSamples || samples > 1 ? { samples } : {},
      width,
      height,
      pass: (fragment, passOptions = {}) => createPassCommand(fragment, passOptions, targetId, () => [width, height]),
      capture: (command2, captureOptions = {}) => withTarget(command2, targetId, captureOptions.clear !== false),
      read: () => {
        if (surfaceDisposed) {
          return Promise.reject(new Error("rune: surface.read() after dispose — surface already released"));
        }
        return gpu.readTargetPixels(targetId).then((data) => ({ width, height, data }));
      },
      dispose: () => {
        if (surfaceDisposed)
          return;
        surfaceDisposed = true;
        gpu.deleteTarget(targetId);
        if (!isLayerSurface)
          gpu.deleteTexture(textureId);
        for (const extraTextureId of extraTextureIds)
          gpu.deleteTexture(extraTextureId);
        if (depthTextureId !== undefined)
          gpu.deleteTexture(depthTextureId);
      }
    };
  }
  function pass(fragment, passOptions = {}) {
    return createPassCommand(fragment, passOptions, 0, () => {
      const [w, h] = size.peek();
      const dprNow = canvasDpr(canvas, dprOpt);
      return [Math.max(1, Math.round(w * dprNow)), Math.max(1, Math.round(h * dprNow))];
    });
  }
  function createPassCommand(fragment, passOptions, targetId, resolutionSource) {
    const inputs = Object.entries(passOptions.inputs ?? {});
    const declaredNames = new Set;
    for (const m of fragment.matchAll(/var\s+(\w+)\s*:\s*texture_2d(?:_array)?<f32>/g))
      declaredNames.add(m[1]);
    const fedNames = new Set(inputs.map(([name]) => name));
    const missing = [];
    for (const name of declaredNames) {
      if (!fedNames.has(name))
        missing.push(name);
    }
    if (missing.length > 0) {
      throw new Error(`rune: pass — the WGSL declares texture inputs (${[...declaredNames].join(", ")}) but these were not fed: ${missing.join(", ")}; the bind group's id→binding alignment would silently shift`);
    }
    const builtins = scanBuiltins(fragment);
    const uniforms = { ...passOptions.uniforms };
    applyBuiltins(uniforms, builtins, builtinValues, resolutionSource);
    const textures = {};
    for (const [name, ref] of inputs) {
      textures[name] = { textureId: ref.textureId };
    }
    const compiled = compileWgslSpec({
      shader: { wgsl: PASS_VERT_WGSL + fragment },
      uniforms,
      attributes: {
        position: { data: FULLSCREEN_QUAD.positions, size: 2 },
        uv: { data: FULLSCREEN_QUAD.uvs, size: 2 }
      },
      textures,
      count: FULLSCREEN_QUAD.vertexCount
    }, wgslCtx);
    return withTarget(compiled, targetId, passOptions.clear === true);
  }
  function recordIntoWriter(command2, props = {}) {
    command2.record(props, frameCtx, writer);
    statsCollector.addDrawCall();
    frameRecorded = true;
  }
  function setDpr(dpr) {
    if (!(dpr > 0) || !Number.isFinite(dpr))
      return;
    const next = Math.min(8, dpr);
    if (next === dprOpt)
      return;
    dprOpt = next;
    resize(lastCssWidth, lastCssHeight);
  }
  function resize(cssWidth, cssHeight) {
    const dprNow = canvasDpr(canvas, dprOpt);
    if (cssWidth === lastCssWidth && cssHeight === lastCssHeight && dprNow === lastDpr)
      return;
    lastCssWidth = cssWidth;
    lastCssHeight = cssHeight;
    lastDpr = dprNow;
    const bufferWidth = Math.max(1, Math.round(cssWidth * dprNow));
    const bufferHeight = Math.max(1, Math.round(cssHeight * dprNow));
    if (canvas.width !== bufferWidth)
      canvas.width = bufferWidth;
    if (canvas.height !== bufferHeight)
      canvas.height = bufferHeight;
    size.value = [cssWidth, cssHeight];
    pendingPresentRefresh = true;
    gpu.resize(bufferWidth, bufferHeight);
  }
  function step(nowMs2) {
    if (storm.paused)
      return;
    updateFrameContext(nowMs2);
    transients.beginFrame();
    statsCollector.beginFrame();
    try {
      epoch.frame(() => {
        options.transport?.sampleAll();
        for (const feed2 of feeds)
          feed2.sync();
        time.value = frameCtx.time;
        writer.reset();
        writer.emit(OpCode.BeginPass, 0, 0, 0, 0);
        if (snapshotVersion !== callbacksVersion) {
          callbacksSnapshot = [...callbacks];
          snapshotVersion = callbacksVersion;
        }
        for (const callback of callbacksSnapshot)
          callback(frameCtx, recordIntoWriter);
        if (frameRecorded) {
          writer.emit(OpCode.EndPass, 0, 0, 0, 0);
          executor.run(writerView(writer));
        } else {
          writer.reset();
        }
        pendingPresentRefresh = false;
        frameRecorded = false;
        uploads.drain();
        statsCollector.endFrame();
      });
    } catch (error) {
      storm.handle(`frame error: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  function updateFrameContext(nowMs2) {
    frameCtx.time = (nowMs2 - startedAt) / 1000;
    frameCtx.dt = (nowMs2 - lastNow) / 1000;
    frameCtx.aspect = aspect.peek();
    frameCtx.size = size.peek();
    frameCtx.resized = pendingPresentRefresh;
    lastNow = nowMs2;
  }
  function start() {
    if (running)
      return;
    if (storm.paused)
      return;
    running = true;
    scheduleNext();
  }
  function scheduleNext() {
    const request = options.requestFrame ?? defaultRequestFrame;
    cancelScheduled = request((timestamp) => {
      if (!running)
        return;
      step(timestamp);
      scheduleNext();
    });
  }
  function stop() {
    running = false;
    cancelScheduled?.();
    cancelScheduled = null;
  }
  function restart() {
    storm.resume();
    start();
  }
  function observeSize(canvas2, options2) {
    if (options2.observeResize === false)
      return null;
    if (isOffscreenCanvas(canvas2))
      return null;
    if (typeof ResizeObserver === "undefined")
      return null;
    const observer = new ResizeObserver(() => {
      if (canvas2.clientWidth <= 0 || canvas2.clientHeight <= 0)
        return;
      const [cssW, cssH] = getCanvasCssSize(canvas2);
      const verdict = layoutGuard.classify(cssW, cssH);
      if (verdict.verdict !== "apply")
        return;
      resize(verdict.cssWidth, verdict.cssHeight);
    });
    observer.observe(canvas2);
    return observer;
  }
  function feed(feedOptions) {
    const rendererFeed = createRendererFeedGPU(gpu, feedOptions);
    feeds.add(rendererFeed);
    return rendererFeed;
  }
  function dispose() {
    if (disposed)
      return;
    disposed = true;
    stop();
    resizeObserver?.disconnect();
    for (const rendererFeed of feeds)
      rendererFeed.dispose();
    feeds.clear();
    gpu.dispose();
  }
  return { gpu, multiDraw: options.multiDraw ?? true, size, aspect, time, uploads, transients, transport: options.transport ?? null, feed, get info() {
    return statsCollector.snapshot();
  }, restoreResources: session !== null ? (options2) => session.restore(options2?.workingSet) : undefined, ensureResident: session !== null ? (resourceId) => session.ensureResident(resourceId) : undefined, evictLRU: session !== null ? (options2) => session.evictLRU(options2) : undefined, residencyStats: session !== null ? () => session.residencyStats() : undefined, command, pass, surface, frame, resize, setDpr, step, start, stop, restart, dispose };
}
var DEFAULT_SURFACE_COLOR = [0.07, 0.08, 0.11, 1];
function createErrorStorm(report) {
  let count = 0;
  let paused = false;
  return {
    get paused() {
      return paused;
    },
    handle: (message) => {
      if (paused)
        return;
      count++;
      report?.(message);
      if (count >= ERROR_STORM_LIMIT) {
        paused = true;
        report?.(`detected ${count} GPU errors — rendering stopped (storm pause)`);
      }
    },
    fatal: (message) => {
      if (paused)
        return;
      count = ERROR_STORM_LIMIT;
      paused = true;
      report?.(message);
    },
    resume() {
      count = 0;
      paused = false;
    }
  };
}
function defaultRequestFrame(callback) {
  const id = requestAnimationFrame(callback);
  return () => cancelAnimationFrame(id);
}
function defaultNow2() {
  return performance.now();
}
function removeItem2(list, item) {
  const at = list.indexOf(item);
  if (at >= 0)
    list.splice(at, 1);
}

// packages/gl/src/renderer.ts
init_src();
class BackendResolutionError extends Error {
  decision;
  constructor(decision2) {
    super(decision2.message);
    this.name = "BackendResolutionError";
    this.decision = decision2;
  }
}
function createRenderer(options) {
  const order = normalizeOrder(options.backend);
  const pendingSpecs = [];
  const pendingFrames = [];
  const proxies = [];
  let decision2 = null;
  let inner = null;
  let caps = null;
  let statsCollector = null;
  function requireInner(method) {
    if (inner === null) {
      throw new Error(`rune: renderer.${method}() requires .start(). ` + "First await renderer.start(), then create surfaces/textures/passes.");
    }
    return inner;
  }
  return {
    get size() {
      return requireInner("size").size;
    },
    get aspect() {
      return requireInner("aspect").aspect;
    },
    get time() {
      return requireInner("time").time;
    },
    get uploads() {
      return requireInner("uploads").uploads;
    },
    get transients() {
      return requireInner("transients").transients;
    },
    get inner() {
      return inner;
    },
    get backend() {
      return decision2?.chosen ?? null;
    },
    get decision() {
      return decision2;
    },
    get caps() {
      return caps;
    },
    get info() {
      const innerNow = inner;
      if (innerNow === null)
        throw new Error("rune: renderer.info requires .start()");
      return innerNow.info;
    },
    get transport() {
      return options.transport ?? null;
    },
    get multiDraw() {
      return inner !== null && "multiDraw" in inner && inner.multiDraw === true;
    },
    feed(feedOptions) {
      return requireInner("feed").feed(feedOptions);
    },
    texture(w, h, options2) {
      const i = requireInner("texture");
      const mipLevels = options2?.mipLevels ?? 1;
      const maxAnisotropy = options2?.maxAnisotropy;
      const format = options2?.format;
      if ("gl" in i) {
        return i.texture(w, h, { mipLevels, maxAnisotropy, format: glFormatFromTextureFormat(format) });
      }
      const gpu = i.gpu;
      const textureId = gpu.createTexture(w, h, format ?? "rgba8unorm", { mipLevels, maxAnisotropy });
      return makeGpuTextureHandle(gpu, textureId, w, h, mipLevels);
    },
    attachTexture(textureId, width, height, mipLevels = 1) {
      const i = requireInner("attachTexture");
      if ("gl" in i)
        return i.attachTexture(textureId, width, height, mipLevels);
      return makeGpuTextureHandle(i.gpu, textureId, width, height, Math.max(1, mipLevels));
    },
    attachView(viewId, textureId, baseMipLevel = 0, mipLevelCount) {
      const i = requireInner("attachView");
      if ("gl" in i)
        return i.attachView(viewId, textureId, baseMipLevel, mipLevelCount);
      return makeGpuTextureViewHandle(i.gpu, viewId, textureId, baseMipLevel, mipLevelCount);
    },
    restoreResources(options2) {
      const i = requireInner("restoreResources");
      const restore = i.restoreResources;
      return restore !== undefined ? restore.call(i, options2) : null;
    },
    ensureResident(resourceId) {
      const i = requireInner("ensureResident");
      const ensure = i.ensureResident;
      return ensure !== undefined ? ensure.call(i, resourceId) : null;
    },
    evictLRU(options2) {
      const i = requireInner("evictLRU");
      const evict = i.evictLRU;
      return evict !== undefined ? evict.call(i, options2) : null;
    },
    residencyStats() {
      const i = requireInner("residencyStats");
      const stats = i.residencyStats;
      return stats !== undefined ? stats.call(i) : null;
    },
    command(spec) {
      if (inner !== null) {
        assertCovers(spec, decision2, "inner");
        return adaptAndCompile(spec, decision2.chosen, inner);
      }
      pendingSpecs.push(spec);
      const proxy = makeProxyCommand();
      proxies.push({ proxy, spec });
      return proxy;
    },
    pass(fragment, passOptions) {
      return requireInner("pass").pass(fragment, passOptions);
    },
    surface(surfaceOptions) {
      return requireInner("surface").surface(surfaceOptions);
    },
    frame(callback) {
      if (inner !== null)
        return inner.frame(callback);
      pendingFrames.push(callback);
      return { cancel: () => removeItem3(pendingFrames, callback) };
    },
    resize(w, h) {
      if (inner === null)
        return;
      inner.resize(w, h);
    },
    step(now) {
      requireInner("step").step(now);
    },
    async start() {
      if (inner !== null) {
        inner.start();
        return;
      }
      const hardware = await probeHardware(options, order);
      decision2 = resolveBackend({ order, specs: pendingSpecs, hardware });
      if (decision2.chosen === null)
        throw new BackendResolutionError(decision2);
      statsCollector = createStatsCollector(options.now ?? (() => performance.now()));
      inner = decision2.chosen === "webgpu" ? await createWebGpuRenderer({
        canvas: options.canvas,
        clear: options.clear,
        createGPU: options.createGPU,
        onGpuError: options.onGpuError,
        requestFrame: options.requestFrame,
        observeResize: options.observeResize,
        now: options.now,
        journal: options.journal,
        resources: options.resources,
        transport: options.transport,
        multiDraw: options.multiDraw
      }) : createWebGL2Renderer({
        canvas: options.canvas,
        dpr: options.dpr,
        clear: options.clear,
        uploads: options.uploads,
        createGL: options.createGL,
        onGlError: options.onGlError,
        requestFrame: options.requestFrame,
        observeResize: options.observeResize,
        now: options.now,
        journal: options.journal,
        resources: options.resources,
        stats: statsCollector,
        transport: options.transport,
        multiDraw: options.multiDraw
      });
      if ("caps" in inner) {
        caps = inner.caps;
      } else if ("gpu" in inner) {
        const gpu = inner.gpu;
        const adapter = gpu.adapter;
        const device = gpu.device;
        const preferredFormat = gpu.preferredFormat;
        if (adapter !== null) {
          try {
            const query = probeGPUCaps(makeGPUProbe(adapter, preferredFormat, device));
            caps = createCaps(query, () => statsCollector.snapshot());
            const gpuTimer = gpu.timer;
            if (gpuTimer !== null) {
              statsCollector.setGpuTimer(gpuTimer);
            }
          } catch {
            caps = null;
          }
        }
      }
      if (caps && statsCollector) {
        const backendStr = caps.backend;
        const prev = caps;
        caps = {
          has: (f) => prev.has(f),
          format: (f, a) => prev.format(f, a),
          path: (n) => prev.path(n),
          ext: (n) => prev.ext(n),
          stats: () => statsCollector.snapshot(),
          limit: (n) => prev.limit(n),
          get backend() {
            return backendStr;
          },
          invalidate: () => prev.invalidate()
        };
      }
      for (const { proxy, spec } of proxies) {
        const real = adaptAndCompile(spec, decision2.chosen, inner);
        proxy._attach(real);
      }
      for (const cb of pendingFrames)
        inner.frame(cb);
      pendingFrames.length = 0;
      pendingSpecs.length = 0;
      proxies.length = 0;
      inner.start();
    },
    stop() {
      inner?.stop();
    },
    dispose() {
      if (inner === null)
        return;
      const i = inner;
      i.dispose();
    },
    whyBackend() {
      return decision2;
    }
  };
}
function makeGpuTextureHandle(gpu, textureId, w, h, mipLevels) {
  let manuallyDisposed = false;
  const subViews = new Set;
  const handle = {
    textureId,
    width: w,
    height: h,
    mipLevels,
    upload: (source, options) => {
      gpu.texSubImage2D(textureId, 0, 0, w, h, source);
      options?.onProgress?.(1);
      return { progress: 1, cancel: () => {}, done: Promise.resolve() };
    },
    uploadImage: (source, options) => {
      const [sw, sh] = externalImageSize(source);
      gpu.copyExternalImageToTexture(textureId, source, 0, 0, sw, sh, options?.flipY);
    },
    uploadSubImage: (x, y, source, options) => {
      const [sw, sh] = externalImageSize(source);
      gpu.copyExternalImageToTexture(textureId, source, x, y, sw, sh, options?.flipY);
    },
    uploadMip: (level, source, options) => {
      const [sw, sh] = externalImageSize(source);
      gpu.copyExternalImageToTextureMip(textureId, level, source, 0, 0, sw, sh, options?.flipY);
    },
    createView: (viewOptions) => {
      const viewId = gpu.createTextureView(textureId, viewOptions);
      const view = makeGpuTextureViewHandle(gpu, viewId, textureId, viewOptions?.baseMipLevel ?? 0, viewOptions?.mipLevelCount);
      subViews.add(view);
      return view;
    },
    dispose: () => {
      if (manuallyDisposed)
        return;
      manuallyDisposed = true;
      for (const view of subViews)
        view.dispose();
      subViews.clear();
      gpu.deleteTexture(textureId);
    }
  };
  return handle;
}
function makeGpuTextureViewHandle(gpu, viewId, textureId, baseMipLevel, mipLevelCount) {
  let viewDisposed = false;
  return {
    viewId,
    textureId,
    baseMipLevel,
    mipLevelCount,
    dispose: () => {
      if (viewDisposed)
        return;
      viewDisposed = true;
      try {
        gpu.deleteTextureView(viewId);
      } catch {}
    }
  };
}
function normalizeOrder(backend) {
  if (backend === undefined)
    return ["webgpu", "webgl2"];
  if (Array.isArray(backend))
    return backend;
  return [backend];
}
async function probeHardware(options, order) {
  if (options.createGPU !== undefined || options.createGL !== undefined) {
    return {
      webgpu: options.createGPU !== undefined,
      webgl2: options.createGL !== undefined
    };
  }
  const probeGpu = options.probeGpu ?? defaultProbeGpu;
  const probeGl2 = options.probeGl2 ?? defaultProbeGl2;
  return {
    webgpu: order.includes("webgpu") ? await probeGpu() : false,
    webgl2: order.includes("webgl2") ? probeGl2() : false
  };
}
async function defaultProbeGpu() {
  if (typeof navigator === "undefined" || !("gpu" in navigator))
    return false;
  try {
    const adapter = await navigator.gpu.requestAdapter();
    return adapter !== null;
  } catch {
    return false;
  }
}
function defaultProbeGl2() {
  return typeof WebGL2RenderingContext !== "undefined";
}
function assertCovers(spec, decision2, _when) {
  if (decision2.chosen === null)
    return;
  const need = decision2.chosen === "webgpu" ? "wgsl" : "glsl";
  if (!spec.shader[need]) {
    throw lateRejectError(spec, decision2.chosen);
  }
}
function lateRejectError(spec, backend) {
  const hasOther = backend === "webgl2" ? !!spec.shader.wgsl : !!spec.shader.glsl;
  const other = backend === "webgl2" ? "WGSL" : "GLSL";
  const target = backend === "webgl2" ? "GLSL" : "WGSL";
  const id = spec.id ?? "<no id>";
  const altOrder = backend === "webgl2" ? '["webgpu","webgl2"]' : '["webgl2","webgpu"]';
  if (hasOther) {
    return new Error(`Spec "${id}" has only ${other}, while the active backend is ${backend.toUpperCase()} (no ${target}). ` + `Restart with backend=${altOrder} OR add ${target} to the spec.`);
  }
  return new Error(`Spec "${id}" has neither GLSL nor WGSL. Invalid spec — add at least one shader variant.`);
}
function adaptAndCompile(spec, backend, inner) {
  if (backend === "webgpu") {
    return inner.command({
      shader: { wgsl: spec.shader.wgsl },
      uniforms: spec.uniforms,
      attributes: spec.attributes,
      textures: spec.textures,
      pipeline: spec.pipeline,
      count: spec.count,
      instances: spec.instances,
      indices: spec.indices
    });
  }
  return inner.command({
    shader: { glsl: spec.shader.glsl },
    pipeline: spec.pipeline,
    attributes: spec.attributes,
    uniforms: spec.uniforms,
    textures: spec.textures,
    count: spec.count,
    instances: spec.instances,
    indices: spec.indices
  });
}
function makeProxyCommand() {
  let real = null;
  let lastPropsValue = undefined;
  const proxy = {
    id: -1,
    record(props, frameCtx, writer) {
      if (real === null) {
        throw new Error("rune: command.record() called before renderer.start(). First await renderer.start().");
      }
      real.record(props, frameCtx, writer);
      lastPropsValue = props;
    },
    get lastProps() {
      return lastPropsValue;
    },
    set lastProps(v) {
      lastPropsValue = v;
    },
    _attach(realCmd) {
      real = realCmd;
      proxy.id = realCmd.id;
    }
  };
  return proxy;
}
function removeItem3(list, item) {
  const at = list.indexOf(item);
  if (at >= 0)
    list.splice(at, 1);
}
// packages/gl/src/device.ts
var REDUCE_GLSL_VS = `#version 300 es
layout(location=0) in vec2 a_q;
void main() { gl_Position = vec4(a_q, 0.0, 1.0); }`;
var REDUCE_GLSL_FS = `#version 300 es
precision highp float;
uniform sampler2D u_src;
out vec4 o;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy) * 2;
  ivec2 d = textureSize(u_src, 0);
  int x0 = min(p.x, d.x - 1);
  int x1 = min(p.x + 1, d.x - 1);
  int y0 = min(p.y, d.y - 1);
  int y1 = min(p.y + 1, d.y - 1);
  float a = texelFetch(u_src, ivec2(x0, y0), 0).r;
  float b = texelFetch(u_src, ivec2(x1, y0), 0).r;
  float c = texelFetch(u_src, ivec2(x0, y1), 0).r;
  float dd = texelFetch(u_src, ivec2(x1, y1), 0).r;
  o = vec4(max(max(a, b), max(c, dd)), 0.0, 0.0, 1.0);
}`;
var HARVEST_GLSL_FS = `#version 300 es
precision highp float;
uniform sampler2D u_src;
out vec4 o;
void main() {
  o = vec4(texelFetch(u_src, ivec2(gl_FragCoord.xy), 0).r, 0.0, 0.0, 1.0);
}`;
var COMPACT_WGSL = `
struct CompactParams { words: vec4<u32> }
@group(0) @binding(0) var<uniform> params: CompactParams;
@group(0) @binding(1) var<storage, read_write> scene: array<u32>;
@group(0) @binding(3) var<storage, read_write> args: array<u32>;
var<workgroup> scan: array<u32, 64>;
var<workgroup> tally: array<atomic<u32>, 3>;
var<workgroup> keys: array<u32, 2048>;
var<workgroup> wgDrawn: u32;
@compute @workgroup_size(64)
fn compact(@builtin(local_invocation_id) lid: vec3<u32>, @builtin(workgroup_id) wid: vec3<u32>) {
  // ONE workgroup — the stability law: the tile loop runs in ascending
  // order, so the running base + the in-tile stable scan produce exactly
  // the serial loop's list (the dispatch has always been 1 workgroup)
  if (wid.x != 0u) { return; }
  let t = lid.x;
  let n = params.words.x;        // the record count
  let flagsOff = params.words.z; // the compact's source region (hist-aware)
  // words.y — the indexCount (thread 0 forwards it to the args);
  // words.w — the boot-time occluder count, carried for diagnostics only
  if (t < 3u) { atomicStore(&tally[t], 0u); }
  var base = 0u;                 // the running visible count (tiles done)
  var myF = 0u; var myO = 0u; var myS = 0u; // per-lane verdict tallies
  for (var b = 0u; b < n; b = b + 64u) {
    let i = b + t;
    var vis = 0u;
    if (i < n) {
      // Task 201 — THE HIST DECODE: the read region may carry the
      // hysteresis encoding (verdict | streak<<8 | bucket<<16); the raw
      // flags carry streak 0, so ONE mask answers both — byte-identical
      // for the raw vocabulary (1..4)
      let f = scene[flagsOff + i] & 0xFFu;
      if (f == 1u || f == 4u) {
        vis = 1u;
        if (f == 4u) { myS = myS + 1u; }
      } else if (f == 2u) {
        myF = myF + 1u;
      } else if (f == 3u) {
        myO = myO + 1u;
      }
    }
    scan[t] = vis;
    workgroupBarrier();
    // THE HILLIS-STEELE INCLUSIVE SCAN (6 doubling steps; read → barrier
    // → add keeps every step ordered — the classic in-place spelling)
    var d = 1u;
    loop {
      if (d >= 64u) { break; }
      var left = 0u;
      if (t >= d) { left = scan[t - d]; }
      workgroupBarrier();
      if (t >= d) { scan[t] = scan[t] + left; }
      workgroupBarrier();
      d = d << 1u;
    }
    // the scatter: EXCLUSIVE prefix = inclusive − predicate; the running
    // base + that IS the record's global index-order rank — the list is
    // byte-identical to the serial spelling, by construction
    if (vis == 1u) { scene[base + scan[t] - 1u] = i; }
    base = base + scan[63];
    workgroupBarrier(); // scan[63] read by all before the next tile's writes
  }
  atomicAdd(&tally[0], myF);
  atomicAdd(&tally[1], myO);
  atomicAdd(&tally[2], myS);
  workgroupBarrier();
  if (t == 0u) {
    // the stats block: drawn = ALL visible records — the accounting
    // invariant frustum + occluded + drawn === n (the GL CPU-sweep twin
    // counts from 0)
    args[0u] = base;
    args[1u] = atomicLoad(&tally[0]);
    args[2u] = atomicLoad(&tally[1]);
    args[3u] = atomicLoad(&tally[2]);
    // drawIndexedIndirect at byte 32: [indexCount, instanceCount,
    // firstIndex, baseVertex, firstInstance] — words 8..12
    args[8u] = params.words.y;
    args[9u] = base;
  }
}
@compute @workgroup_size(64)
fn order(@builtin(local_invocation_id) lid: vec3<u32>) {
  let t = lid.x;
  // the compact's drawn count — a storage read is MAY-be-non-uniform to
  // WGSL's analysis; workgroupUniformLoad (its own barrier) makes the
  // early return uniform, keeping every barrier below legal
  if (t == 0u) { wgDrawn = args[0u]; }
  let drawn = workgroupUniformLoad(&wgDrawn);
  if (drawn == 0u || drawn > 2048u) { return; } // the honest cap — index order stays (the default workgroup-storage limit is 16 KB: 2048 keys + the scan = 8.5 KB, half of it)
  var pad = 1u;
  loop { if (pad >= drawn) { break; } pad = pad << 1u; }
  // load: (bucket << 24) | recordIndex — the bucket from the verdict
  // word's bits 16..23 (the compact's own source region); the padding
  // key 0xFFFFFFFF sorts last and never writes back
  var i = t;
  loop {
    if (i >= pad) { break; }
    if (i < drawn) {
      let rec = scene[i];
      keys[i] = (((scene[params.words.z + rec] >> 16u) & 0xFFu) << 24u) | rec;
    } else {
      keys[i] = 0xFFFFFFFFu;
    }
    i = i + 64u;
  }
  workgroupBarrier();
  // THE BITONIC NETWORK: k grows the block, j halves the partner stride;
  // every element sits in EXACTLY ONE pair per stage and the pair's LOWER
  // slot's lane swaps both ends, so a stage carries no cross-lane hazard —
  // one barrier per stage. Unique keys ⇒ a strict total order ⇒ the
  // network needs no stability argument
  var k = 2u;
  loop {
    if (k > pad) { break; }
    var j = k >> 1u;
    loop {
      if (j == 0u) { break; }
      var i2 = t;
      loop {
        if (i2 >= pad) { break; }
        let p = i2 ^ j;
        if (p > i2) {
          let a = keys[i2];
          let b = keys[p];
          let asc = (i2 & k) == 0u;
          let swap = select(b > a, b < a, asc);
          if (swap) { keys[i2] = b; keys[p] = a; }
        }
        i2 = i2 + 64u;
      }
      workgroupBarrier();
      j = j >> 1u;
    }
    k = k << 1u;
  }
  // store: plain indices back — the draw's list indirection reads
  // scene[ii] as the record, zero shader changes downstream
  var i3 = t;
  loop {
    if (i3 >= drawn) { break; }
    scene[i3] = keys[i3] & 0xFFFFFFu;
    i3 = i3 + 64u;
  }
}`;
var HYST_WGSL = `
struct HystParams { words: vec4<u32> }
@group(0) @binding(0) var<uniform> params: HystParams;
@group(0) @binding(1) var<storage, read_write> scene: array<u32>;
@compute @workgroup_size(64)
fn hysteresis(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= params.words.x) { return; }
  let raw = scene[params.words.y + i];
  if (params.words.w == 0u) {
    // the identity gate: hist = raw (streak 0) — the no-hysteresis frame
    scene[params.words.z + i] = raw;
    return;
  }
  let prev = scene[params.words.z + i];
  // Task 218 — the streak cap is 31 (the byte field's own encoding limit;
  // was 15 — the walker's field report «боксы мерцают» needed K=24: the
  // silhouette-edge churn bursts run up to ~23 frames and blew through
  // every K ≤ 15; the cap rides the byte, no layout change)
  let streak = min((prev >> 8u) & 0xFFu, 31u);
  // Task 209 — THE MASKED DECODE + THE BUCKET CARRY: the raw word's bits
  // 16..23 carry the depth bucket the cull packed (the order entry's
  // sort key); the fold must test the VERDICT BYTE, and its write must
  // CARRY the bucket through — the hist region is the compact's source,
  // and the near-first order must survive the temporal fold
  if ((raw & 0xFFu) == 3u) {
    let s = min(streak + 1u, 31u);
    let K = (params.words.w >> 8u) & 0xFFu;
    let verdict = select(1u, 3u, s >= K);
    scene[params.words.z + i] = verdict | (s << 8u) | (raw & 0xFFFF0000u);
  } else {
    // visible/frustum/straddle show immediately; the streak resets —
    // the verbatim copy carries the bucket's bits untouched
    scene[params.words.z + i] = raw;
  }
}
`;
var HYST_GLSL = `#version 300 es
layout(location=0) in float a_flag;  // the culler's RAW verdict (1..4)
layout(location=1) in float a_prev;  // the previous ENCODED history word
uniform vec4 u_misc;                 // x: the gate, y: K frames
out float v_flag;
void main() {
  float raw = a_flag;
  if (u_misc.x < 0.5) {
    v_flag = raw; // the identity gate — byte-identical to the raw verdict
  } else {
    // decode: verdict = floor(word); streak = fract(word) * 32 (the 1/32
    // steps are EXACT binary fractions — lossless in f32, the CPU kit's
    // own encoding contract)
    float verdict = floor(a_prev);
    float streak = (a_prev - verdict) * 32.0;
    if (raw == 3.0) {
      // Task 218 — the twin of the WGSL cap raise: 31 (the 1/32 encoding's
      // own ceiling — streak/32 with streak=32 would collide with the next
      // integer verdict; 31 is exact and lossless)
      streak = min(streak + 1.0, 31.0);
      verdict = streak >= u_misc.y ? 3.0 : 1.0;
    } else {
      streak = 0.0;
      verdict = raw;
    }
    v_flag = verdict + streak / 32.0;
  }
  gl_Position = vec4(0.0, 0.0, 0.0, 1.0);
}`;
var QUAD_LIST = new Float32Array([-1, -1, 1, -1, -1, 1, 1, -1, 1, 1, -1, 1]);
var QUAD_STRIP = new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]);
var WG_USAGE = { STORAGE: 128, INDIRECT: 256, COPY_SRC: 4, COPY_DST: 8 };
function attachDepthPass(device, spec) {
  const program = device.program({ depth: { test: "less", write: true }, cull: "back", wg: spec.shaders.wg, gl: spec.shaders.gl });
  const block = new Float32Array(16);
  const indexCount = spec.mesh.indices !== undefined ? spec.mesh.indices.length : 36;
  return {
    run(call) {
      const occluders = call.occluders !== undefined ? Math.max(0, Math.min(spec.scene.total, call.occluders | 0)) : spec.scene.occluders;
      block.set(call.camera.mvp, 0);
      device.drawInstanced({
        target: spec.pyramid.zTarget,
        clear: true,
        program,
        geometry: spec.mesh,
        records: spec.scene,
        uniforms: block,
        instances: occluders,
        indexCount: call.indexCount ?? indexCount
      });
    }
  };
}
function attachOcclusionPass(device, spec) {
  const culler = device.occlusionCuller(spec.scene, spec.pyramid, {
    wgsl: spec.kernel.wg.code,
    glsl: spec.kernel.gl,
    entry: spec.kernel.wg.entry,
    lanes: spec.kernel.lanes,
    uniformBytes: spec.kernel.wg.uniformBytes
  });
  const block = new Float32Array(20);
  return {
    run(call) {
      block.set(call.camera.mvp, 0);
      block[16] = call.gate === false ? 0 : 1;
      culler.run(block);
    }
  };
}
function attachVisiblePass(device, spec) {
  const program = device.program({ depth: { test: "less", write: true }, cull: "back", wg: spec.shaders.wg, gl: spec.shaders.gl });
  const block = new Float32Array(28);
  const indexCount = spec.mesh.indices !== undefined ? spec.mesh.indices.length : 36;
  const surf = spec.surface ?? null;
  function targetHeight(targetId) {
    if (targetId === 0)
      return device.canvas.height;
    if (surf !== null && targetId === surf.targetId)
      return surf.height;
    return surf !== null ? surf.height : device.canvas.height;
  }
  return {
    run(call) {
      const light = call.light !== undefined ? call.light : [0.5, 0.8, 0.35];
      block.set(call.camera.mvp, 0);
      block[16] = targetHeight(call.target);
      block[20] = light[0];
      block[21] = light[1];
      block[22] = light[2];
      block[23] = 0;
      block[24] = call.camera.eye[0];
      block[25] = call.camera.eye[1];
      block[26] = call.camera.eye[2];
      block[27] = 1;
      device.drawVisible({
        target: call.target,
        clear: call.clear ?? true,
        program,
        geometry: spec.mesh,
        records: spec.scene,
        uniforms: block,
        indexCount: call.indexCount ?? indexCount,
        order: call.order === true
      });
    }
  };
}
function attachDebugStrip(device, spec) {
  const program = device.program({ depth: { test: "always", write: false }, wg: spec.shaders.wg, gl: spec.shaders.gl });
  const block = new Float32Array(8);
  const pyr = spec.pyramid;
  return {
    run(call) {
      const w = 2 / pyr.levels;
      const offsets = pyr.offsets ?? [];
      for (let L = 0;L < pyr.levels; L++) {
        block[0] = -1 + L * w + 0.01;
        block[1] = -0.97;
        block[2] = -1 + (L + 1) * w - 0.01;
        block[3] = -0.55;
        block[4] = offsets[L] ?? 0;
        block[5] = pyr.dims[L].w;
        block[6] = pyr.dims[L].h;
        block[7] = 0;
        device.drawQuad({ target: call.target, clear: false, program, pyramid: pyr, level: L, uniforms: block });
      }
    }
  };
}
function attachHistoryPass(device, spec) {
  const setProg = device.program({ depth: { test: "less", write: true }, cull: "back", wg: spec.shaders.wg, gl: spec.shaders.gl });
  const fillProg = device.program({ depth: { test: "less", write: true }, cull: "back", wg: spec.fill.wg, gl: spec.fill.gl });
  const setBlock = new Float32Array(16);
  const fillBlock = new Float32Array(16);
  const indexCount = spec.mesh.indices !== undefined ? spec.mesh.indices.length : 36;
  return {
    run(call) {
      const occluders = call.occluders !== undefined ? Math.max(0, Math.min(spec.scene.total, call.occluders | 0)) : spec.scene.occluders;
      const count = call.indexCount ?? indexCount;
      fillBlock.set(call.camera.mvp, 0);
      if (call.gate === true) {
        setBlock.set(call.camera.mvp, 0);
        device.drawVisible({
          target: spec.pyramid.zTarget,
          clear: spec.noClear !== true,
          program: setProg,
          geometry: spec.mesh,
          records: spec.scene,
          uniforms: setBlock,
          indexCount: count
        });
        device.drawInstanced({
          target: spec.pyramid.zTarget,
          clear: false,
          program: fillProg,
          geometry: spec.mesh,
          records: spec.scene,
          uniforms: fillBlock,
          instances: occluders,
          indexCount: count
        });
      } else {
        device.drawInstanced({
          target: spec.pyramid.zTarget,
          clear: spec.noClear !== true,
          program: fillProg,
          geometry: spec.mesh,
          records: spec.scene,
          uniforms: fillBlock,
          instances: occluders,
          indexCount: count
        });
      }
    }
  };
}
function attachFeedbackPass(device, spec) {
  const program = device.program({ depth: { test: "less", write: true }, cull: "back", wg: spec.shaders.wg, gl: spec.shaders.gl });
  const block = new Float32Array(16);
  const indexCount = spec.mesh.indices !== undefined ? spec.mesh.indices.length : 36;
  return {
    run(call) {
      block.set(call.camera.mvp, 0);
      device.drawInstanced({
        target: spec.pyramid.zTarget,
        clear: spec.noClear !== true,
        program,
        geometry: spec.mesh,
        records: spec.scene,
        uniforms: block,
        instances: spec.scene.total,
        indexCount: call.indexCount ?? indexCount
      });
    }
  };
}
function attachHizScene(device, spec) {
  const pyr = spec.pyramid.build !== undefined ? spec.pyramid : device.pyramid(spec.pyramid.width, spec.pyramid.height);
  const surf = spec.surface !== undefined ? device.surface(spec.surface.width, spec.surface.height, { depth: true }) : null;
  const depth2 = device.depthPass({ scene: spec.scene, mesh: spec.geometry, shaders: spec.shaders.z, pyramid: pyr });
  const occl = device.occlusionPass({ scene: spec.scene, pyramid: pyr, kernel: spec.shaders.cull });
  const hist = spec.shaders.hist !== undefined ? device.historyPass({ scene: spec.scene, mesh: spec.geometry, pyramid: pyr, shaders: spec.shaders.hist, fill: spec.shaders.z }) : null;
  const smooth = spec.scene.histWord !== null ? device.hysteresisPass({ scene: spec.scene, frames: spec.hysteresisFrames ?? 3 }) : null;
  const color = device.visiblePass({ scene: spec.scene, mesh: spec.geometry, shaders: spec.shaders.color, surface: surf ?? undefined });
  const strip = device.debugStrip({ pyramid: pyr, shaders: spec.shaders.panel });
  const baseLight = spec.light !== undefined ? [spec.light[0] ?? 0.5, spec.light[1] ?? 0.8, spec.light[2] ?? 0.35] : [0.5, 0.8, 0.35];
  function frame(call) {
    const occluders = call.occluders !== undefined ? Math.max(0, Math.min(spec.scene.total, call.occluders | 0)) : spec.scene.occluders;
    const light = call.light !== undefined ? call.light : baseLight;
    if (hist !== null && call.history === true) {
      hist.run({ camera: call.camera, occluders, gate: true });
    } else {
      depth2.run({ camera: call.camera, occluders });
    }
    pyr.build();
    occl.run({ camera: call.camera, gate: call.culling !== false });
    if (smooth !== null)
      smooth.run({ gate: call.hysteresis === true });
    color.run({ target: call.target, camera: call.camera, light, clear: call.clear });
    if (call.pyramidView === true)
      strip.run({ target: call.target });
  }
  return {
    frame,
    readStats: () => device.readCullStats(spec.scene),
    readVerdicts: () => device.readVerdicts(spec.scene),
    pyramid: pyr,
    surface: surf,
    scene: spec.scene
  };
}
async function createDevice(options) {
  const onError = options.onError;
  const color = options.clear?.color ?? [0.07, 0.08, 0.11, 1];
  const clear = {
    color: [color[0] ?? 0.07, color[1] ?? 0.08, color[2] ?? 0.11, color[3] ?? 1],
    depth: options.clear?.depth ?? 1
  };
  const liveDpr = typeof window !== "undefined" ? window.devicePixelRatio ?? 1 : 1;
  const dprOverride = options.dprCap !== undefined && liveDpr > options.dprCap ? options.dprCap : undefined;
  const observeResize = options.observeResize !== false;
  const drawRing = options.drawRing ?? 4;
  if (options.backend === "webgpu") {
    const createWg = options.createWgRenderer ?? createWebGpuRenderer;
    let renderer2 = null;
    let lastError = null;
    for (let attempt = 0;attempt < 4 && renderer2 === null; attempt++) {
      try {
        renderer2 = await createWg({
          canvas: options.canvas,
          dpr: dprOverride,
          clear: { color: clear.color, depth: clear.depth },
          onGpuError: onError,
          antialias: options.antialias === true,
          observeResize,
          multiDraw: false,
          drawRing
        });
      } catch (error) {
        lastError = error;
        await new Promise((r) => setTimeout(r, 900));
      }
    }
    if (renderer2 === null)
      throw lastError instanceof Error ? lastError : new Error("rune: the WebGPU renderer refused to boot");
    return createWgDevice(renderer2, options, clear);
  }
  const createGl = options.createGlRenderer ?? createWebGL2Renderer;
  const renderer = createGl({
    canvas: options.canvas,
    dpr: dprOverride,
    clear: { color: clear.color, depth: clear.depth },
    onGlError: onError,
    observeResize,
    multiDraw: false,
    drawRing
  });
  return createGlDevice(renderer, options, clear);
}
function adapterInfoOf(renderer) {
  try {
    const info = renderer.gpu?.adapter?.info;
    if (info === undefined || info === null)
      return "";
    return `${info.description ?? ""} ${info.architecture ?? ""} ${info.vendor ?? ""}`;
  } catch {
    return "";
  }
}
function createWgDevice(renderer, options, clear) {
  const gpu = renderer.gpu;
  const onInfo = options.onInfo;
  const adapterInfo = adapterInfoOf(renderer);
  const software = /swiftshader|software|llvmpipe|basic render/i.test(adapterInfo);
  let arenaCursor = 0;
  let pipelineSeq = 0;
  const scenes = new Map;
  const wgPrograms = new Map;
  function allocUniforms(bytes) {
    const offset = arenaCursor;
    gpu.uploadUniforms(offset, bytes);
    arenaCursor += Math.max(256, Math.ceil(bytes.byteLength / 256) * 256);
    return offset;
  }
  function scene(layout) {
    const histWord = layout.histWord ?? null;
    if (histWord !== null && histWord + layout.total > layout.words.length) {
      throw new Error(`rune: the scene's hist region [${histWord}..${histWord + layout.total}) outruns the words array (${layout.words.length} words) — declare the [list | flags | hist | records] layout`);
    }
    const handle = {
      total: layout.total,
      occluders: layout.occluders,
      stride: layout.stride ?? 12,
      fields: { center: layout.fields?.center ?? 0, half: layout.fields?.half ?? 3 },
      histWord,
      updateRecords(ranges) {
        let uploaded = 0;
        for (const r of ranges) {
          if (r.end <= r.start)
            continue;
          const start = Math.max(0, r.start - (r.start & 3));
          const end = Math.min(r.end, layout.words.byteLength);
          if (end - start <= 0)
            continue;
          gpu.writeExternalBuffer(bufferId, layout.words.subarray(start >> 2, end >> 2), start, end - start);
          uploaded += end - start;
        }
        return uploaded;
      }
    };
    const bufferId = gpu.createExternalBuffer(layout.words.byteLength, WG_USAGE.STORAGE | WG_USAGE.COPY_DST | WG_USAGE.COPY_SRC);
    gpu.writeExternalBuffer(bufferId, layout.words);
    const argsId = gpu.createExternalBuffer(64, WG_USAGE.STORAGE | WG_USAGE.INDIRECT | WG_USAGE.COPY_SRC);
    const placeholderId = gpu.createExternalBuffer(16, WG_USAGE.STORAGE);
    const compactBlock = new Float32Array(4);
    const compactU32 = new Uint32Array(compactBlock.buffer);
    compactU32[0] = layout.total;
    compactU32[1] = 36;
    compactU32[2] = histWord ?? layout.flagsWord;
    compactU32[3] = layout.occluders;
    const compactId = gpu.createCompute(COMPACT_WGSL, 16, [bufferId, placeholderId, argsId]);
    scenes.set(handle, { handle, bufferId, argsId, compactId, compactBlock, compactU32, flagsWord: layout.flagsWord, words: layout.words, recordsWord: layout.recordsWord });
    return handle;
  }
  function pyramid(w, h) {
    const dims = [{ w, h }];
    let cw = w, ch = h;
    for (;; ) {
      cw = Math.max(1, Math.ceil(cw / 2));
      ch = Math.max(1, Math.ceil(ch / 2));
      dims.push({ w: cw, h: ch });
      if (cw === 1 && ch === 1)
        break;
    }
    const offsets = [0];
    for (let L = 1;L < dims.length; L++)
      offsets.push(offsets[L - 1] + dims[L - 1].w * dims[L - 1].h);
    const words = offsets[offsets.length - 1] + dims[dims.length - 1].w * dims[dims.length - 1].h;
    const zTexId = gpu.createTexture(w, h, "r32float");
    const zDepthId = gpu.createTexture(w, h, "depth32float");
    const zTarget = gpu.createTarget(zTexId, w, h, true, [1, 1, 1, 1], zDepthId);
    const storageId = gpu.createExternalBuffer(words * 4, WG_USAGE.STORAGE | WG_USAGE.COPY_DST | WG_USAGE.COPY_SRC);
    let REDUCE = "";
    for (let L = 1;L < dims.length; L++) {
      const wi = dims[L - 1], wo = dims[L];
      const oi = offsets[L - 1], oo = offsets[L];
      REDUCE += `
@compute @workgroup_size(64)
fn reduceL${L}(@builtin(global_invocation_id) gid: vec3<u32>) {
  let t = gid.x;
  if (t >= ${wo.w * wo.h}u) { return; }
  let x = t % ${wo.w}u;
  let y = t / ${wo.w}u;
  let x0 = min(x * 2u, ${wi.w - 1}u);
  let x1 = min(x * 2u + 1u, ${wi.w - 1}u);
  let y0 = min(y * 2u, ${wi.h - 1}u);
  let y1 = min(y * 2u + 1u, ${wi.h - 1}u);
  let a = pyramid[${oi}u + y0 * ${wi.w}u + x0];
  let b = pyramid[${oi}u + y0 * ${wi.w}u + x1];
  let c = pyramid[${oi}u + y1 * ${wi.w}u + x0];
  let d = pyramid[${oi}u + y1 * ${wi.w}u + x1];
  pyramid[${oo}u + t] = max(max(a, b), max(c, d));
}
`;
    }
    const gridX = Math.ceil(w / 64), gridY = Math.ceil(h / 64);
    const regionTops = gridX * gridY;
    const storeFn = (L) => {
      if (L >= dims.length)
        return `fn st${L}(x: u32, y: u32, v: f32) { }`;
      const d = dims[L];
      return `fn st${L}(x: u32, y: u32, v: f32) { if (x < ${d.w}u && y < ${d.h}u) { pyramid[${offsets[L]}u + y * ${d.w}u + x] = v; } }`;
    };
    const SPD_BODY = `
fn mx4(a: f32, b: f32, c: f32, d: f32) -> f32 { return max(max(a, b), max(c, d)); }
fn st0(x: u32, y: u32, v: f32) { if (x < ${w}u && y < ${h}u) { pyramid[y * ${w}u + x] = v; } }
${storeFn(1)}
${storeFn(2)}
${storeFn(3)}
${storeFn(4)}
${storeFn(5)}
${dims.length > 6 ? `fn st6(x: u32, y: u32, v: f32) { pyramid[${offsets[6]}u + y * ${gridX}u + x] = v; }` : "fn st6(x: u32, y: u32, v: f32) { }"}
var<workgroup> smem: array<array<f32, 16>, 16>;
@compute @workgroup_size(256)
fn spd(@builtin(workgroup_id) wgid: vec3<u32>, @builtin(local_invocation_index) lid: u32) {
  let wx = wgid.x % ${gridX}u;
  let wy = wgid.x / ${gridX}u;
  let ox = wx * 64u;
  let oy = wy * 64u;
  let x = lid & 15u;
  let y = lid >> 4u;
  // ── mip1's 32×32 (4 quads per thread) + the region's own mip0 words ──
  var v: vec4<f32>;
  for (var s = 0u; s < 4u; s = s + 1u) {
    let ax = ox + 2u * x + 32u * (s & 1u);
    let ay = oy + 2u * y + 32u * (s >> 1u);
    let a = zAt(ax, ay);
    let b = zAt(ax + 1u, ay);
    let c = zAt(ax, ay + 1u);
    let d = zAt(ax + 1u, ay + 1u);
    st0(ax, ay, a); st0(ax + 1u, ay, b); st0(ax, ay + 1u, c); st0(ax + 1u, ay + 1u, d);
    v[s] = mx4(a, b, c, d);
  }
  st1(wx * 32u + x, wy * 32u + y, v.x);
  st1(wx * 32u + x + 16u, wy * 32u + y, v.y);
  st1(wx * 32u + x, wy * 32u + y + 16u, v.z);
  st1(wx * 32u + x + 16u, wy * 32u + y + 16u, v.w);
  // ── mip2's 16×16: the four 8×8 quadrants through the shared cascade ──
  for (var s = 0u; s < 4u; s = s + 1u) {
    smem[x][y] = v[s];
    workgroupBarrier();
    if (lid < 64u) {
      let u = lid & 7u;
      let t = lid >> 3u;
      let m2 = mx4(smem[2u * u][2u * t], smem[2u * u + 1u][2u * t], smem[2u * u][2u * t + 1u], smem[2u * u + 1u][2u * t + 1u]);
      st2(wx * 16u + u + 8u * (s & 1u), wy * 16u + t + 8u * (s >> 1u), m2);
      v[s] = m2;
    }
    workgroupBarrier();
  }
  // ── the 16×16 mip2 assembled in shared (the four 8×8 quadrants) ──
  if (lid < 64u) {
    let u = lid & 7u;
    let t = lid >> 3u;
    smem[u][t] = v.x;
    smem[u + 8u][t] = v.y;
    smem[u][t + 8u] = v.z;
    smem[u + 8u][t + 8u] = v.w;
  }
  workgroupBarrier();
  // ── mip3 8×8 (64 lanes) → mip4 4×4 (16 lanes) → mip5 2×2 + the region
  //    top (lane 0): read | barrier | write | barrier — the in-place
  //    prefix overwrite is race-free (the counts strictly descend). The
  //    lane budgets are the GRIDS' own: mip3 is 8×8 = 64 texels (p,q ∈
  //    [0,8)), mip4 is 4×4 = 16 (p,q ∈ [0,4)) — an under-budgeted phase
  //    leaves STALE holes the parity gate cannot see at a static camera
  //    (the previous complete build wrote the same values there)
  if (lid < 64u) {
    let p = lid & 7u;
    let q = lid >> 3u;
    let m3 = mx4(smem[2u * p][2u * q], smem[2u * p + 1u][2u * q], smem[2u * p][2u * q + 1u], smem[2u * p + 1u][2u * q + 1u]);
    st3(wx * 8u + p, wy * 8u + q, m3);
    v.x = m3;
  }
  workgroupBarrier();
  if (lid < 64u) {
    let p = lid & 7u;
    let q = lid >> 3u;
    smem[p][q] = v.x;
  }
  workgroupBarrier();
  if (lid < 16u) {
    let p = lid & 3u;
    let q = lid >> 2u;
    let m4 = mx4(smem[2u * p][2u * q], smem[2u * p + 1u][2u * q], smem[2u * p][2u * q + 1u], smem[2u * p + 1u][2u * q + 1u]);
    st4(wx * 4u + p, wy * 4u + q, m4);
    v.x = m4;
  }
  workgroupBarrier();
  if (lid < 16u) {
    let p = lid & 3u;
    let q = lid >> 2u;
    smem[p][q] = v.x;
  }
  workgroupBarrier();
  if (lid == 0u) {
    let a5 = mx4(smem[0u][0u], smem[1u][0u], smem[0u][1u], smem[1u][1u]);
    let b5 = mx4(smem[2u][0u], smem[3u][0u], smem[2u][1u], smem[3u][1u]);
    let c5 = mx4(smem[0u][2u], smem[1u][2u], smem[0u][3u], smem[1u][3u]);
    let d5 = mx4(smem[2u][2u], smem[3u][2u], smem[2u][3u], smem[3u][3u]);
    st5(wx * 2u, wy * 2u, a5);
    st5(wx * 2u + 1u, wy * 2u, b5);
    st5(wx * 2u, wy * 2u + 1u, c5);
    st5(wx * 2u + 1u, wy * 2u + 1u, d5);
    st6(wx, wy, mx4(a5, b5, c5, d5));
  }
}
`;
    const SPD_TILE = `
fn zAt(x: u32, y: u32) -> f32 {
  return textureLoad(zTex, vec2<i32>(vec2<u32>(min(x, ${w - 1}u), min(y, ${h - 1}u))), 0).r;
}
${SPD_BODY}`;
    const SPD_DEPTH = `
fn zAt(x: u32, y: u32) -> f32 {
  return textureLoad(zDepth, vec2<i32>(vec2<u32>(min(x, ${w - 1}u), min(y, ${h - 1}u))), 0);
}
${SPD_BODY}`;
    let TOP = "";
    if (dims.length >= 8) {
      let body = "";
      for (let L = 7;L < dims.length; L++) {
        const pi = dims[L - 1], qi = dims[L];
        body += `
  var t${L}: f32 = 0.0;
  if (lid < ${qi.w * qi.h}u) {
    let x = lid % ${qi.w}u;
    let y = lid / ${qi.w}u;
    let x0 = min(2u * x, ${pi.w - 1}u);
    let x1 = min(2u * x + 1u, ${pi.w - 1}u);
    let y0 = min(2u * y, ${pi.h - 1}u);
    let y1 = min(2u * y + 1u, ${pi.h - 1}u);
    t${L} = mx4(top[y0 * ${pi.w}u + x0], top[y0 * ${pi.w}u + x1], top[y1 * ${pi.w}u + x0], top[y1 * ${pi.w}u + x1]);
  }
  workgroupBarrier();
  if (lid < ${qi.w * qi.h}u) {
    pyramid[${offsets[L]}u + lid] = t${L};
    top[lid] = t${L};
  }
  workgroupBarrier();
`;
      }
      TOP = `
// ── the TOP pass: ONE workgroup reduces the region-top grid (level 6 —
//    the region pass's product) into the last levels. Read | barrier |
//    write | barrier per level — the counts strictly descend, the in-place
//    prefix overwrite is race-free.
var<workgroup> top: array<f32, ${regionTops}>;
@compute @workgroup_size(64)
fn spdTop(@builtin(local_invocation_index) lid: u32) {
  for (var i = lid; i < ${regionTops}u; i = i + 64u) { top[i] = pyramid[${offsets[6]}u + i]; }
  workgroupBarrier();
${body}}
`;
    }
    const PYR_WGSL = `
@group(0) @binding(1) var<storage, read_write> pyramid: array<f32>;
@group(0) @binding(6) var zTex: texture_2d<f32>;
@compute @workgroup_size(64)
fn zToMip0(@builtin(global_invocation_id) gid: vec3<u32>) {
  // THE FLAT 1D GRID: thread t = y * w + x (the family's dispatch is
  // one-dimensional — a 2D gid here silently covered only the first rows)
  let t = gid.x;
  if (t >= ${w * h}u) { return; }
  let x = t % ${w}u;
  let y = t / ${w}u;
  let z = textureLoad(zTex, vec2<i32>(vec2<u32>(x, y)), 0).r;
  pyramid[t] = z;
}
${REDUCE}${SPD_TILE}${TOP}`;
    const PYR_DEPTH_WGSL = `
@group(0) @binding(1) var<storage, read_write> pyramid: array<f32>;
@group(0) @binding(6) var zDepth: texture_depth_2d;
${SPD_DEPTH}${TOP}`;
    const reduceId = gpu.createCompute(PYR_WGSL, 16, [storageId], [{ kind: "sampled", textureId: zTexId }]);
    const flat = (w2, h2) => Math.max(1, Math.ceil(w2 * h2 / 64));
    const block = new Float32Array(4);
    const levels = dims.length;
    const build = () => {
      gpu.endPass();
      gpu.runCompute(reduceId, "spd", block, regionTops);
      if (levels >= 8)
        gpu.runCompute(reduceId, "spdTop", block, 1);
    };
    const buildLegacy = () => {
      gpu.endPass();
      gpu.runCompute(reduceId, "zToMip0", block, flat(w, h));
      for (let L = 1;L < levels; L++) {
        gpu.runCompute(reduceId, `reduceL${L}`, block, flat(dims[L].w, dims[L].h));
      }
    };
    const readWords = () => gpu.readExternalBuffer(storageId, words * 4);
    let depthReduceId = 0;
    let depthReduceTex = -1;
    const harvestDepth = (depthTextureId) => {
      gpu.endPass();
      if (depthReduceTex !== depthTextureId) {
        depthReduceId = gpu.createCompute(PYR_DEPTH_WGSL, 16, [storageId], [{ kind: "depth", textureId: depthTextureId }]);
        depthReduceTex = depthTextureId;
      }
      gpu.runCompute(depthReduceId, "spd", block, regionTops);
      if (levels >= 8)
        gpu.runCompute(depthReduceId, "spdTop", block, 1);
    };
    return { zTarget, textures: [], storageId, offsets, levels, width: w, height: h, dims, build, buildLegacy, readWords, harvestDepth };
  }
  function program(spec) {
    if (spec.wg === undefined) {
      throw new Error(`rune: createDevice('webgpu').program — the spec carries no wg leg (the WGSL source is the brick's data; without it there is nothing to build)`);
    }
    const pipelineId = ++pipelineSeq;
    const depth2 = { test: spec.depth?.test ?? "less", write: spec.depth?.write ?? true };
    gpu.ensurePipeline(pipelineId, spec.wg.code, spec.wg.attrs, spec.wg.hasTextures === true, {
      depth: { test: depth2.test, write: depth2.write },
      raster: { cull: spec.cull ?? "none", frontFace: "ccw" }
    });
    const handle = { backend: "webgpu", depth: depth2 };
    wgPrograms.set(handle, { pipelineId, depth: depth2, attrs: spec.wg.attrs });
    return handle;
  }
  function geometry(vertices, indices) {
    return { vertices, indices };
  }
  function drawMesh(optionsIn) {
    const prog = wgPrograms.get(optionsIn.program);
    if (prog === undefined)
      throw new Error("rune: drawMesh — the program handle is not this device's own");
    const g = optionsIn.geometry;
    const arrays = [g.positions, g.normals, g.uvs];
    const offset = allocUniforms(new Uint8Array(optionsIn.uniforms.buffer, optionsIn.uniforms.byteOffset, optionsIn.uniforms.byteLength));
    gpu.bindTarget(optionsIn.target, optionsIn.clear);
    gpu.usePipeline(prog.pipelineId);
    const slots = Math.min(prog.attrs?.length ?? 1, 3);
    for (let i = 0;i < slots; i++) {
      const data = arrays[i];
      if (data !== undefined && data.length > 0)
        gpu.bindVertexBuffer(i, data, 3);
    }
    gpu.bindUniforms(offset);
    gpu.draw(optionsIn.vertexCount ?? g.vertexCount, 1);
  }
  function drawMeshInstanced(optionsIn) {
    const prog = wgPrograms.get(optionsIn.program);
    if (prog === undefined)
      throw new Error("rune: drawMeshInstanced — the program handle is not this device's own");
    const s = scenes.get(optionsIn.records);
    if (s === undefined)
      throw new Error("rune: drawMeshInstanced — the records handle is not this device's scene");
    if (optionsIn.instances <= 0)
      return;
    const g = optionsIn.geometry;
    const offset = allocUniforms(new Uint8Array(optionsIn.uniforms.buffer, optionsIn.uniforms.byteOffset, optionsIn.uniforms.byteLength));
    gpu.bindTarget(optionsIn.target, optionsIn.clear);
    gpu.usePipeline(prog.pipelineId);
    gpu.bindStorageBuffer(s.bufferId);
    const arrays = [g.positions, g.normals, g.uvs];
    const slots = Math.min(prog.attrs?.length ?? 1, 3);
    for (let i = 0;i < slots; i++) {
      const data = arrays[i];
      if (data !== undefined && data.length > 0)
        gpu.bindVertexBuffer(i, data, 4);
    }
    gpu.bindIndexBuffer(g.indices);
    if (optionsIn.texture !== undefined)
      gpu.bindTexture(optionsIn.texture);
    gpu.bindUniforms(offset);
    gpu.drawIndexed(g.indices.length, optionsIn.instances);
  }
  function runCullCompact(sceneHandle) {
    const s = scenes.get(sceneHandle);
    if (s === undefined)
      return false;
    gpu.runCompute(s.compactId, "compact", s.compactBlock, 1);
    return true;
  }
  function texture(bitmaps, options2) {
    if (bitmaps.length === 0)
      throw new Error("rune: texture — an empty mip chain");
    const w = bitmaps[0].width;
    const h = bitmaps[0].height;
    const id = gpu.createTexture(w, h, "rgba8unorm", { mipLevels: bitmaps.length, wrap: options2?.wrap });
    for (let level = 0;level < bitmaps.length; level++) {
      const src = bitmaps[level];
      if (level === 0)
        gpu.copyExternalImageToTexture(id, src, 0, 0, src.width, src.height, false);
      else
        gpu.copyExternalImageToTextureMip(id, level, src, 0, 0, src.width, src.height, false);
    }
    return id;
  }
  function bindGeometryFeed(vertices, indices, size = 3) {
    gpu.bindVertexBuffer(0, vertices, size);
    if (indices !== undefined) {
      gpu.bindIndexBuffer(indices);
    }
  }
  function drawInstanced(optionsIn) {
    const s = scenes.get(optionsIn.records);
    if (s === undefined)
      throw new Error("rune: drawInstanced — the records handle is not this device's scene");
    const prog = wgPrograms.get(optionsIn.program);
    if (prog === undefined)
      throw new Error("rune: drawInstanced — the program handle is not this device's own");
    const offset = allocUniforms(new Uint8Array(optionsIn.uniforms.buffer, optionsIn.uniforms.byteOffset, optionsIn.uniforms.byteLength));
    gpu.bindTarget(optionsIn.target, optionsIn.clear);
    gpu.usePipeline(prog.pipelineId);
    gpu.bindStorageBuffer(s.bufferId);
    bindGeometryFeed(optionsIn.geometry.vertices, optionsIn.geometry.indices);
    gpu.bindUniforms(offset);
    const count = optionsIn.indexCount ?? 36;
    if (optionsIn.geometry.indices !== undefined)
      gpu.drawIndexed(count, optionsIn.instances);
    else
      gpu.draw(optionsIn.instances * count, 1);
  }
  function drawVisible(optionsIn) {
    const s = scenes.get(optionsIn.records);
    if (s === undefined)
      throw new Error("rune: drawVisible — the records handle is not this device's scene");
    const prog = wgPrograms.get(optionsIn.program);
    if (prog === undefined)
      throw new Error("rune: drawVisible — the program handle is not this device's own");
    s.compactU32[1] = optionsIn.indexCount ?? 36;
    gpu.runCompute(s.compactId, "compact", s.compactBlock, 1);
    if (optionsIn.order === true) {
      gpu.runCompute(s.compactId, "order", s.compactBlock, 1);
    }
    const offset = allocUniforms(new Uint8Array(optionsIn.uniforms.buffer, optionsIn.uniforms.byteOffset, optionsIn.uniforms.byteLength));
    gpu.bindTarget(optionsIn.target, optionsIn.clear);
    gpu.usePipeline(prog.pipelineId);
    gpu.bindStorageBuffer(s.bufferId);
    bindGeometryFeed(optionsIn.geometry.vertices, optionsIn.geometry.indices);
    gpu.bindUniforms(offset);
    gpu.drawIndexedIndirect(s.argsId, 32);
  }
  function drawQuad(optionsIn) {
    const prog = wgPrograms.get(optionsIn.program);
    if (prog === undefined)
      throw new Error("rune: drawQuad — the program handle is not this device's own");
    if (optionsIn.pyramid.storageId === undefined)
      throw new Error("rune: drawQuad — the pyramid brick carries no storage (the WG panel reads the pyramid buffer)");
    const offset = allocUniforms(new Uint8Array(optionsIn.uniforms.buffer, optionsIn.uniforms.byteOffset, optionsIn.uniforms.byteLength));
    gpu.bindTarget(optionsIn.target, optionsIn.clear);
    gpu.usePipeline(prog.pipelineId);
    gpu.bindStorageBuffer(optionsIn.pyramid.storageId);
    gpu.bindVertexBuffer(0, QUAD_LIST, 2);
    gpu.bindUniforms(offset);
    gpu.draw(6, 1);
  }
  function occlusionCuller(sceneHandle, pyramidHandle, spec) {
    const s = scenes.get(sceneHandle);
    if (s === undefined)
      throw new Error("rune: occlusionCuller — the scene handle is not this device's own");
    if (pyramidHandle.storageId === undefined) {
      throw new Error("rune: occlusionCuller — the pyramid brick carries no storage (the WG kernel reads array<f32> at binding 2 — the Task-196 contract)");
    }
    const computeId = gpu.createCompute(spec.wgsl, spec.uniformBytes, [s.bufferId, pyramidHandle.storageId]);
    const entry = spec.entry ?? "cull";
    const workgroups = Math.max(1, Math.ceil(sceneHandle.total / 64));
    return {
      run(block) {
        gpu.runCompute(computeId, entry, block, workgroups);
      }
    };
  }
  function hizFrame(spec) {
    const s = scenes.get(spec.scene);
    if (s === undefined)
      throw new Error("rune: hizFrame — the scene handle is not this device's own");
    const smooth = spec.scene.histWord !== null ? hysteresisPass({ scene: spec.scene, frames: spec.hysteresisFrames ?? 3 }) : null;
    return {
      run(call) {
        drawInstanced({
          target: spec.pyramid.zTarget,
          clear: true,
          program: spec.zPass,
          geometry: spec.geometry,
          records: spec.scene,
          uniforms: call.zUniforms,
          instances: call.occluders,
          indexCount: call.indexCount
        });
        spec.pyramid.build();
        spec.culler.run(call.cullUniforms);
        if (smooth !== null)
          smooth.run({ gate: call.hysteresis === true });
        drawVisible({
          target: call.target,
          clear: call.clear ?? true,
          program: spec.colorPass,
          geometry: spec.geometry,
          records: spec.scene,
          uniforms: call.colorUniforms,
          indexCount: call.indexCount
        });
      }
    };
  }
  function hysteresisPass(spec) {
    const s = scenes.get(spec.scene);
    if (s === undefined)
      throw new Error("rune: hysteresisPass — the scene handle is not this device's own");
    const histWord = spec.scene.histWord;
    if (histWord === null) {
      throw new Error("rune: hysteresisPass — the scene carries no hist region (declare histWord in device.scene()'s layout: [list | flags | hist | records])");
    }
    const computeId = gpu.createCompute(HYST_WGSL, 16, [s.bufferId]);
    const workgroups = Math.max(1, Math.ceil(spec.scene.total / 64));
    const K = Math.max(1, Math.min(31, spec.frames ?? 3));
    const block = new Float32Array(4);
    const u32 = new Uint32Array(block.buffer);
    u32[0] = spec.scene.total;
    u32[1] = s.flagsWord;
    u32[2] = histWord;
    return {
      run(call) {
        u32[3] = call.gate === true ? 1 | K << 8 : 0;
        gpu.runCompute(computeId, "hysteresis", block, workgroups);
      }
    };
  }
  async function readVerdicts(sceneHandle) {
    const s = scenes.get(sceneHandle);
    if (s === undefined)
      throw new Error("rune: readVerdicts — the scene handle is not this device's own");
    const f = await gpu.readExternalBuffer(s.bufferId, (s.flagsWord + sceneHandle.total) * 4);
    const u = new Uint32Array(f.buffer, s.flagsWord * 4, sceneHandle.total);
    const out = new Uint8Array(sceneHandle.total);
    for (let i = 0;i < sceneHandle.total; i++)
      out[i] = u[i] & 255;
    return out;
  }
  async function readCullStats(sceneHandle) {
    const s = scenes.get(sceneHandle);
    if (s === undefined)
      throw new Error("rune: readCullStats — the scene handle is not this device's own");
    const f = await gpu.readExternalBuffer(s.argsId, 16);
    const u = new Uint32Array(f.buffer, 0, 4);
    return { drawn: u[0], frustum: u[1], occluded: u[2], straddle: u[3] };
  }
  async function readList(sceneHandle) {
    const s = scenes.get(sceneHandle);
    if (s === undefined)
      throw new Error("rune: readList — the scene handle is not this device's own");
    const verdictOff = s.compactU32[2];
    const listWords = Math.max(s.flagsWord, verdictOff);
    const span = listWords + sceneHandle.total;
    const f = await gpu.readExternalBuffer(s.bufferId, span * 4);
    const u = new Uint32Array(f.buffer, 0, span);
    const stats = await readCullStats(sceneHandle);
    return {
      list: u.slice(0, listWords),
      verdicts: u.slice(verdictOff, verdictOff + sceneHandle.total),
      drawn: stats.drawn
    };
  }
  async function readRecords(sceneHandle, first, count) {
    const s = scenes.get(sceneHandle);
    if (s === undefined)
      throw new Error("rune: readRecords — the scene handle is not this device's own");
    const stride = sceneHandle.stride;
    const span = s.recordsWord + (first + count) * stride;
    const f = await gpu.readExternalBuffer(s.bufferId, span * 4);
    return new Float32Array(f.buffer, f.byteOffset + (s.recordsWord + first * stride) * 4, count * stride);
  }
  function surface(width, height, surfaceOptions) {
    const s = renderer.surface({ width, height, depth: surfaceOptions?.depth ?? true, color: clear.color, ...surfaceOptions?.depthTexture === true ? { depthTexture: true } : {}, ...surfaceOptions?.samples !== undefined ? { samples: surfaceOptions.samples } : {} });
    return {
      targetId: s.targetId,
      width,
      height,
      textureId: s.texture.textureId,
      ...s.depthTextureId !== undefined ? { depthTextureId: s.depthTextureId } : {},
      read: () => s.read()
    };
  }
  const blitPad = new Uint8Array(16);
  function blitToCanvas(optionsIn) {
    const prog = wgPrograms.get(optionsIn.program);
    if (prog === undefined)
      throw new Error("rune: blitToCanvas — the program handle is not this device's own");
    const offset = allocUniforms(blitPad);
    gpu.bindTarget(0, true);
    gpu.usePipeline(prog.pipelineId);
    gpu.bindVertexBuffer(0, QUAD_LIST, 2);
    gpu.bindTexture(optionsIn.surface.textureId);
    gpu.bindUniforms(offset);
    gpu.draw(6, 1);
  }
  const device = {
    backend: "webgpu",
    canvas: options.canvas,
    renderer,
    adapterInfo,
    software,
    antialias: options.antialias === true,
    gpu,
    gl: null,
    scene,
    pyramid,
    program,
    geometry,
    drawMesh,
    drawMeshInstanced,
    texture,
    runCullCompact,
    drawInstanced,
    drawVisible,
    drawQuad,
    blitToCanvas,
    occlusionCuller,
    depthPass: (spec) => attachDepthPass(device, spec),
    occlusionPass: (spec) => attachOcclusionPass(device, spec),
    hysteresisPass,
    historyPass: (spec) => attachHistoryPass(device, spec),
    feedbackPass: (spec) => attachFeedbackPass(device, spec),
    visiblePass: (spec) => attachVisiblePass(device, spec),
    debugStrip: (spec) => attachDebugStrip(device, spec),
    readVerdicts,
    readList,
    readRecords,
    hizFrame,
    hizScene: (spec) => attachHizScene(device, spec),
    readCullStats,
    surface,
    debugSceneWords: (sceneHandle, bytes) => {
      const s = scenes.get(sceneHandle);
      if (s === undefined)
        return Promise.reject(new Error("rune: debugSceneWords — not this device's scene"));
      return gpu.readExternalBuffer(s.bufferId, bytes);
    },
    submit() {
      gpu.endPass();
      gpu.submit();
      arenaCursor = 0;
    },
    dispose() {
      try {
        renderer.dispose();
      } catch {}
    }
  };
  if (software && onInfo !== undefined) {
    onInfo(`software adapter detected (${adapterInfo.trim() || "unknown"}) — the canvas present path degrades (snapshot mode is the demo's call)`);
  }
  return device;
}
function createGlDevice(renderer, options, clear) {
  const gl = renderer.gl;
  const onInfo = options.onInfo;
  const glRendererInfo = renderer.rendererInfo ?? "";
  const scenes = new Map;
  const programs = new Map;
  let geometryBuf = 0;
  let quadBuf = 0;
  let reduceProgramId = 0;
  function scene(layout) {
    const histWord = layout.histWord ?? null;
    const handle = {
      total: layout.total,
      occluders: layout.occluders,
      stride: layout.stride ?? 12,
      fields: { center: layout.fields?.center ?? 0, half: layout.fields?.half ?? 3 },
      histWord,
      updateRecords(ranges) {
        let uploaded = 0;
        const recBase = layout.recordsWord * 4;
        const recEnd = layout.words.byteLength;
        for (const r of ranges) {
          if (r.end <= r.start)
            continue;
          const start = Math.max(recBase, r.start - (r.start & 3));
          const end = Math.min(r.end, recEnd);
          if (end - start <= 0)
            continue;
          gl.updateBuffer(recBuf, layout.recordsF32.subarray((start >> 2) - layout.recordsWord, (end >> 2) - layout.recordsWord), start - recBase);
          uploaded += end - start;
        }
        return uploaded;
      }
    };
    const recBuf = gl.createBuffer(layout.recordsF32, "static");
    const flagBuf = gl.createBuffer(new Float32Array(layout.total), "dynamic");
    let histA = 0, histB = 0;
    if (histWord !== null) {
      histA = gl.createBuffer(new Float32Array(layout.total), "dynamic");
      histB = gl.createBuffer(new Float32Array(layout.total), "dynamic");
    }
    scenes.set(handle, {
      handle,
      recBuf,
      flagBuf,
      flagScratch: new Float32Array(layout.total),
      histA,
      histB,
      histCur: histA,
      recordsF32: layout.recordsF32,
      recordsWord: layout.recordsWord
    });
    return handle;
  }
  function pyramid(w, h) {
    const textures = [gl.createTexture(w, h, { format: "r32f" })];
    let zTarget = 0;
    let landed = 0;
    for (const bits of [32, 24, 16]) {
      try {
        zTarget = gl.createTarget(textures[0], w, h, true, [1, 1, 1, 1], bits);
        landed = bits;
        break;
      } catch {}
    }
    if (landed === 0) {
      throw new Error("rune: the r32f z-target could not attach (EXT_color_buffer_float missing? — the Hi-Z pyramid needs float render targets)");
    }
    if (landed !== 32 && onInfo !== undefined) {
      onInfo(`depth32f renderbuffer refused by the driver — the z prepass rides DEPTH_COMPONENT${landed} (the 1e-5 cull slack covers the quantization gap)`);
    }
    const dims = [{ w, h }];
    const targets = [];
    let cw = w, ch = h;
    for (;; ) {
      cw = Math.max(1, Math.ceil(cw / 2));
      ch = Math.max(1, Math.ceil(ch / 2));
      const tex = gl.createTexture(cw, ch, { format: "r32f" });
      textures.push(tex);
      targets.push(gl.createTarget(tex, cw, ch, false, [0, 0, 0, 1]));
      dims.push({ w: cw, h: ch });
      if (cw === 1 && ch === 1)
        break;
    }
    if (reduceProgramId === 0) {
      reduceProgramId = gl.createProgram(REDUCE_GLSL_VS, REDUCE_GLSL_FS);
      quadBuf = gl.createBuffer(QUAD_STRIP);
    }
    const levels = textures.length;
    const build = () => {
      gl.useProgram(reduceProgramId);
      gl.setUniform1i(reduceProgramId, "u_src", 0);
      gl.setDepthMode("always", false);
      gl.setCull("none");
      gl.bindVertexBuffer(quadBuf, 0, 2);
      for (let L = 1;L < levels; L++) {
        gl.bindTarget(targets[L - 1], true);
        gl.bindTexture(textures[L - 1], 0);
        gl.drawArrays("triangle-strip", 0, 4, 1);
      }
    };
    let harvestProgramId = 0;
    const harvestDepth = (depthTextureId) => {
      if (harvestProgramId === 0)
        harvestProgramId = gl.createProgram(REDUCE_GLSL_VS, HARVEST_GLSL_FS);
      gl.useProgram(harvestProgramId);
      gl.setUniform1i(harvestProgramId, "u_src", 0);
      gl.setDepthMode("always", false);
      gl.setCull("none");
      gl.bindVertexBuffer(quadBuf, 0, 2);
      gl.bindTarget(zTarget, true);
      gl.bindTexture(depthTextureId, 0);
      gl.drawArrays("triangle-strip", 0, 4, 1);
      build();
    };
    return { zTarget, textures, levels, width: w, height: h, dims, build, harvestDepth };
  }
  function program(spec) {
    if (spec.gl === undefined) {
      throw new Error(`rune: createDevice('webgl2').program — the spec carries no gl leg (the GLSL sources are the brick's data; without them there is nothing to build)`);
    }
    const programId = gl.createProgram(spec.gl.vs, spec.gl.fs);
    const depth2 = { test: spec.depth?.test ?? "less", write: spec.depth?.write ?? true };
    const handle = { backend: "webgl2", depth: depth2 };
    programs.set(handle, { programId, depth: depth2, cull: spec.cull ?? "none", lanes: spec.gl.lanes, attrs: spec.gl.attrs });
    return handle;
  }
  function geometry(vertices, indices) {
    geometryBuf = gl.createBuffer(vertices);
    if (indices !== undefined)
      gl.createElementBuffer(indices);
    return { vertices, indices };
  }
  const meshBuffers = new Map;
  function meshBufferOf(data) {
    let id = meshBuffers.get(data);
    if (id === undefined) {
      id = gl.createBuffer(data);
      meshBuffers.set(data, id);
    }
    return id;
  }
  function drawMesh(optionsIn) {
    const prog = programs.get(optionsIn.program);
    if (prog === undefined)
      throw new Error("rune: drawMesh — the program handle is not this device's own");
    openPass(optionsIn.target, optionsIn.clear, prog);
    setUniformLanes(prog, optionsIn.uniforms);
    const g = optionsIn.geometry;
    const arrays = [g.positions, g.normals, g.uvs];
    for (const attr of prog.attrs) {
      if (attr.from !== "mesh")
        continue;
      const data = arrays[attr.mesh ?? 0];
      if (data === undefined || data.length === 0)
        continue;
      gl.bindVertexBuffer(meshBufferOf(data), attr.location, attr.size, attr.stride, attr.offset, 0);
    }
    gl.drawArrays("triangles", 0, optionsIn.vertexCount ?? g.vertexCount, 1);
  }
  function drawMeshInstanced(optionsIn) {
    const prog = programs.get(optionsIn.program);
    if (prog === undefined)
      throw new Error("rune: drawMeshInstanced — the program handle is not this device's own");
    const s = scenes.get(optionsIn.records);
    if (s === undefined)
      throw new Error("rune: drawMeshInstanced — the records handle is not this device's scene");
    if (optionsIn.instances <= 0)
      return;
    openPass(optionsIn.target, optionsIn.clear, prog);
    setUniformLanes(prog, optionsIn.uniforms);
    const g = optionsIn.geometry;
    const arrays = [g.positions, g.normals, g.uvs];
    for (const attr of prog.attrs) {
      if (attr.from === "mesh") {
        const data = arrays[attr.mesh ?? 0];
        if (data === undefined || data.length === 0)
          continue;
        const type = data instanceof Float32Array ? "float" : data instanceof Int16Array ? "short" : "byte";
        gl.bindVertexBuffer(meshBufferOf(data), attr.location, attr.size, attr.stride, attr.offset, 0, type);
      } else if (attr.from === "records") {
        gl.bindVertexBuffer(s.recBuf, attr.location, attr.size, attr.stride, attr.offset + optionsIn.baseInstance * attr.stride, attr.divisor);
      } else if (attr.from === "flags") {
        const feed = s.histA !== 0 ? s.histCur : s.flagBuf;
        gl.bindVertexBuffer(feed, attr.location, attr.size, attr.stride, attr.offset + optionsIn.baseInstance * attr.stride, attr.divisor);
      }
    }
    if (optionsIn.texture !== undefined)
      gl.bindTexture(optionsIn.texture, 0);
    gl.drawElements(elementBufferOf(g.indices), g.indices.length, optionsIn.instances, false);
  }
  function runCullCompact(_sceneHandle) {
    return false;
  }
  function texture(bitmaps, options2) {
    if (bitmaps.length === 0)
      throw new Error("rune: texture — an empty mip chain");
    const w = bitmaps[0].width;
    const h = bitmaps[0].height;
    const id = gl.createTexture(w, h, { format: "rgba8", mipLevels: bitmaps.length, wrap: options2?.wrap });
    for (let level = 0;level < bitmaps.length; level++) {
      const src = bitmaps[level];
      if (level === 0)
        gl.texImage2DFromSource(id, src, { flipY: false });
      else
        gl.texImage2DLevel(id, level, src, { flipY: false });
    }
    return id;
  }
  function setUniformLanes(prog, block) {
    let word = 0;
    for (const lane of prog.lanes) {
      const view = block.subarray(word, word + lane.words);
      if (lane.kind === "mat4")
        gl.setUniformMatrix4(prog.programId, lane.name, view);
      else
        gl.setUniform4fv(prog.programId, lane.name, view);
      word += lane.words;
    }
  }
  function openPass(target, clearTarget, prog) {
    if (target === 0) {
      gl.bindTarget(0, false);
      if (clearTarget)
        gl.clear(clear.color, clear.depth);
    } else {
      gl.bindTarget(target, clearTarget);
    }
    gl.useProgram(prog.programId);
    gl.setDepthMode(prog.depth.test, prog.depth.write);
    gl.setCull(prog.cull);
  }
  function bindAttrs(prog, s, geometryVertices, withFlags) {
    gl.bindVertexBuffer(geometryBuf, 0, 3);
    for (const attr of prog.attrs) {
      if (attr.from === "records") {
        gl.bindVertexBuffer(s.recBuf, attr.location, attr.size, attr.stride, attr.offset, attr.divisor);
      } else if (attr.from === "rawFlags") {
        gl.bindVertexBuffer(s.flagBuf, attr.location, attr.size, attr.stride, attr.offset, attr.divisor);
      } else if (attr.from === "flags" && withFlags) {
        const feed = s.histA !== 0 ? s.histCur : s.flagBuf;
        gl.bindVertexBuffer(feed, attr.location, attr.size, attr.stride, attr.offset, attr.divisor);
      }
    }
  }
  function drawInstanced(optionsIn) {
    const s = scenes.get(optionsIn.records);
    if (s === undefined)
      throw new Error("rune: drawInstanced — the records handle is not this device's scene");
    const prog = programs.get(optionsIn.program);
    if (prog === undefined)
      throw new Error("rune: drawInstanced — the program handle is not this device's own");
    openPass(optionsIn.target, optionsIn.clear, prog);
    setUniformLanes(prog, optionsIn.uniforms);
    bindAttrs(prog, s, optionsIn.geometry.vertices, false);
    if (optionsIn.geometry.indices !== undefined) {
      gl.drawElements(elementBufferOf(optionsIn.geometry.indices), optionsIn.indexCount ?? 36, optionsIn.instances, optionsIn.geometry.indices instanceof Uint16Array);
    }
  }
  const elementBuffers = new Map;
  function elementBufferOf(indices) {
    let id = elementBuffers.get(indices);
    if (id === undefined) {
      id = gl.createElementBuffer(indices);
      elementBuffers.set(indices, id);
    }
    return id;
  }
  function drawVisible(optionsIn) {
    optionsIn.order;
    const s = scenes.get(optionsIn.records);
    if (s === undefined)
      throw new Error("rune: drawVisible — the records handle is not this device's scene");
    const prog = programs.get(optionsIn.program);
    if (prog === undefined)
      throw new Error("rune: drawVisible — the program handle is not this device's own");
    openPass(optionsIn.target, optionsIn.clear, prog);
    setUniformLanes(prog, optionsIn.uniforms);
    bindAttrs(prog, s, optionsIn.geometry.vertices, true);
    if (optionsIn.geometry.indices !== undefined) {
      gl.drawElements(elementBufferOf(optionsIn.geometry.indices), optionsIn.indexCount ?? 36, s.handle.total, optionsIn.geometry.indices instanceof Uint16Array);
    }
  }
  function drawQuad(optionsIn) {
    const prog = programs.get(optionsIn.program);
    if (prog === undefined)
      throw new Error("rune: drawQuad — the program handle is not this device's own");
    openPass(optionsIn.target, optionsIn.clear, prog);
    setUniformLanes(prog, optionsIn.uniforms);
    gl.setDepthMode("always", false);
    gl.bindTexture(optionsIn.pyramid.textures[optionsIn.level] ?? 0, 0);
    gl.bindVertexBuffer(quadBuf === 0 ? quadBuf = gl.createBuffer(QUAD_STRIP) : quadBuf, 0, 2);
    gl.drawArrays("triangle-strip", 0, 4, 1);
  }
  function occlusionCuller(sceneHandle, pyramidHandle, spec) {
    const s = scenes.get(sceneHandle);
    if (s === undefined)
      throw new Error("rune: occlusionCuller — the scene handle is not this device's own");
    const strideBytes = sceneHandle.stride * 4;
    const passId = gl.createTransformPass({
      vertex: spec.glsl,
      outputs: ["v_flag"],
      attributes: [
        { name: "a_c", size: 3, stride: strideBytes, offset: sceneHandle.fields.center * 4 },
        { name: "a_h", size: 3, stride: strideBytes, offset: sceneHandle.fields.half * 4 }
      ],
      textures: pyramidHandle.textures.map((_, L) => `u_pyr[${L}]`),
      uniforms: spec.lanes.map((lane) => ({ name: lane.name, size: 4 }))
    });
    const total = spec.lanes.length * 4;
    return {
      run(block) {
        gl.bindTarget(0, false);
        const packed2 = block.length === total ? block : block.subarray(0, total);
        gl.runTransformPass(passId, sceneHandle.total, {
          bufferId: s.flagBuf,
          attribBuffers: [s.recBuf, s.recBuf],
          textures: pyramidHandle.textures,
          uniformData: packed2
        });
      }
    };
  }
  async function readCullStats(sceneHandle) {
    const s = scenes.get(sceneHandle);
    if (s === undefined)
      throw new Error("rune: readCullStats — the scene handle is not this device's own");
    const feed = s.histA !== 0 ? s.histCur : s.flagBuf;
    const ok = gl.readBuffer(feed, s.flagScratch);
    if (!ok)
      throw new Error("rune: the flag buffer readback was refused");
    let drawn = 0, frustum = 0, occluded = 0, straddle = 0;
    for (let i = 0;i < sceneHandle.total; i++) {
      const f = Math.floor(s.flagScratch[i]);
      if (f === 1)
        drawn++;
      else if (f === 2)
        frustum++;
      else if (f === 3)
        occluded++;
      else if (f === 4) {
        straddle++;
        drawn++;
      }
    }
    return { drawn, frustum, occluded, straddle };
  }
  function hysteresisPass(spec) {
    const s = scenes.get(spec.scene);
    if (s === undefined)
      throw new Error("rune: hysteresisPass — the scene handle is not this device's own");
    if (s.histA === 0) {
      throw new Error("rune: hysteresisPass — the scene carries no hist region (declare histWord in device.scene()'s layout: [list | flags | hist | records])");
    }
    const passId = gl.createTransformPass({
      vertex: HYST_GLSL,
      outputs: ["v_flag"],
      attributes: [
        { name: "a_flag", size: 1, stride: 4, offset: 0 },
        { name: "a_prev", size: 1, stride: 4, offset: 0 }
      ],
      uniforms: [{ name: "u_misc", size: 4 }]
    });
    const K = Math.max(1, Math.min(31, spec.frames ?? 3));
    const block = new Float32Array(4);
    return {
      run(call) {
        block[0] = call.gate === true ? 1 : 0;
        block[1] = K;
        block[2] = 0;
        block[3] = 0;
        const next = s.histCur === s.histA ? s.histB : s.histA;
        gl.runTransformPass(passId, spec.scene.total, {
          bufferId: next,
          attribBuffers: [s.flagBuf, s.histCur],
          uniformData: block
        });
        s.histCur = next;
      }
    };
  }
  async function readVerdicts(sceneHandle) {
    const s = scenes.get(sceneHandle);
    if (s === undefined)
      throw new Error("rune: readVerdicts — the scene handle is not this device's own");
    const ok = gl.readBuffer(s.flagBuf, s.flagScratch);
    if (!ok)
      throw new Error("rune: the flag buffer readback was refused");
    const out = new Uint8Array(sceneHandle.total);
    for (let i = 0;i < sceneHandle.total; i++) {
      const f = Math.floor(s.flagScratch[i]);
      out[i] = f >= 1 && f <= 4 ? f : 0;
    }
    return out;
  }
  async function readRecords(sceneHandle, first, count) {
    const s = scenes.get(sceneHandle);
    if (s === undefined)
      throw new Error("rune: readRecords — the scene handle is not this device's own");
    const stride = sceneHandle.stride;
    const span = (first + count) * stride;
    const dst = new Float32Array(span);
    const ok = gl.readBuffer(s.recBuf, dst);
    if (!ok)
      throw new Error("rune: the records buffer readback was refused");
    return dst.slice(first * stride, span);
  }
  function hizFrame(spec) {
    const s = scenes.get(spec.scene);
    if (s === undefined)
      throw new Error("rune: hizFrame — the scene handle is not this device's own");
    const smooth = spec.scene.histWord !== null ? hysteresisPass({ scene: spec.scene, frames: spec.hysteresisFrames ?? 3 }) : null;
    return {
      run(call) {
        drawInstanced({
          target: spec.pyramid.zTarget,
          clear: true,
          program: spec.zPass,
          geometry: spec.geometry,
          records: spec.scene,
          uniforms: call.zUniforms,
          instances: call.occluders,
          indexCount: call.indexCount
        });
        spec.pyramid.build();
        spec.culler.run(call.cullUniforms);
        if (smooth !== null)
          smooth.run({ gate: call.hysteresis === true });
        drawVisible({
          target: call.target,
          clear: call.clear ?? true,
          program: spec.colorPass,
          geometry: spec.geometry,
          records: spec.scene,
          uniforms: call.colorUniforms,
          indexCount: call.indexCount
        });
      }
    };
  }
  function surface(width, height, surfaceOptions) {
    const samples = surfaceOptions?.samples;
    if (surfaceOptions?.depthTexture === true) {
      const s2 = renderer.surface({ width, height, depth: true, color: clear.color, depthTexture: true, ...samples !== undefined ? { samples } : {} });
      return {
        targetId: s2.targetId,
        width,
        height,
        textureId: s2.texture.textureId,
        ...s2.depthTextureId !== undefined ? { depthTextureId: s2.depthTextureId } : {},
        read: () => s2.read()
      };
    }
    let s = null;
    for (const bits of [24, 16]) {
      try {
        s = renderer.surface({ width, height, depth: surfaceOptions?.depth ?? true, color: clear.color, depthBits: bits, ...samples !== undefined ? { samples } : {} });
        break;
      } catch {}
    }
    if (s === null)
      throw new Error("rune: the GL validation surface could not attach a depth renderbuffer");
    const fixed = s;
    return { targetId: fixed.targetId, width, height, textureId: fixed.texture.textureId, read: () => fixed.read() };
  }
  function blitToCanvasGl(optionsIn) {
    const prog = programs.get(optionsIn.program);
    if (prog === undefined)
      throw new Error("rune: blitToCanvas — the program handle is not this device's own");
    openPass(0, true, prog);
    if (prog.lanes.length > 0)
      setUniformLanes(prog, EMPTY_F32);
    gl.setDepthMode("always", false);
    gl.bindTexture(optionsIn.surface.textureId, 0);
    gl.bindVertexBuffer(quadBuf === 0 ? quadBuf = gl.createBuffer(QUAD_STRIP) : quadBuf, 0, 2);
    gl.drawArrays("triangle-strip", 0, 4, 1);
  }
  const EMPTY_F32 = new Float32Array(4);
  const device = {
    backend: "webgl2",
    canvas: options.canvas,
    renderer,
    adapterInfo: glRendererInfo,
    software: /swiftshader|llvmpipe|software|basic ?render/i.test(glRendererInfo),
    antialias: true,
    gpu: null,
    gl,
    scene,
    pyramid,
    program,
    geometry,
    drawMesh,
    drawMeshInstanced,
    texture,
    runCullCompact,
    drawInstanced,
    drawVisible,
    drawQuad,
    blitToCanvas: blitToCanvasGl,
    occlusionCuller,
    depthPass: (spec) => attachDepthPass(device, spec),
    occlusionPass: (spec) => attachOcclusionPass(device, spec),
    hysteresisPass,
    historyPass: (spec) => attachHistoryPass(device, spec),
    feedbackPass: (spec) => attachFeedbackPass(device, spec),
    visiblePass: (spec) => attachVisiblePass(device, spec),
    debugStrip: (spec) => attachDebugStrip(device, spec),
    readVerdicts,
    readList: () => Promise.resolve(null),
    readRecords,
    hizFrame,
    hizScene: (spec) => attachHizScene(device, spec),
    readCullStats,
    surface,
    submit() {
      try {
        renderer.service(Date.now());
      } catch {}
    },
    dispose() {
      try {
        renderer.dispose();
      } catch {}
    }
  };
  if (device.software && onInfo !== undefined) {
    onInfo(`software GL renderer detected (${glRendererInfo.trim() || "unknown"}) — the canvas presents stay (GL's own path), the caller's surface ladder caps the fill`);
  }
  return device;
}

// packages/gl/src/index.ts
init_src();

// packages/gl/src/particlesGpu.ts
init_src();

// packages/particles/src/noise.ts
init_src();

// packages/particles/src/ramp.ts
var COMPILED = new WeakMap;

// packages/particles/src/system.ts
var FIELD_NAMES = [
  "px",
  "py",
  "pz",
  "vx",
  "vy",
  "vz",
  "age",
  "life",
  "size",
  "cr",
  "cg",
  "cb",
  "ca",
  "seed",
  "tx",
  "ty",
  "tz"
];
var PARTICLE_FLOATS = FIELD_NAMES.length;
// packages/particles/src/spawn.ts
init_src();
// packages/particles/src/billboards.ts
init_src();
var SCRATCH = new Float32Array(6);
// packages/particles/src/instances.ts
init_src();
var INSTANCE_STRIDE = 9;
var F32_VIEW = new Float32Array(1);
var U32_VIEW = new Uint32Array(F32_VIEW.buffer);
function f16BitsToF32(h) {
  const sign = (h & 32768) !== 0 ? -1 : 1;
  const e = h >>> 10 & 31;
  const m = h & 1023;
  if (e === 31)
    return m === 0 ? sign * Infinity : NaN;
  if (e === 0)
    return sign * m * 0.00000005960464477539063;
  return sign * Math.pow(2, e - 15) * (1 + m / 1024);
}
var SCRATCH2 = new Float32Array(6);
var PAINTER_HIST16 = new Uint32Array(65536);
var PAINTER_HIST11 = new Uint32Array(2048);
var PAINTER_F32 = new Float32Array(1);
var PAINTER_U32 = new Uint32Array(PAINTER_F32.buffer);
// packages/particles/src/sort.ts
init_src();
// packages/particles/src/gpuSim.ts
init_src();

// packages/particles/src/gpuEmit.ts
init_src();
var GPU_EMIT_SHAPE = {
  point: 0,
  sphere: 1,
  cone: 2,
  disc: 3,
  hemisphere: 4,
  donut: 5,
  rectangle: 6,
  grid: 7,
  line: 8
};
var GPU_EMIT_VEL = {
  fixed: 1,
  radial: 2,
  axis: 3,
  tangential: 4,
  lobe: 5
};
var GPU_EMIT_SALTS = {
  dir: 1,
  spd: 2,
  life: 3,
  size: 4,
  col: 5,
  seed: 6,
  p0: 7,
  p1: 8,
  p2: 9,
  scat0: 11,
  scat1: 12
};
var TAU = 6.283185307179586;
var GPU_EMIT_U32_FIELDS = {
  emitBase: 36,
  emitCount: 37,
  streamBase: 38,
  emitMask: 39,
  shapeKind: 40,
  velMode: 41,
  seed: 42
};
var GPU_EMIT_MASK = { on: 1 };
var GPU_EMIT_VEC4_FIELDS = {
  shapeOrigin: 44,
  atOrigin: 48,
  axis: 52,
  t1: 56,
  t2: 60,
  fixedDir: 64,
  radius: 68,
  cone: 72,
  donut: 76,
  misc: 80,
  misc2: 84,
  lineTo: 88,
  speed: 92,
  sizeInherit: 96,
  color0: 100,
  color1: 104,
  emitterV: 108
};
function emitFrame(ax, ay, az) {
  let t1x = -az, t1y = 0, t1z = ax;
  let tl = Math.hypot(t1x, t1y, t1z);
  if (tl < 0.000001) {
    t1x = 1;
    t1y = 0;
    t1z = 0;
    tl = 1;
  }
  t1x /= tl;
  t1y /= tl;
  t1z /= tl;
  const t2x = ay * t1z - az * t1y, t2y = az * t1x - ax * t1z, t2z = ax * t1y - ay * t1x;
  return { t1: [t1x, t1y, t1z], t2: [t2x, t2y, t2z] };
}
function readGpuEmitConfig(desc) {
  const shape = desc.shape;
  const velocity = desc.velocity;
  if (shape.kind === "path") {
    throw new Error('rune/particles: emit:"gpu" rejects the path shape (the per-segment direction/scatter data is CPU-side — take a line or disc emitter, or sim:"cpu")');
  }
  if (shape.kind === "line" && shape.mode === "lattice") {
    throw new Error('rune/particles: emit:"gpu" rejects the line lattice (its station mapping is CALL-local — a GPU window spans calls; take the random line, or sim:"cpu")');
  }
  if (shape.kind === "grid" && shape.mode === "lattice") {
    throw new Error('rune/particles: emit:"gpu" rejects the grid lattice (its cell mapping is CALL-local — a GPU window spans calls; take the random grid, or sim:"cpu")');
  }
  if (desc.speedByRadius !== undefined) {
    throw new Error('rune/particles: emit:"gpu" rejects speedByRadius (the radial speed modulation stays CPU-side in v1 — emit over a plain speed range, or sim:"cpu")');
  }
  if (desc.colorByRadius === true) {
    throw new Error('rune/particles: emit:"gpu" rejects colorByRadius (the radius-driven mix stays CPU-side in v1 — take the per-particle hash mix, or sim:"cpu")');
  }
  if (desc.target !== undefined) {
    throw new Error('rune/particles: emit:"gpu" rejects the seek target (the seek force is already CPU-tier territory on sim:"gpu")');
  }
  const shapeKind = GPU_EMIT_SHAPE[shape.kind];
  const velMode = GPU_EMIT_VEL[velocity.mode];
  if (shapeKind === undefined) {
    throw new Error(`rune/particles: emit:"gpu" — unknown shape kind ${JSON.stringify(shape.kind)}`);
  }
  if (velMode === undefined) {
    throw new Error(`rune/particles: emit:"gpu" — unknown velocity mode ${JSON.stringify(velocity.mode)}`);
  }
  const ox = shape.kind === "line" ? shape.from[0] : shape.origin[0];
  const oy = shape.kind === "line" ? shape.from[1] : shape.origin[1];
  const oz = shape.kind === "line" ? shape.from[2] : shape.origin[2];
  let ax = 0, ay = 0, az = 1;
  let lineTo = null;
  if (shape.kind === "line") {
    const vx = shape.to[0] - ox, vy = shape.to[1] - oy, vz = shape.to[2] - oz;
    const l = Math.hypot(vx, vy, vz);
    if (l === 0 || !Number.isFinite(l)) {
      throw new Error('rune/particles: emit:"gpu" — the line endpoints must be a finite non-zero vector (createSpawner validated this; a mid-flight desc mutation broke it)');
    }
    ax = vx / l;
    ay = vy / l;
    az = vz / l;
    lineTo = [shape.to[0], shape.to[1], shape.to[2]];
  } else if (shape.kind === "cone" || shape.kind === "disc" || shape.kind === "hemisphere" || shape.kind === "donut" || shape.kind === "rectangle" || shape.kind === "grid") {
    const l = Math.hypot(shape.axis[0], shape.axis[1], shape.axis[2]);
    if (l === 0 || !Number.isFinite(l)) {
      throw new Error('rune/particles: emit:"gpu" — the shape axis must be a finite non-zero vector (createSpawner validated this; a mid-flight desc mutation broke it)');
    }
    ax = shape.axis[0] / l;
    ay = shape.axis[1] / l;
    az = shape.axis[2] / l;
  }
  const { t1, t2 } = emitFrame(ax, ay, az);
  let fx = 0, fy = 0, fz = 1;
  if (velocity.mode === "fixed") {
    const l = Math.hypot(velocity.dir[0], velocity.dir[1], velocity.dir[2]);
    if (l === 0 || !Number.isFinite(l)) {
      throw new Error('rune/particles: emit:"gpu" — the fixed velocity dir must be finite non-zero (createSpawner validated this; a mid-flight desc mutation broke it)');
    }
    fx = velocity.dir[0] / l;
    fy = velocity.dir[1] / l;
    fz = velocity.dir[2] / l;
  }
  let rMin = 0, rMax = 0, hemArc = TAU, donR = 0;
  if (shape.kind === "sphere" || shape.kind === "disc" || shape.kind === "hemisphere") {
    rMin = shape.radius[0];
    rMax = shape.radius[1];
  }
  if (shape.kind === "hemisphere")
    hemArc = shape.arc ?? TAU;
  let cosHalf = 0, baseRadius = 0, lenMin = 0, lenMax = 0;
  if (shape.kind === "cone") {
    cosHalf = Math.cos(shape.halfAngle);
    baseRadius = shape.baseRadius;
    lenMin = shape.length[0];
    lenMax = shape.length[1];
  }
  let tubeMin = 0, tubeMax = 0, donArc = TAU;
  if (shape.kind === "donut") {
    donR = shape.radius;
    tubeMin = shape.tube[0];
    tubeMax = shape.tube[1];
    donArc = shape.arc ?? TAU;
  }
  let rectW = 0, rectH = 0;
  if (shape.kind === "rectangle") {
    rectW = shape.width;
    rectH = shape.height;
  }
  let gridW = 0, gridH = 0, gridRows = 1, gridCols = 1;
  if (shape.kind === "grid") {
    gridW = shape.width;
    gridH = shape.height;
    gridRows = Math.floor(shape.rows);
    gridCols = Math.floor(shape.columns);
  }
  let arms = 0, armSpread = 0.35, twist = 0;
  if (shape.kind === "disc" && shape.arms !== undefined) {
    arms = shape.arms;
    armSpread = shape.armSpread ?? 0.35;
    twist = shape.twist ?? 0;
  }
  const c0 = desc.color[0], c1 = desc.color[1];
  return {
    shapeKind,
    velMode,
    seed: (desc.seed ?? 1) | 0,
    shapeOrigin: [ox, oy, oz],
    axis: [ax, ay, az],
    t1,
    t2,
    fixedDir: [fx, fy, fz],
    lineTo,
    rMin,
    rMax,
    hemArc,
    donR,
    cosHalf,
    baseRadius,
    lenMin,
    lenMax,
    tubeMin,
    tubeMax,
    donArc,
    arms,
    armSpread,
    twist,
    rectW,
    rectH,
    gridW,
    gridH,
    gridRows,
    gridCols,
    speedMin: desc.speed[0],
    speedMax: desc.speed[1],
    lifeMin: desc.life[0],
    lifeMax: desc.life[1],
    sizeMin: desc.size[0],
    sizeMax: desc.size[1],
    color0: [c0[0], c0[1], c0[2], c0[3]],
    color1: [c1[0], c1[1], c1[2], c1[3]]
  };
}
function gpuEmitPackStatic(f32, u32, cfg) {
  const U = GPU_EMIT_U32_FIELDS;
  const V = GPU_EMIT_VEC4_FIELDS;
  u32[U.shapeKind] = cfg.shapeKind;
  u32[U.velMode] = cfg.velMode;
  u32[U.seed] = cfg.seed >>> 0;
  u32[U.emitMask] = GPU_EMIT_MASK.on;
  f32[V.shapeOrigin] = cfg.shapeOrigin[0];
  f32[V.shapeOrigin + 1] = cfg.shapeOrigin[1];
  f32[V.shapeOrigin + 2] = cfg.shapeOrigin[2];
  f32[V.axis] = cfg.axis[0];
  f32[V.axis + 1] = cfg.axis[1];
  f32[V.axis + 2] = cfg.axis[2];
  f32[V.t1] = cfg.t1[0];
  f32[V.t1 + 1] = cfg.t1[1];
  f32[V.t1 + 2] = cfg.t1[2];
  f32[V.t2] = cfg.t2[0];
  f32[V.t2 + 1] = cfg.t2[1];
  f32[V.t2 + 2] = cfg.t2[2];
  f32[V.fixedDir] = cfg.fixedDir[0];
  f32[V.fixedDir + 1] = cfg.fixedDir[1];
  f32[V.fixedDir + 2] = cfg.fixedDir[2];
  f32[V.radius] = cfg.rMin;
  f32[V.radius + 1] = cfg.rMax;
  f32[V.radius + 2] = cfg.hemArc;
  f32[V.radius + 3] = cfg.donR;
  f32[V.cone] = cfg.cosHalf;
  f32[V.cone + 1] = cfg.baseRadius;
  f32[V.cone + 2] = cfg.lenMin;
  f32[V.cone + 3] = cfg.lenMax;
  f32[V.donut] = cfg.tubeMin;
  f32[V.donut + 1] = cfg.tubeMax;
  f32[V.donut + 2] = cfg.donArc;
  f32[V.donut + 3] = cfg.arms;
  f32[V.misc] = cfg.armSpread;
  f32[V.misc + 1] = cfg.twist;
  f32[V.misc + 2] = cfg.rectW;
  f32[V.misc + 3] = cfg.rectH;
  f32[V.misc2] = cfg.gridW;
  f32[V.misc2 + 1] = cfg.gridH;
  f32[V.misc2 + 2] = cfg.gridRows;
  f32[V.misc2 + 3] = cfg.gridCols;
  if (cfg.lineTo !== null) {
    f32[V.lineTo] = cfg.lineTo[0];
    f32[V.lineTo + 1] = cfg.lineTo[1];
    f32[V.lineTo + 2] = cfg.lineTo[2];
  }
  f32[V.speed] = cfg.speedMin;
  f32[V.speed + 1] = cfg.speedMax;
  f32[V.speed + 2] = cfg.lifeMin;
  f32[V.speed + 3] = cfg.lifeMax;
  f32[V.sizeInherit] = cfg.sizeMin;
  f32[V.sizeInherit + 1] = cfg.sizeMax;
  f32[V.color0] = cfg.color0[0];
  f32[V.color0 + 1] = cfg.color0[1];
  f32[V.color0 + 2] = cfg.color0[2];
  f32[V.color0 + 3] = cfg.color0[3];
  f32[V.color1] = cfg.color1[0];
  f32[V.color1 + 1] = cfg.color1[1];
  f32[V.color1 + 2] = cfg.color1[2];
  f32[V.color1 + 3] = cfg.color1[3];
}

// packages/particles/src/gpuSim.ts
init_src();
init_src();
init_src();
var GPU_STATE_STRIDE = FIELD_NAMES.length;
var GPU_SIM_UNIFORM_BYTES = 448;
var GPU_SIM_UNIFORM_FLOATS = GPU_SIM_UNIFORM_BYTES / 4;
var GPU_SIM_U32_FIELDS = {
  count: 0,
  swapCount: 2,
  forceMask: 32
};
var GPU_SIM_F32_FIELDS = {
  dt: 1,
  drag: 8,
  turbulence: 9,
  attractStrength: 10,
  softening2: 11,
  noiseStrength: 16,
  noiseScale: 17,
  noiseSpeed: 18,
  limit: 19,
  dampen: 20,
  frameJitter: 21,
  tileU: 22,
  tileV: 23
};
var GPU_SIM_VEC4_FIELDS = {
  gravity: 4,
  attractPoint: 12,
  wrapSize: 24,
  wrapCenter: 28
};
var GPU_FORCE_MASK = {
  gravity: 1,
  drag: 2,
  turbulence: 4,
  attract: 8,
  noise: 16,
  limitSpeed: 32,
  wrap: 64
};
function gpuRampLUT(points) {
  if (points.length === 0)
    throw new Error("rune/particles: the GPU sim needs a ramp with at least one point");
  if (points.length > 256) {
    throw new Error(`rune/particles: the GPU sim's ramp is capped at 256 control points (got ${points.length})`);
  }
  const lut = new Float32Array(points.length * 7);
  for (let i = 0;i < points.length; i++) {
    const p = points[i];
    const b = i * 7;
    lut[b] = p.t;
    lut[b + 1] = p.size;
    lut[b + 2] = p.r;
    lut[b + 3] = p.g;
    lut[b + 4] = p.b;
    lut[b + 5] = p.a;
    lut[b + 6] = p.frame ?? 0;
  }
  return lut;
}
var GPU_SORT_UNIFORM_FLOATS = 36;
var GPU_SORT_U32_FIELDS = {
  count: 0,
  padN: 1,
  renderMask: 2,
  workgroups: 3
};
var GPU_SORT_F32_FIELDS = {
  forward: 4,
  planes: 8,
  tileU: 32,
  tileV: 33,
  frameJitter: 34,
  rampMaxSize: 35
};
var GPU_SORT_RENDER_MASK = { cull: 1 };
var GPU_SORT_PAD_KEY = BITONIC_PAD_KEY;
var GPU_SORT_SENTINEL = BITONIC_SENTINEL;
function gpuRampMaxSize(points) {
  let max = 1;
  for (const p of points)
    if (p.size > max)
      max = p.size;
  return max;
}
var PACK_BODY_WGSL = `
  let age = state[b + 6u];
  let life = state[b + 7u];
  var t = 0.0;
  if (life > 0.0) { t = age / life; }
  // the ramp LUT (7-float rows: t, size, r, g, b, a, frame) — sampleRamp's
  // exact walk: clamp → binary search → lerp
  let n = arrayLength(&rampLUT) / 7u;
  var size = 1.0; var r = 1.0; var g = 1.0; var bl = 1.0; var a = 1.0; var frame = 0.0;
  if (n == 1u) {
    size = rampLUT[1]; r = rampLUT[2]; g = rampLUT[3]; bl = rampLUT[4]; a = rampLUT[5]; frame = rampLUT[6];
  } else if (t <= rampLUT[0]) {
    size = rampLUT[1]; r = rampLUT[2]; g = rampLUT[3]; bl = rampLUT[4]; a = rampLUT[5]; frame = rampLUT[6];
  } else {
    let lastR = (n - 1u) * 7u;
    if (t >= rampLUT[lastR]) {
      size = rampLUT[lastR + 1u]; r = rampLUT[lastR + 2u]; g = rampLUT[lastR + 3u];
      bl = rampLUT[lastR + 4u]; a = rampLUT[lastR + 5u]; frame = rampLUT[lastR + 6u];
    } else {
      var lo = 0u; var hi = n - 1u;
      var guard = 0u;
      while (hi - lo > 1u && guard < 32u) {
        let mid = (lo + hi) >> 1u;
        if (rampLUT[mid * 7u] <= t) { lo = mid; } else { hi = mid; }
        guard++;
      }
      let ra = lo * 7u; let rb = hi * 7u;
      let span = rampLUT[rb] - rampLUT[ra];
      var k = 0.0;
      if (span > 0.0) { k = (t - rampLUT[ra]) / span; }
      size = rampLUT[ra + 1u] + (rampLUT[rb + 1u] - rampLUT[ra + 1u]) * k;
      r = rampLUT[ra + 2u] + (rampLUT[rb + 2u] - rampLUT[ra + 2u]) * k;
      g = rampLUT[ra + 3u] + (rampLUT[rb + 3u] - rampLUT[ra + 3u]) * k;
      bl = rampLUT[ra + 4u] + (rampLUT[rb + 4u] - rampLUT[ra + 4u]) * k;
      a = rampLUT[ra + 5u] + (rampLUT[rb + 5u] - rampLUT[ra + 5u]) * k;
      frame = rampLUT[ra + 6u] + (rampLUT[rb + 6u] - rampLUT[ra + 6u]) * k;
    }
  }
  let half = state[b + 8u] * size * 0.5;
  let seed = state[b + 13u];
  // the tile frame: floor + seed·jitter + clamp (the WGSL pack's exact
  // semantics); the frame index rides word 8's high half — the tile
  // ORIGIN is derived shader-side (the material's unpack preamble)
  var fr = floor(frame + seed * P.frameJitter);
  // NaN-safe: every NaN comparison is FALSE — !(fr >= 0) catches NaN and
  // the negatives in one branch (WGSL has no isnan builtin)
  if (!(fr >= 0.0)) { fr = 0.0; }
  let maxFrame = P.tileU * P.tileV - 1.0;
  if (fr > maxFrame) { fr = maxFrame; }
  // Task 183 — THE PACKED RECORD (9 words / 36 bytes): words 0..3 native
  // (pos, age — never quantized); words 4..8 the quantized pairs + the
  // u16 frame. The quantizer's domain guards (NaN→0, ±65504 clamp,
  // 2^-14 flush) run BEFORE pack2x16float — the RNE rounding then
  // matches the JS/GL twins bit-for-bit (the three-dialect contract,
  // instances.ts).
  records[o] = bitcast<u32>(state[b]);
  records[o + 1u] = bitcast<u32>(state[b + 1u]);
  records[o + 2u] = bitcast<u32>(state[b + 2u]);
  records[o + 3u] = bitcast<u32>(age);
  records[o + 4u] = q2(state[b + 3u], state[b + 4u]);
  records[o + 5u] = q2(state[b + 5u], half);
  records[o + 6u] = q2(state[b + 9u] * r, state[b + 10u] * g);
  records[o + 7u] = q2(state[b + 11u] * bl, state[b + 12u] * a);
  records[o + 8u] = q2(seed, 0.0) | (u32(fr) << 16u);
`;
function gpuSimWgsl() {
  const perm = Array.from(PERM, (v) => `${v}u`).join(", ");
  const grads = [];
  for (let g = 0;g < 12; g++) {
    grads.push(`vec3<f32>(${GRAD3[g * 3]}, ${GRAD3[g * 3 + 1]}, ${GRAD3[g * 3 + 2]})`);
  }
  return `
// @rune/particles — the GPGPU sim tier (Task 131; Task 135: the emit entry
// — the GPU-side emission). The state: the FIELD_NAMES rows interleaved
// (17 floats). The entries: emit (the hash-RNG append pass), compact (the
// swap replay), advance (the force walk), pack (the instance records).
// The uniform layout mirrors GPU_SIM_* in gpuSim.ts (448 bytes — the emit
// block rides the same frame-constant uniform).

struct SimParams {
  count : u32,
  dt : f32,
  swapCount : u32,
  _pad0 : u32,
  gravity : vec4<f32>,
  drag : f32,
  turbulence : f32,
  attractStrength : f32,
  softening2 : f32,
  attractPoint : vec4<f32>,
  noiseStrength : f32,
  noiseScale : f32,
  noiseSpeed : f32,
  limit : f32,
  dampen : f32,
  frameJitter : f32,
  tileU : f32,
  tileV : f32,
  wrapSize : vec4<f32>,
  wrapCenter : vec4<f32>,
  forceMask : u32,
  _pad1 : u32,
  _pad2 : u32,
  _pad3 : u32,
  // Task 135 — THE EMIT BLOCK (gpuEmit.ts's layout: 36 floats of forces,
  // then this — the byte offset 144 is 16-aligned, a legal vec4 boundary).
  // emitBase/emitCount: the pre-compaction window; streamBase: the window's
  // first GLOBAL stream index (the hash domain); emitMask: 1 = on.
  emitBase : u32,
  emitCount : u32,
  streamBase : u32,
  emitMask : u32,
  shapeKind : u32,
  velMode : u32,
  seed : u32,
  _padE : u32,
  shapeOrigin : vec4<f32>,  // the spawner's own origin (static)
  atOrigin : vec4<f32>,     // the at() offset (per frame)
  axis : vec4<f32>,
  t1 : vec4<f32>,           // the orthonormal frame (cross(axis, up) / cross(axis, t1))
  t2 : vec4<f32>,
  fixedDir : vec4<f32>,
  radius : vec4<f32>,       // (rMin, rMax, hemArc, donR)
  cone : vec4<f32>,         // (cosHalf, baseRadius, lenMin, lenMax)
  donut : vec4<f32>,        // (tubeMin, tubeMax, donArc, arms)
  misc : vec4<f32>,         // (armSpread, twist, rectW, rectH)
  misc2 : vec4<f32>,        // (gridW, gridH, gridRows, gridCols)
  lineTo : vec4<f32>,
  speed : vec4<f32>,        // (speedMin, speedMax, lifeMin, lifeMax)
  sizeInherit : vec4<f32>,  // (sizeMin, sizeMax, inheritK, _)
  color0 : vec4<f32>,
  color1 : vec4<f32>,
  emitterV : vec4<f32>,     // the inherit source (per frame)
}

@group(0) @binding(0) var<uniform> P : SimParams;
@group(0) @binding(1) var<storage, read_write> state : array<f32>;
@group(0) @binding(2) var<storage, read> swaps : array<vec2<u32>>;
@group(0) @binding(3) var<storage, read_write> records : array<u32>;
@group(0) @binding(4) var<storage, read> rampLUT : array<f32>;

const FSTRIDE : u32 = ${GPU_STATE_STRIDE}u;
const RSTRIDE : u32 = 9u;

// Task 183 — THE RECORD QUANTIZER (the three-dialect contract: this WGSL
// kernel, the JS packer (instances.ts), the GLSL TF twin produce IDENTICAL
// bits). Domain guards first (NaN→0 — WGSL NaN != NaN; ±65504 CLAMP —
// never ±∞: a clamped velocity is a well-defined stretched quad, ∞ is a
// NaN soup through the normalize; the 2^-14 flush kills the subnormal
// halves — the decode stays branch-exact in every dialect), then
// pack2x16float's RNE rounding (the CORE builtin — no enable f16 needed).
fn q1(v: f32) -> f32 {
  var x = v;
  if (x != x) { return 0.0; }
  if (x > 65504.0) { x = 65504.0; }
  if (x < -65504.0) { x = -65504.0; }
  if (abs(x) < 6.103515625e-5) { return x * 0.0; }
  return x;
}
fn q2(a: f32, b: f32) -> u32 {
  return pack2x16float(vec2<f32>(q1(a), q1(b)));
}

// ── the simplex noise (the SAME table the CPU evaluates — noise.ts) ────────
var<private> SIM_PERM : array<u32, 512> = array<u32, 512>(${perm});
var<private> SIM_GRADS : array<vec3<f32>, 12> = array<vec3<f32>, 12>(${grads.join(", ")});

fn simplex3(v : vec3<f32>) -> f32 {
  let F3 = 0.333333333333;
  let G3 = 0.166666666667;
  let s = (v.x + v.y + v.z) * F3;
  let i = i32(floor(v.x + s));
  let j = i32(floor(v.y + s));
  let k = i32(floor(v.z + s));
  let t = f32(i + j + k) * G3;
  let x0 = v.x - (f32(i) - t);
  let y0 = v.y - (f32(j) - t);
  let z0 = v.z - (f32(k) - t);
  // the simplex containing (x0, y0, z0): the offset ranking
  var i1 = 0; var j1 = 0; var k1 = 0; var i2 = 0; var j2 = 0; var k2 = 0;
  if (x0 >= y0) {
    if (y0 >= z0) { i1 = 1; j1 = 0; k1 = 0; i2 = 1; j2 = 1; k2 = 0; }
    else if (x0 >= z0) { i1 = 1; j1 = 0; k1 = 0; i2 = 1; j2 = 0; k2 = 1; }
    else { i1 = 0; j1 = 0; k1 = 1; i2 = 1; j2 = 0; k2 = 1; }
  } else {
    if (y0 < z0) { i1 = 0; j1 = 0; k1 = 1; i2 = 0; j2 = 1; k2 = 1; }
    else if (x0 < z0) { i1 = 0; j1 = 1; k1 = 0; i2 = 0; j2 = 1; k2 = 1; }
    else { i1 = 0; j1 = 1; k1 = 0; i2 = 1; j2 = 1; k2 = 0; }
  }
  let x1 = x0 - f32(i1) + G3; let y1 = y0 - f32(j1) + G3; let z1 = z0 - f32(k1) + G3;
  let x2 = x0 - f32(i2) + 2.0 * G3; let y2 = y0 - f32(j2) + 2.0 * G3; let z2 = z0 - f32(k2) + 2.0 * G3;
  let x3 = x0 - 1.0 + 3.0 * G3; let y3 = y0 - 1.0 + 3.0 * G3; let z3 = z0 - 1.0 + 3.0 * G3;
  let ii = u32(i & 255); let jj = u32(j & 255); let kk = u32(k & 255);
  var n = 0.0;
  var t0 = 0.6 - x0 * x0 - y0 * y0 - z0 * z0;
  if (t0 > 0.0) {
    let g = SIM_PERM[ii + SIM_PERM[jj + SIM_PERM[kk]]] % 12u;
    t0 = t0 * t0;
    n += t0 * t0 * dot(SIM_GRADS[g], vec3<f32>(x0, y0, z0));
  }
  var t1 = 0.6 - x1 * x1 - y1 * y1 - z1 * z1;
  if (t1 > 0.0) {
    let g = SIM_PERM[ii + u32(i1) + SIM_PERM[jj + u32(j1) + SIM_PERM[kk + u32(k1)]]] % 12u;
    t1 = t1 * t1;
    n += t1 * t1 * dot(SIM_GRADS[g], vec3<f32>(x1, y1, z1));
  }
  var t2 = 0.6 - x2 * x2 - y2 * y2 - z2 * z2;
  if (t2 > 0.0) {
    let g = SIM_PERM[ii + u32(i2) + SIM_PERM[jj + u32(j2) + SIM_PERM[kk + u32(k2)]]] % 12u;
    t2 = t2 * t2;
    n += t2 * t2 * dot(SIM_GRADS[g], vec3<f32>(x2, y2, z2));
  }
  var t3 = 0.6 - x3 * x3 - y3 * y3 - z3 * z3;
  if (t3 > 0.0) {
    let g = SIM_PERM[ii + 1u + SIM_PERM[jj + 1u + SIM_PERM[kk + 1u]]] % 12u;
    t3 = t3 * t3;
    n += t3 * t3 * dot(SIM_GRADS[g], vec3<f32>(x3, y3, z3));
  }
  return 32.0 * n;
}

fn wrapAxis(d : f32, size : f32) -> f32 {
  var m = (d + size * 0.5) % size;
  if (m < 0.0) { m += size; }
  return m - size * 0.5;
}

// ── Task 135 — the integer hash (@rune/core random.ts's hash01, bit-
//    identical in u32: Math.imul wraps mod 2^32 exactly like WGSL's u32
//    arithmetic; the quotient's f32 rounding may flip the last ULP of a
//    lerp — the 1-ULP parity class, invisible at life/size scales) ────────
fn hash01f(seed : u32, index : u32, salt : u32) -> f32 {
  var h = seed * 374761393u + index * 668265263u + salt * 2246822519u;
  h = (h ^ (h >> 13u)) * 1274126177u;
  h = h ^ (h >> 16u);
  return f32(h) / 4294967296.0;
}

// ── emit: THE GPU-SIDE EMISSION (Task 135) — the hash-RNG append pass.
// Thread i writes the newborn row at slot (emitBase + i): the SAME spawner
// math the CPU reference evaluates (spawn.ts's closed-form shapes, the
// SAME salt streams — GPU_EMIT_SALTS), the position/velocity/color/seed
// GPU-authoritative from birth. Runs BEFORE the compact replay, exactly
// where the CPU emit-block upload used to land. ─────────────────────────
@compute @workgroup_size(64)
fn emit(@builtin(global_invocation_id) gid : vec3<u32>) {
  let i = gid.x;
  if ((P.emitMask & 1u) == 0u) { return; }
  if (i >= P.emitCount) { return; }
  let slot = P.emitBase + i;
  let gi = P.streamBase + i; // the GLOBAL stream index — the hash domain
  let sd = P.seed;
  let u = hash01f(sd, gi, ${GPU_EMIT_SALTS.dir}u);
  let v = hash01f(sd, gi, ${GPU_EMIT_SALTS.dir + 100}u);
  var px = P.shapeOrigin.x; var py = P.shapeOrigin.y; var pz = P.shapeOrigin.z;
  var dx = P.fixedDir.x; var dy = P.fixedDir.y; var dz = P.fixedDir.z;

  if (P.shapeKind == 1u) { // sphere — a uniform direction + the radius band
    let z = 1.0 - 2.0 * u;
    let s = sqrt(max(0.0, 1.0 - z * z));
    let phi = 6.283185307179586 * v;
    dx = s * cos(phi); dy = s * sin(phi); dz = z;
    let r = P.radius.x + (P.radius.y - P.radius.x) * hash01f(sd, gi, ${GPU_EMIT_SALTS.p0}u);
    px = P.shapeOrigin.x + dx * r; py = P.shapeOrigin.y + dy * r; pz = P.shapeOrigin.z + dz * r;
  } else if (P.shapeKind == 2u) { // cone — the fan-compressed lobe + the base disc
    let z = 1.0 - (1.0 - P.cone.x) * u;
    let s = sqrt(max(0.0, 1.0 - z * z));
    let phi = 6.283185307179586 * v;
    dx = P.axis.x * z + (P.t1.x * cos(phi) + P.t2.x * sin(phi)) * s;
    dy = P.axis.y * z + (P.t1.y * cos(phi) + P.t2.y * sin(phi)) * s;
    dz = P.axis.z * z + (P.t1.z * cos(phi) + P.t2.z * sin(phi)) * s;
    let rr = P.cone.y * sqrt(hash01f(sd, gi, ${GPU_EMIT_SALTS.p0}u));
    let rphi = 6.283185307179586 * hash01f(sd, gi, ${GPU_EMIT_SALTS.p1}u);
    let stretch = P.cone.z + (P.cone.w - P.cone.z) * hash01f(sd, gi, ${GPU_EMIT_SALTS.p2}u);
    let cx = cos(rphi) * rr; let cy = sin(rphi) * rr;
    px = P.shapeOrigin.x + P.t1.x * cx + P.t2.x * cy + P.axis.x * stretch;
    py = P.shapeOrigin.y + P.t1.y * cx + P.t2.y * cy + P.axis.y * stretch;
    pz = P.shapeOrigin.z + P.t1.z * cx + P.t2.z * cy + P.axis.z * stretch;
  } else if (P.shapeKind == 3u) { // disc — the area-uniform annulus (+ the arms)
    let r2 = P.radius.x * P.radius.x + (P.radius.y * P.radius.y - P.radius.x * P.radius.x) * u;
    let rr = sqrt(r2);
    var phi = 6.283185307179586 * v;
    if (P.donut.w >= 1.0) { // arms
      let arm = floor(hash01f(sd, gi, ${GPU_EMIT_SALTS.p0}u) * P.donut.w);
      let scatter = (hash01f(sd, gi, ${GPU_EMIT_SALTS.p1}u) - 0.5) * 2.0 * P.misc.x;
      let tR = (rr - P.radius.x) / max(1e-6, P.radius.y - P.radius.x);
      phi = arm * (6.283185307179586 / P.donut.w) + P.misc.y * tR + scatter;
    }
    px = P.shapeOrigin.x + (P.t1.x * cos(phi) + P.t2.x * sin(phi)) * rr;
    py = P.shapeOrigin.y + (P.t1.y * cos(phi) + P.t2.y * sin(phi)) * rr;
    pz = P.shapeOrigin.z + (P.t1.z * cos(phi) + P.t2.z * sin(phi)) * rr;
  } else if (P.shapeKind == 4u) { // hemisphere — the area-correct dome
    let cosTheta = u;
    let sinTheta = sqrt(max(0.0, 1.0 - cosTheta * cosTheta));
    let phi = P.radius.z * v;
    dx = P.axis.x * cosTheta + (P.t1.x * cos(phi) + P.t2.x * sin(phi)) * sinTheta;
    dy = P.axis.y * cosTheta + (P.t1.y * cos(phi) + P.t2.y * sin(phi)) * sinTheta;
    dz = P.axis.z * cosTheta + (P.t1.z * cos(phi) + P.t2.z * sin(phi)) * sinTheta;
    let r = P.radius.x + (P.radius.y - P.radius.x) * hash01f(sd, gi, ${GPU_EMIT_SALTS.p0}u);
    px = P.shapeOrigin.x + dx * r; py = P.shapeOrigin.y + dy * r; pz = P.shapeOrigin.z + dz * r;
  } else if (P.shapeKind == 5u) { // donut — the ring + the tube circle
    let phi = P.donut.z * u;
    let tr = P.donut.x + (P.donut.y - P.donut.x) * hash01f(sd, gi, ${GPU_EMIT_SALTS.p0}u);
    let psi = 6.283185307179586 * hash01f(sd, gi, ${GPU_EMIT_SALTS.p1}u);
    let cphi = cos(phi); let sphi = sin(phi); let cpsi = cos(psi); let spsi = sin(psi);
    let rrx = P.t1.x * cphi + P.t2.x * sphi;
    let rry = P.t1.y * cphi + P.t2.y * sphi;
    let rrz = P.t1.z * cphi + P.t2.z * sphi;
    px = P.shapeOrigin.x + rrx * (P.radius.w + tr * cpsi) + P.axis.x * (tr * spsi);
    py = P.shapeOrigin.y + rry * (P.radius.w + tr * cpsi) + P.axis.y * (tr * spsi);
    pz = P.shapeOrigin.z + rrz * (P.radius.w + tr * cpsi) + P.axis.z * (tr * spsi);
  } else if (P.shapeKind == 6u) { // rectangle — the plane patch ⊥ axis
    let hx = (u - 0.5) * P.misc.z; let hy = (v - 0.5) * P.misc.w;
    px = P.shapeOrigin.x + P.t1.x * hx + P.t2.x * hy;
    py = P.shapeOrigin.y + P.t1.y * hx + P.t2.y * hy;
    pz = P.shapeOrigin.z + P.t1.z * hx + P.t2.z * hy;
  } else if (P.shapeKind == 7u) { // grid — the hash-picked cell ('random')
    let col = floor(hash01f(sd, gi, ${GPU_EMIT_SALTS.p0}u) * P.misc2.w);
    let row = floor(hash01f(sd, gi, ${GPU_EMIT_SALTS.p1}u) * P.misc2.z);
    let gx = ((col + 0.5) / P.misc2.w - 0.5) * P.misc2.x;
    let gy = ((row + 0.5) / P.misc2.z - 0.5) * P.misc2.y;
    px = P.shapeOrigin.x + P.t1.x * gx + P.t2.x * gy;
    py = P.shapeOrigin.y + P.t1.y * gx + P.t2.y * gy;
    pz = P.shapeOrigin.z + P.t1.z * gx + P.t2.z * gy;
  } else if (P.shapeKind == 8u) { // line — the uniform span ('random')
    px = P.shapeOrigin.x + (P.lineTo.x - P.shapeOrigin.x) * u;
    py = P.shapeOrigin.y + (P.lineTo.y - P.shapeOrigin.y) * u;
    pz = P.shapeOrigin.z + (P.lineTo.z - P.shapeOrigin.z) * u;
  }

  // the velocity mode overrides (radial/tangential read the SHAPE-LOCAL
  // position — the at() translation comes after, the CPU's own order)
  if (P.velMode == 2u) { // radial
    let rx = px - P.shapeOrigin.x; let ry = py - P.shapeOrigin.y; let rz = pz - P.shapeOrigin.z;
    let l = sqrt(rx * rx + ry * ry + rz * rz);
    if (l > 1e-12) {
      dx = rx / l; dy = ry / l; dz = rz / l;
    } else {
      // the degenerate scatter (Task 124's fix — a uniform random direction)
      let theta = 6.283185307179586 * hash01f(sd, gi, ${GPU_EMIT_SALTS.scat0}u);
      let cphi = 2.0 * hash01f(sd, gi, ${GPU_EMIT_SALTS.scat1}u) - 1.0;
      let sphi = sqrt(max(0.0, 1.0 - cphi * cphi));
      dx = sphi * cos(theta); dy = sphi * sin(theta); dz = cphi;
    }
  } else if (P.velMode == 3u) { // axis
    dx = P.axis.x; dy = P.axis.y; dz = P.axis.z;
  } else if (P.velMode == 4u) { // tangential — cross(axis, radial)
    let rx = px - P.shapeOrigin.x; let ry = py - P.shapeOrigin.y; let rz = pz - P.shapeOrigin.z;
    dx = P.axis.y * rz - P.axis.z * ry;
    dy = P.axis.z * rx - P.axis.x * rz;
    dz = P.axis.x * ry - P.axis.y * rx;
    let l = sqrt(dx * dx + dy * dy + dz * dz);
    if (l > 1e-12) { dx = dx / l; dy = dy / l; dz = dz / l; }
    else { dx = P.axis.x; dy = P.axis.y; dz = P.axis.z; }
  }
  // velMode 1 (fixed) / 5 (lobe): keep the shape branch's direction

  let spd = P.speed.x + (P.speed.y - P.speed.x) * hash01f(sd, gi, ${GPU_EMIT_SALTS.spd}u);
  let mixC = hash01f(sd, gi, ${GPU_EMIT_SALTS.col}u);
  let life = P.speed.z + (P.speed.w - P.speed.z) * hash01f(sd, gi, ${GPU_EMIT_SALTS.life}u);
  let size = P.sizeInherit.x + (P.sizeInherit.y - P.sizeInherit.x) * hash01f(sd, gi, ${GPU_EMIT_SALTS.size}u);
  let seedF = hash01f(sd, gi, ${GPU_EMIT_SALTS.seed}u);
  let k = P.sizeInherit.z; // inheritK

  let b = slot * FSTRIDE;
  state[b] = px + P.atOrigin.x;
  state[b + 1u] = py + P.atOrigin.y;
  state[b + 2u] = pz + P.atOrigin.z;
  state[b + 3u] = dx * spd + P.emitterV.x * k;
  state[b + 4u] = dy * spd + P.emitterV.y * k;
  state[b + 5u] = dz * spd + P.emitterV.z * k;
  state[b + 6u] = 0.0; // age — born this frame
  state[b + 7u] = life;
  state[b + 8u] = size;
  state[b + 9u] = P.color0.x + (P.color1.x - P.color0.x) * mixC;
  state[b + 10u] = P.color0.y + (P.color1.y - P.color0.y) * mixC;
  state[b + 11u] = P.color0.z + (P.color1.z - P.color0.z) * mixC;
  state[b + 12u] = P.color0.w + (P.color1.w - P.color0.w) * mixC;
  state[b + 13u] = seedF;
  state[b + 14u] = state[b]; // tx/ty/tz: no target → the spawn position
  state[b + 15u] = state[b + 1u];
  state[b + 16u] = state[b + 2u];
}

// ── compact: the CPU's swap list, replayed IN ORDER (a single thread — the
// list is per-frame deaths, tens; the order is the CPU compaction's own) ────
@compute @workgroup_size(1)
fn compact(@builtin(global_invocation_id) gid : vec3<u32>) {
  if (gid.x != 0u) { return; }
  for (var s = 0u; s < P.swapCount; s++) {
    let pair = swaps[s];
    let dstSlot = pair.x * FSTRIDE;
    let srcSlot = pair.y * FSTRIDE; // 'from' is a RESERVED WGSL keyword
    for (var f = 0u; f < FSTRIDE; f++) {
      state[dstSlot + f] = state[srcSlot + f];
    }
  }
}

// ── advance: the force walk (the reference order: drag → limit → gravity →
// attract → turbulence → noise), the integration, age += dt, the wrap ──────
@compute @workgroup_size(64)
fn advance(@builtin(global_invocation_id) gid : vec3<u32>) {
  let i = gid.x;
  if (i >= P.count) { return; }
  let b = i * FSTRIDE;
  var px = state[b]; var py = state[b + 1u]; var pz = state[b + 2u];
  var vx = state[b + 3u]; var vy = state[b + 4u]; var vz = state[b + 5u];
  let age = state[b + 6u];
  let seed = state[b + 13u];
  if ((P.forceMask & 2u) != 0u) {
    let k = exp(-P.drag * P.dt);
    vx *= k; vy *= k; vz *= k;
  }
  if ((P.forceMask & 32u) != 0u) {
    let speed = sqrt(vx * vx + vy * vy + vz * vz);
    if (speed > P.limit && speed > 1e-9) {
      var k = 1.0 - ((speed - P.limit) / speed) * P.dampen * P.dt * 20.0;
      if (k < 0.0) { k = 0.0; }
      vx *= k; vy *= k; vz *= k;
    }
  }
  if ((P.forceMask & 1u) != 0u) {
    vx += P.gravity.x * P.dt;
    vy += P.gravity.y * P.dt;
    vz += P.gravity.z * P.dt;
  }
  if ((P.forceMask & 8u) != 0u) {
    let dx = P.attractPoint.x - px;
    let dy = P.attractPoint.y - py;
    let dz = P.attractPoint.z - pz;
    let r2 = dx * dx + dy * dy + dz * dz;
    let r = sqrt(r2);
    if (r > 1e-6) {
      let k = P.attractStrength * P.dt / (r * (r2 + P.softening2));
      vx += dx * k; vy += dy * k; vz += dz * k;
    }
  }
  if ((P.forceMask & 4u) != 0u) {
    let t = age * 5.0 + seed * 37.0;
    vx += sin(t) * P.turbulence * P.dt;
    vy += sin(t * 1.7 + 11.3) * P.turbulence * P.dt;
    vz += cos(t * 0.9 + 4.7) * P.turbulence * P.dt;
  }
  if ((P.forceMask & 16u) != 0u) {
    // the simplex flow — the CPU reference's exact coordinate mapping
    let adrift = age * P.noiseSpeed;
    let so = seed * 13.7;
    let sx = px * P.noiseScale + adrift;
    let sy = py * P.noiseScale;
    let sz = pz * P.noiseScale;
    vx += simplex3(vec3<f32>(sx, sy + so, sz + 5.3)) * P.noiseStrength * P.dt;
    vy += simplex3(vec3<f32>(sx + 11.7, sy + adrift, sz + 9.1 + so)) * P.noiseStrength * P.dt;
    vz += simplex3(vec3<f32>(sx + 3.1, sy + 7.7 + so, sz + adrift)) * P.noiseStrength * P.dt;
  }
  px += vx * P.dt; py += vy * P.dt; pz += vz * P.dt;
  if ((P.forceMask & 64u) != 0u) {
    if (P.wrapSize.x > 0.0) { px = P.wrapCenter.x + wrapAxis(px - P.wrapCenter.x, P.wrapSize.x); }
    if (P.wrapSize.y > 0.0) { py = P.wrapCenter.y + wrapAxis(py - P.wrapCenter.y, P.wrapSize.y); }
    if (P.wrapSize.z > 0.0) { pz = P.wrapCenter.z + wrapAxis(pz - P.wrapCenter.z, P.wrapSize.z); }
  }
  state[b] = px; state[b + 1u] = py; state[b + 2u] = pz;
  state[b + 3u] = vx; state[b + 4u] = vy; state[b + 5u] = vz;
  state[b + 6u] = age + P.dt;
}

// ── pack: the 9-word packed instance records (packInstances' GPU twin —
// the record layout of the BILLBOARD material / INSTANCE_LAYOUT; the body is
// PACK_BODY_WGSL — SHARED with the sort family's sorted pack entry) ──────
@compute @workgroup_size(64)
fn pack(@builtin(global_invocation_id) gid : vec3<u32>) {
  let i = gid.x;
  if (i >= P.count) { return; }
  let b = i * FSTRIDE;
  let o = i * RSTRIDE;
${PACK_BODY_WGSL}}
`;
}
function gpuSortWgsl() {
  return `
// @rune/particles — Task 134: the GPU render tier (the sort/cull family).
// The SAME four buffers as the sim family, one slot shifted: the pairs ride
// binding 1 (rw), the state drops to binding 2 (ro — read only).

struct SortParams {
  count : u32,
  padN : u32,
  renderMask : u32,
  workgroups : u32,
  forward : vec4<f32>,
  planes : array<vec4<f32>, 6>,
  tileU : f32,
  tileV : f32,
  frameJitter : f32,
  rampMaxSize : f32,
}

@group(0) @binding(0) var<uniform> P : SortParams;
@group(0) @binding(1) var<storage, read_write> pairs : array<vec2<f32>>;
@group(0) @binding(2) var<storage, read> state : array<f32>;
@group(0) @binding(3) var<storage, read_write> records : array<u32>;
@group(0) @binding(4) var<storage, read> rampLUT : array<f32>;

// Task 179 — THE NETWORK CLOCK: the self-driving (k, j) + the arrival
// counter, a 12-byte rw storage buffer at binding 5 (created by the
// orchestrator alongside the pairs). All atomics — the LAST-BLOCK
// advance of the bitonic entry writes k/j only after every workgroup of
// the dispatch counted its arrival (a barrier before each count), so the
// reads of the dispatch are complete before the write exists, and the
// dispatch boundary publishes it to the next pass.
struct NetClock {
  k : atomic<u32>,
  j : atomic<u32>,
  clock : atomic<u32>,
}
@group(0) @binding(5) var<storage, read_write> net : NetClock;

const FSTRIDE : u32 = ${GPU_STATE_STRIDE}u;
const RSTRIDE : u32 = 9u;
const PAD_KEY : f32 = ${GPU_SORT_PAD_KEY};
const SENTINEL : f32 = ${GPU_SORT_SENTINEL}.0;

// Task 183 — the record quantizer pair (q1/q2 — the sim family's own,
// verbatim: the three-dialect contract of instances.ts).
fn q1(v: f32) -> f32 {
  var x = v;
  if (x != x) { return 0.0; }
  if (x > 65504.0) { x = 65504.0; }
  if (x < -65504.0) { x = -65504.0; }
  if (abs(x) < 6.103515625e-5) { return x * 0.0; }
  return x;
}
fn q2(a: f32, b: f32) -> u32 {
  return pack2x16float(vec2<f32>(q1(a), q1(b)));
}

// ── sortKeys: the (key, index) pairs — the negated depth for the visible
// live, the sentinel pair for the culled and the pads ───────────────────
@compute @workgroup_size(64)
fn sortKeys(@builtin(global_invocation_id) gid : vec3<u32>) {
  let i = gid.x;
  if (i >= P.padN) { return; }
  var key = PAD_KEY;
  var idx = SENTINEL;
  if (i < P.count) {
    let b = i * FSTRIDE;
    let px = state[b]; let py = state[b + 1u]; let pz = state[b + 2u];
    var visible = true;
    if ((P.renderMask & 1u) != 0u) {
      // the conservative sphere: spawnSize · rampMax · 0.5 ≥ every drawn
      // extent — a sprite never pops at the screen edge
      let radius = state[b + 8u] * P.rampMaxSize * 0.5;
      for (var pl = 0u; pl < 6u; pl++) {
        let plane = P.planes[pl];
        if (plane.x * px + plane.y * py + plane.z * pz + plane.w <= -radius) {
          visible = false;
        }
      }
    }
    if (visible) {
      key = -(P.forward.x * px + P.forward.y * py + P.forward.z * pz);
      idx = f32(i);
    }
  }
  pairs[i] = vec2<f32>(key, idx);
  // thread 0 seeds THE NETWORK CLOCK (Task 179 — the net buffer's
  // atomics, not the records head: the first canonical pass is (2, 1),
  // the arrival counter starts the frame's first bitonic dispatch from
  // zero. The clock RE-ARMS itself at every advance (the last arrival
  // zeroes it for the next dispatch), so this seed is the frame's own
  // fresh start. The pack entry overwrites the records AFTER the network
  // — with the clock on its own buffer, nothing collides at all.)
  if (i == 0u) {
    atomicStore(&net.k, 2u);
    atomicStore(&net.j, 1u);
    atomicStore(&net.clock, 0u);
  }
}

// ── bitonic: ONE compare-exchange + THE LAST-BLOCK CLOCK (Task 179) ────
// The (k, j) of this pass read from the net buffer's atomics; the low
// thread of (i, i^j) swaps the pair when it violates the block's direction
// ((i & k) == 0 → ascending). The pairs are disjoint per pass — in-place,
// no hazard. AFTER the exchange every workgroup hits the barrier and its
// lane 0 bumps the arrival counter; the LAST workgroup to arrive also
// advances (k, j) — sortStep's own body, verbatim, run by the last block
// instead of a separate dispatch (342 → 171 dispatches per frame). Every
// invocation reaches the barrier (the exchange body is conditional, no
// early return — a return would leave lanes out of the barrier, which is
// undefined behavior in WGSL).
@compute @workgroup_size(64)
fn bitonic(@builtin(global_invocation_id) gid : vec3<u32>) {
  let i = gid.x;
  if (i < P.padN) {
    let k = atomicLoad(&net.k);
    let j = atomicLoad(&net.j);
    if (k != 0u && k <= P.padN) { // done — a defensive no-op
      let p = i ^ j;
      if (p > i) {
        let a = pairs[i];
        let b = pairs[p];
        let asc = (i & k) == 0u;
        if ((a.x > b.x) == asc) {
          pairs[i] = b;
          pairs[p] = a;
        }
      }
    }
  }
  // THE LAST-BLOCK CLOCK — the barrier orders THIS workgroup's (k, j)
  // reads before its count; the count orders the reads of EVERY
  // workgroup before the last block's write (the counter only reaches
  // P.workgroups after all of them counted).
  workgroupBarrier();
  if ((gid.x & 63u) == 0u) { // lane 0 of each 64-wide workgroup
    let arrived = atomicAdd(&net.clock, 1u);
    if (arrived + 1u == P.workgroups) {
      // RE-ARM the counter for the NEXT dispatch: the last arrival owns the
      // reset too (no further atomicAdd can land in THIS dispatch — every
      // workgroup already counted; the next dispatch starts beyond the
      // boundary). Without the re-arm only the FIRST pass ever advances.
      atomicStore(&net.clock, 0u);
      // the last arrival owns the pass advance: j > 1 → (k, j/2);
      // j == 1 → (2k, k); k > padN → done (0, 0).
      var k = atomicLoad(&net.k);
      var j = atomicLoad(&net.j);
      if (k != 0u && k <= P.padN) {
        if (j > 1u) {
          j = j >> 1u;
        } else {
          k = k << 1u;
          j = k >> 1u;
        }
        if (k > P.padN) { k = 0u; j = 0u; }
        atomicStore(&net.k, k);
        atomicStore(&net.j, j);
      }
    }
  }
}

// ── pack (the sorted twin): the record of slot i gathers the state of
// pairs[i].y — a SENTINEL writes the zero record (half extent 0, the
// degenerate instance that draws nothing) ───────────────────────────────
@compute @workgroup_size(64)
fn pack(@builtin(global_invocation_id) gid : vec3<u32>) {
  let i = gid.x;
  if (i >= P.count) { return; }
  let o = i * RSTRIDE;
  let m = pairs[i].y;
  if (m >= SENTINEL) {
    for (var f = 0u; f < RSTRIDE; f++) { records[o + f] = 0u; }
    return;
  }
  let b = u32(m) * FSTRIDE;
${PACK_BODY_WGSL}}
`;
}
// packages/particles/src/gpuSimGl.ts
init_src();
var GPU_GL_TEXELS_PER_PARTICLE = 5;
var GPU_GL_STATE_TEXTURE_W = 2048;
function gpuGlStateTextureH(capacity) {
  return Math.max(1, Math.ceil(capacity * GPU_GL_TEXELS_PER_PARTICLE / GPU_GL_STATE_TEXTURE_W));
}
var GPU_GL_ADVANCE_UNIFORMS = [
  { name: "u_dt", size: 1 },
  { name: "u_gravity", size: 3 },
  { name: "u_drag", size: 1 },
  { name: "u_turbulence", size: 1 },
  { name: "u_attractStrength", size: 1 },
  { name: "u_softening2", size: 1 },
  { name: "u_attractPoint", size: 3 },
  { name: "u_noiseStrength", size: 1 },
  { name: "u_noiseScale", size: 1 },
  { name: "u_noiseSpeed", size: 1 },
  { name: "u_limit", size: 1 },
  { name: "u_dampen", size: 1 },
  { name: "u_wrapSize", size: 3 },
  { name: "u_wrapCenter", size: 3 },
  { name: "u_fDrag", size: 1 },
  { name: "u_fLimit", size: 1 },
  { name: "u_fGravity", size: 1 },
  { name: "u_fAttract", size: 1 },
  { name: "u_fTurb", size: 1 },
  { name: "u_fNoise", size: 1 },
  { name: "u_fWrap", size: 1 }
];
var GPU_GL_ADVANCE_F = {
  dt: 0,
  gravity: 1,
  drag: 4,
  turbulence: 5,
  attractStrength: 6,
  softening2: 7,
  attractPoint: 8,
  noiseStrength: 11,
  noiseScale: 12,
  noiseSpeed: 13,
  limit: 14,
  dampen: 15,
  wrapSize: 16,
  wrapCenter: 19,
  fDrag: 22,
  fLimit: 23,
  fGravity: 24,
  fAttract: 25,
  fTurb: 26,
  fNoise: 27,
  fWrap: 28
};
var GPU_GL_PACK_UNIFORMS = [
  { name: "u_tileU", size: 1 },
  { name: "u_tileV", size: 1 },
  { name: "u_frameJitter", size: 1 },
  { name: "u_rampN", size: 1 }
];
var GPU_GL_PACK_F = {
  tileU: 0,
  tileV: 1,
  frameJitter: 2,
  rampN: 3
};
var GPU_GL_ADVANCE_OUTPUTS = ["v_s0", "v_s1", "v_s2", "v_s3", "v_s4"];
var GPU_GL_PACK_OUTPUTS = ["v_r0", "v_r1", "v_r8"];
var PACK_HALF_GLSL = `
uint bbPackHalf(float v) {
  if (v != v) { return 0u; }                         // NaN → +0
  float x = clamp(v, -65504.0, 65504.0);             // CLAMP, never ±∞
  uint f = floatBitsToUint(x);
  uint s = (f >> 16u) & 0x8000u;
  // FLUSH |v| < 2^-14 → ±0 — the exponent field ≤ 112 (the subnormal
  // range [0, 2^-14), INCLUDING [2^-15, 2^-14) at 112 — the RNE bias
  // below assumes the hidden bit, the guard must be ≤)
  if ((f & 0x7f800000u) <= 0x38000000u) { return s; }
  uint m = (f & 0x7fffffu) + 0x0fffu + (((f & 0x7fffffu) >> 13u) & 1u); // RNE
  uint e = ((f >> 23u) & 0xffu) - 112u;
  if (m >= 0x800000u) { m -= 0x800000u; e = e + 1u; }
  return s | (e << 10u) | (m >> 13u);
}
uint bbPack2(float a, float b) { return bbPackHalf(a) | (bbPackHalf(b) << 16u); }
`;
var GPU_GL_SORTKEYS_UNIFORMS = [
  { name: "u_count", size: 1 },
  { name: "u_cull", size: 1 },
  { name: "u_forward", size: 3 },
  { name: "u_p0", size: 4 },
  { name: "u_p1", size: 4 },
  { name: "u_p2", size: 4 },
  { name: "u_p3", size: 4 },
  { name: "u_p4", size: 4 },
  { name: "u_p5", size: 4 },
  { name: "u_radiusK", size: 1 }
];
var GPU_GL_SORTKEYS_F = {
  count: 0,
  cull: 1,
  forward: 2,
  planes: 5,
  radiusK: 29
};
var GPU_GL_BITONIC_UNIFORMS = [
  { name: "u_k", size: 1 },
  { name: "u_j", size: 1 }
];
var GPU_GL_BITONIC_F = {
  k: 0,
  j: 1
};
var GPU_GL_SORT_OUTPUTS = ["v_pair"];
var GPU_GL_SORT_PAD_KEY = BITONIC_PAD_KEY;
var GPU_GL_SORT_SENTINEL = BITONIC_SENTINEL;
function gpuGlPairsTextureH(capacity) {
  return Math.max(1, Math.ceil((1 << Math.ceil(Math.log2(Math.max(2, capacity)))) / GPU_GL_STATE_TEXTURE_W));
}
function glslSortPrelude() {
  return `
precision highp float;
const int W = ${GPU_GL_STATE_TEXTURE_W};
ivec2 texelOf(int idx) { return ivec2(idx % W, idx / W); }
`;
}
function packBodyGlsl(slot) {
  return `  vec4 s0 = fetchState(${slot}, 0);
  vec4 s1 = fetchState(${slot}, 1);
  vec4 s2 = fetchState(${slot}, 2);
  vec4 s3 = fetchState(${slot}, 3);
  float age = s1.z;
  float life = s1.w;
  float t = life > 0.0 ? age / life : 0.0;
  // the ramp walk — the WGSL pack's exact semantics: clamp → binary
  // search → lerp (sampleRamp's own walk).
  int n = int(u_rampN + 0.5);
  float size = 1.0; float r = 1.0; float g = 1.0; float b = 1.0; float a = 1.0; float frame = 0.0;
  if (n == 1 || t <= rampT(0)) {
    vec4 ra = rampA(0); vec4 rb = rampB(0);
    size = ra.y; r = ra.z; g = ra.w; b = rb.x; a = rb.y; frame = rb.z;
  } else {
    int last = n - 1;
    if (t >= rampT(last)) {
      vec4 ra = rampA(last); vec4 rb = rampB(last);
      size = ra.y; r = ra.z; g = ra.w; b = rb.x; a = rb.y; frame = rb.z;
    } else {
      int lo = 0; int hi = n - 1;
      for (int guard = 0; guard < 32 && hi - lo > 1; guard++) {
        int mid = (lo + hi) / 2;
        if (rampT(mid) <= t) { lo = mid; } else { hi = mid; }
      }
      float span = rampT(hi) - rampT(lo);
      float k = span > 0.0 ? (t - rampT(lo)) / span : 0.0;
      vec4 raLo = rampA(lo); vec4 rbLo = rampB(lo);
      vec4 raHi = rampA(hi); vec4 rbHi = rampB(hi);
      size = mix(raLo.y, raHi.y, k);
      r = mix(raLo.z, raHi.z, k);
      g = mix(raLo.w, raHi.w, k);
      b = mix(rbLo.x, rbHi.x, k);
      a = mix(rbLo.y, rbHi.y, k);
      frame = mix(rbLo.z, rbHi.z, k);
    }
  }
  float halfExtent = s2.x * size * 0.5;
  float seed = s3.y;
  // the tile frame: floor + seed·jitter → clamp
  // (NaN-safe: every NaN comparison is false — !(fr >= 0.0) catches NaN
  // and the negatives in one branch); the frame index rides word 8's high
  // half — the tile ORIGIN is derived shader-side (the material's
  // unpack preamble).
  float fr = floor(frame + seed * u_frameJitter);
  if (!(fr >= 0.0)) { fr = 0.0; }
  float maxFrame = u_tileU * u_tileV - 1.0;
  if (fr > maxFrame) { fr = maxFrame; }
  // Task 183 — THE PACKED RECORD (9 words / 36 bytes): v_r0 carries
  // pos.xyz + age NATIVE; v_r1 the four quantized pair-words; v_r8 the
  // seed|frame word — the packed halves ride as f32 bit patterns (the
  // TF capture moves raw bits; the draw's instance attributes bitcast).
  v_r0 = vec4(s0.x, s0.y, s0.z, age);
  v_r1 = uintBitsToFloat(uvec4(
    bbPack2(s0.w, s1.x),
    bbPack2(s1.y, halfExtent),
    bbPack2(s2.y * r, s2.z * g),
    bbPack2(s2.w * b, s3.x * a)));
  v_r8 = uintBitsToFloat(bbPack2(seed, 0.0) | (uint(fr) << 16u));
`;
}
function gpuRampLUTTexture(points) {
  if (points.length === 0)
    throw new Error("rune/particles: the GPU sim needs a ramp with at least one point");
  if (points.length > 256) {
    throw new Error(`rune/particles: the GPU sim's ramp is capped at 256 control points (got ${points.length})`);
  }
  const lut = new Float32Array(points.length * 8);
  for (let i = 0;i < points.length; i++) {
    const p = points[i];
    const b = i * 8;
    lut[b] = p.t;
    lut[b + 1] = p.size;
    lut[b + 2] = p.r;
    lut[b + 3] = p.g;
    lut[b + 4] = p.b;
    lut[b + 5] = p.a;
    lut[b + 6] = p.frame ?? 0;
  }
  return lut;
}
function glslPrelude(w) {
  const perm = Array.from(PERM, (v) => `${v}u`).join(", ");
  const grads = [];
  for (let g = 0;g < 12; g++) {
    grads.push(`vec3(${GRAD3[g * 3]}, ${GRAD3[g * 3 + 1]}, ${GRAD3[g * 3 + 2]})`);
  }
  return `
precision highp float;
uniform highp sampler2D u_state;
const int W = ${w};
ivec2 texelOf(int idx) { return ivec2(idx % W, idx / W); }
vec4 fetchState(int slot, int row) { return texelFetch(u_state, texelOf(slot * 5 + row), 0); }
// ── the simplex noise (the SAME table the CPU/WGSL evaluate — noise.ts) ────
const uint PERM_T[512] = uint[512](${perm});
const vec3 GRAD_T[12] = vec3[12](${grads.join(", ")});
float simplex3(vec3 v) {
  const float F3 = 0.333333333333;
  const float G3 = 0.166666666667;
  float s = (v.x + v.y + v.z) * F3;
  int i = int(floor(v.x + s));
  int j = int(floor(v.y + s));
  int k = int(floor(v.z + s));
  float t = float(i + j + k) * G3;
  float x0 = v.x - (float(i) - t);
  float y0 = v.y - (float(j) - t);
  float z0 = v.z - (float(k) - t);
  int i1 = 0; int j1 = 0; int k1 = 0; int i2 = 0; int j2 = 0; int k2 = 0;
  if (x0 >= y0) {
    if (y0 >= z0) { i1 = 1; j1 = 0; k1 = 0; i2 = 1; j2 = 1; k2 = 0; }
    else if (x0 >= z0) { i1 = 1; j1 = 0; k1 = 0; i2 = 1; j2 = 0; k2 = 1; }
    else { i1 = 0; j1 = 0; k1 = 1; i2 = 1; j2 = 0; k2 = 1; }
  } else {
    if (y0 < z0) { i1 = 0; j1 = 0; k1 = 1; i2 = 0; j2 = 1; k2 = 1; }
    else if (x0 < z0) { i1 = 0; j1 = 1; k1 = 0; i2 = 0; j2 = 1; k2 = 1; }
    else { i1 = 0; j1 = 1; k1 = 0; i2 = 1; j2 = 1; k2 = 0; }
  }
  float x1 = x0 - float(i1) + G3; float y1 = y0 - float(j1) + G3; float z1 = z0 - float(k1) + G3;
  float x2 = x0 - float(i2) + 2.0 * G3; float y2 = y0 - float(j2) + 2.0 * G3; float z2 = z0 - float(k2) + 2.0 * G3;
  float x3 = x0 - 1.0 + 3.0 * G3; float y3 = y0 - 1.0 + 3.0 * G3; float z3 = z0 - 1.0 + 3.0 * G3;
  uint ii = uint(i & 255); uint jj = uint(j & 255); uint kk = uint(k & 255);
  float n = 0.0;
  float t0 = 0.6 - x0 * x0 - y0 * y0 - z0 * z0;
  if (t0 > 0.0) {
    uint g = PERM_T[ii + PERM_T[jj + PERM_T[kk]]] % 12u;
    t0 = t0 * t0;
    n += t0 * t0 * dot(GRAD_T[g], vec3(x0, y0, z0));
  }
  float t1 = 0.6 - x1 * x1 - y1 * y1 - z1 * z1;
  if (t1 > 0.0) {
    uint g = PERM_T[ii + uint(i1) + PERM_T[jj + uint(j1) + PERM_T[kk + uint(k1)]]] % 12u;
    t1 = t1 * t1;
    n += t1 * t1 * dot(GRAD_T[g], vec3(x1, y1, z1));
  }
  float t2 = 0.6 - x2 * x2 - y2 * y2 - z2 * z2;
  if (t2 > 0.0) {
    uint g = PERM_T[ii + uint(i2) + PERM_T[jj + uint(j2) + PERM_T[kk + uint(k2)]]] % 12u;
    t2 = t2 * t2;
    n += t2 * t2 * dot(GRAD_T[g], vec3(x2, y2, z2));
  }
  float t3 = 0.6 - x3 * x3 - y3 * y3 - z3 * z3;
  if (t3 > 0.0) {
    uint g = PERM_T[ii + 1u + PERM_T[jj + 1u + PERM_T[kk + 1u]]] % 12u;
    t3 = t3 * t3;
    n += t3 * t3 * dot(GRAD_T[g], vec3(x3, y3, z3));
  }
  return 32.0 * n;
}
float wrapAxis(float d, float size) {
  float m = mod(d + size * 0.5, size);
  if (m < 0.0) { m += size; }
  return m - size * 0.5;
}
`;
}
function gpuSimGlAdvanceGlsl() {
  return `#version 300 es
// @rune/particles — the GPGPU TF tier (Task 132): compact+advance, the
// GLSL twin of the WGSL entries. The uniform set mirrors
// GPU_GL_ADVANCE_UNIFORMS (the orchestrator packs them in order).
${glslPrelude(GPU_GL_STATE_TEXTURE_W)}
uniform float u_dt;
uniform vec3 u_gravity;
uniform float u_drag;
uniform float u_turbulence;
uniform float u_attractStrength;
uniform float u_softening2;
uniform vec3 u_attractPoint;
uniform float u_noiseStrength;
uniform float u_noiseScale;
uniform float u_noiseSpeed;
uniform float u_limit;
uniform float u_dampen;
uniform vec3 u_wrapSize;
uniform vec3 u_wrapCenter;
uniform float u_fDrag;
uniform float u_fLimit;
uniform float u_fGravity;
uniform float u_fAttract;
uniform float u_fTurb;
uniform float u_fNoise;
uniform float u_fWrap;
// the provenance: vertex i (the FINAL slot) gathers the pre-state of
// particle a_map[i] (a float — exact for every integer ≤ 2^24).
in float a_map;
// the TF outputs: the 20-float state row (17 fields + 3 pad).
out vec4 v_s0; // px, py, pz, vx
out vec4 v_s1; // vy, vz, age, life
out vec4 v_s2; // size, cr, cg, cb
out vec4 v_s3; // ca, seed, tx, ty
out vec4 v_s4; // tz, pad, pad, pad
void main() {
  int src = int(a_map + 0.5);
  vec4 s0 = fetchState(src, 0);
  vec4 s1 = fetchState(src, 1);
  vec4 s2 = fetchState(src, 2);
  vec4 s3 = fetchState(src, 3);
  vec4 s4 = fetchState(src, 4);
  float px = s0.x; float py = s0.y; float pz = s0.z;
  float vx = s0.w; float vy = s1.x; float vz = s1.y;
  float age = s1.z;
  float seed = s3.y;
  // the force walk — the WGSL advance's exact order
  if (u_fDrag > 0.5) {
    float k = exp(-u_drag * u_dt);
    vx *= k; vy *= k; vz *= k;
  }
  if (u_fLimit > 0.5) {
    float speed = sqrt(vx * vx + vy * vy + vz * vz);
    if (speed > u_limit && speed > 1e-9) {
      float k = 1.0 - ((speed - u_limit) / speed) * u_dampen * u_dt * 20.0;
      if (k < 0.0) { k = 0.0; }
      vx *= k; vy *= k; vz *= k;
    }
  }
  if (u_fGravity > 0.5) {
    vx += u_gravity.x * u_dt;
    vy += u_gravity.y * u_dt;
    vz += u_gravity.z * u_dt;
  }
  if (u_fAttract > 0.5) {
    float dx = u_attractPoint.x - px;
    float dy = u_attractPoint.y - py;
    float dz = u_attractPoint.z - pz;
    float r2 = dx * dx + dy * dy + dz * dz;
    float r = sqrt(r2);
    if (r > 1e-6) {
      float k = u_attractStrength * u_dt / (r * (r2 + u_softening2));
      vx += dx * k; vy += dy * k; vz += dz * k;
    }
  }
  if (u_fTurb > 0.5) {
    float t = age * 5.0 + seed * 37.0;
    vx += sin(t) * u_turbulence * u_dt;
    vy += sin(t * 1.7 + 11.3) * u_turbulence * u_dt;
    vz += cos(t * 0.9 + 4.7) * u_turbulence * u_dt;
  }
  if (u_fNoise > 0.5) {
    // the simplex flow — the CPU/WGSL reference's exact coordinate mapping
    float adrift = age * u_noiseSpeed;
    float so = seed * 13.7;
    float sx = px * u_noiseScale + adrift;
    float sy = py * u_noiseScale;
    float sz = pz * u_noiseScale;
    vx += simplex3(vec3(sx, sy + so, sz + 5.3)) * u_noiseStrength * u_dt;
    vy += simplex3(vec3(sx + 11.7, sy + adrift, sz + 9.1 + so)) * u_noiseStrength * u_dt;
    vz += simplex3(vec3(sx + 3.1, sy + 7.7 + so, sz + adrift)) * u_noiseStrength * u_dt;
  }
  px += vx * u_dt; py += vy * u_dt; pz += vz * u_dt;
  if (u_fWrap > 0.5) {
    if (u_wrapSize.x > 0.0) { px = u_wrapCenter.x + wrapAxis(px - u_wrapCenter.x, u_wrapSize.x); }
    if (u_wrapSize.y > 0.0) { py = u_wrapCenter.y + wrapAxis(py - u_wrapCenter.y, u_wrapSize.y); }
    if (u_wrapSize.z > 0.0) { pz = u_wrapCenter.z + wrapAxis(pz - u_wrapCenter.z, u_wrapSize.z); }
  }
  v_s0 = vec4(px, py, pz, vx);
  v_s1 = vec4(vy, vz, age + u_dt, s1.w);
  v_s2 = s2;
  v_s3 = s3;
  v_s4 = s4;
  gl_Position = vec4(0.0, 0.0, 0.5, 1.0); // never rasterized (discard on)
}
`;
}
function gpuSimGlPackGlsl() {
  return `#version 300 es
// @rune/particles — the GPGPU TF tier (Task 132): the record pack, the
// GLSL twin of the WGSL pack entry. The uniform set mirrors
// GPU_GL_PACK_UNIFORMS.
${glslPrelude(GPU_GL_STATE_TEXTURE_W)}
uniform highp sampler2D u_ramp;
uniform float u_tileU;
uniform float u_tileV;
uniform float u_frameJitter;
uniform float u_rampN;
${PACK_HALF_GLSL}
// the TF outputs: the packed 9-word record (Task 183 — INSTANCE_LAYOUT).
out vec4 v_r0;  // pos.xyz, age (NATIVE f32)
out vec4 v_r1;  // vel.xy | vel.z+half | color.rg | color.ba (f16 pairs, bits)
out float v_r8; // seed (f16, lo) | the atlas frame (u16, hi)
// the ramp LUT: 2 texels per point k — (t, size, r, g) at 2k, (b, a, frame, 0) at 2k+1.
vec4 rampA(int k) { return texelFetch(u_ramp, ivec2(k * 2, 0), 0); }
vec4 rampB(int k) { return texelFetch(u_ramp, ivec2(k * 2 + 1, 0), 0); }
float rampT(int k) { return rampA(k).x; }
void main() {
  int i = gl_VertexID;
${packBodyGlsl("i")}  gl_Position = vec4(0.0, 0.0, 0.5, 1.0); // never rasterized (discard on)
}
`;
}
function gpuSimGlSortKeysGlsl() {
  return `#version 300 es
// @rune/particles — Task 134: the GPU render tier, the sortKeys pass. The
// uniform set mirrors GPU_GL_SORTKEYS_UNIFORMS.
${glslSortPrelude()}
uniform highp sampler2D u_state;
vec4 fetchState(int slot, int row) { return texelFetch(u_state, texelOf(slot * 5 + row), 0); }
uniform float u_count;
uniform float u_cull;
uniform vec3 u_forward;
uniform vec4 u_p0;
uniform vec4 u_p1;
uniform vec4 u_p2;
uniform vec4 u_p3;
uniform vec4 u_p4;
uniform vec4 u_p5;
uniform float u_radiusK;
// the TF output: ONE vec4 row per pair — (key, index, 0, 0).
out vec4 v_pair;
const float PAD_KEY = ${GPU_GL_SORT_PAD_KEY};
const float SENTINEL = ${GPU_GL_SORT_SENTINEL}.0;
bool planeOut(vec4 p, vec3 pos, float radius) {
  return dot(p.xyz, pos) + p.w <= -radius;
}
void main() {
  int i = gl_VertexID;
  float key = PAD_KEY;
  float idx = SENTINEL;
  if (float(i) < u_count) {
    vec4 s0 = fetchState(i, 0); // px, py, pz, vx
    vec4 s2 = fetchState(i, 2); // size, cr, cg, cb
    bool visible = true;
    if (u_cull > 0.5) {
      // the conservative sphere: size · rampMax · 0.5 ≥ every drawn extent
      float radius = s2.x * u_radiusK;
      if (planeOut(u_p0, s0.xyz, radius)) visible = false;
      if (planeOut(u_p1, s0.xyz, radius)) visible = false;
      if (planeOut(u_p2, s0.xyz, radius)) visible = false;
      if (planeOut(u_p3, s0.xyz, radius)) visible = false;
      if (planeOut(u_p4, s0.xyz, radius)) visible = false;
      if (planeOut(u_p5, s0.xyz, radius)) visible = false;
    }
    if (visible) {
      key = -(u_forward.x * s0.x + u_forward.y * s0.y + u_forward.z * s0.z);
      idx = float(i);
    }
  }
  v_pair = vec4(key, idx, 0.0, 0.0);
  gl_Position = vec4(0.0, 0.0, 0.5, 1.0); // never rasterized (discard on)
}
`;
}
function gpuSimGlBitonicGlsl() {
  return `#version 300 es
// @rune/particles — Task 134: the GPU render tier, ONE bitonic
// compare-exchange pass. The uniform set mirrors GPU_GL_BITONIC_UNIFORMS.
${glslSortPrelude()}
uniform highp sampler2D u_pairs;
uniform float u_k;
uniform float u_j;
out vec4 v_pair;
void main() {
  int i = gl_VertexID;
  int p = i ^ int(u_j + 0.5);
  vec4 va = texelFetch(u_pairs, texelOf(i), 0);
  vec4 vb = texelFetch(u_pairs, texelOf(p), 0);
  bool asc = (i & int(u_k + 0.5)) == 0;
  // the smaller-KEY and larger-KEY pair of the two (the index rides along)
  vec4 lo = va.x <= vb.x ? va : vb;
  vec4 hi = va.x <= vb.x ? vb : va;
  if (i < p) { v_pair = asc ? lo : hi; } else { v_pair = asc ? hi : lo; }
  gl_Position = vec4(0.0, 0.0, 0.5, 1.0); // never rasterized (discard on)
}
`;
}
function gpuSimGlPackSortedGlsl() {
  return `#version 300 es
// @rune/particles — Task 134: the GPU render tier, the sorted record pack
// (the WGSL sort family's pack twin). The uniform set mirrors
// GPU_GL_PACK_UNIFORMS.
${glslPrelude(GPU_GL_STATE_TEXTURE_W)}
uniform highp sampler2D u_ramp;
uniform highp sampler2D u_pairs;
uniform float u_tileU;
uniform float u_tileV;
uniform float u_frameJitter;
uniform float u_rampN;
${PACK_HALF_GLSL}
// the TF outputs: the packed 9-word record (Task 183 — INSTANCE_LAYOUT).
out vec4 v_r0;  // pos.xyz, age (NATIVE f32)
out vec4 v_r1;  // vel.xy | vel.z+half | color.rg | color.ba (f16 pairs, bits)
out float v_r8; // seed (f16, lo) | the atlas frame (u16, hi)
// the ramp LUT: 2 texels per point k — (t, size, r, g) at 2k, (b, a, frame, 0) at 2k+1.
vec4 rampA(int k) { return texelFetch(u_ramp, ivec2(k * 2, 0), 0); }
vec4 rampB(int k) { return texelFetch(u_ramp, ivec2(k * 2 + 1, 0), 0); }
float rampT(int k) { return rampA(k).x; }
void main() {
  int i = gl_VertexID;
  vec4 pr = texelFetch(u_pairs, texelOf(i), 0);
  if (pr.y >= ${GPU_GL_SORT_SENTINEL}.0) {
    // the pad/cull sentinel — the ZERO record (a degenerate instance)
    v_r0 = vec4(0.0);
    v_r1 = vec4(0.0);
    v_r8 = 0.0;
    gl_Position = vec4(0.0, 0.0, 0.5, 1.0);
    return;
  }
  int slot = int(pr.y + 0.5);
${packBodyGlsl("slot")}  gl_Position = vec4(0.0, 0.0, 0.5, 1.0); // never rasterized (discard on)
}
`;
}
var GPU_GL_EMIT_UNIFORMS = [
  { name: "u_emitBase", size: 1 },
  { name: "u_emitCount", size: 1 },
  { name: "u_streamLo", size: 1 },
  { name: "u_streamHi", size: 1 },
  { name: "u_shapeKind", size: 1 },
  { name: "u_velMode", size: 1 },
  { name: "u_seedLo", size: 1 },
  { name: "u_seedHi", size: 1 },
  { name: "u_shapeOrigin", size: 3 },
  { name: "u_atOrigin", size: 3 },
  { name: "u_axis", size: 3 },
  { name: "u_t1", size: 3 },
  { name: "u_t2", size: 3 },
  { name: "u_fixedDir", size: 3 },
  { name: "u_lineTo", size: 3 },
  { name: "u_radius", size: 4 },
  { name: "u_cone", size: 4 },
  { name: "u_donut", size: 4 },
  { name: "u_misc", size: 4 },
  { name: "u_misc2", size: 4 },
  { name: "u_speed", size: 4 },
  { name: "u_sizeInherit", size: 3 },
  { name: "u_color0", size: 4 },
  { name: "u_color1", size: 4 },
  { name: "u_emitterV", size: 3 }
];
var GPU_GL_EMIT_F = {
  emitBase: 0,
  emitCount: 1,
  streamLo: 2,
  streamHi: 3,
  shapeKind: 4,
  velMode: 5,
  seedLo: 6,
  seedHi: 7,
  shapeOrigin: 8,
  atOrigin: 11,
  axis: 14,
  t1: 17,
  t2: 20,
  fixedDir: 23,
  lineTo: 26,
  radius: 29,
  cone: 33,
  donut: 37,
  misc: 41,
  misc2: 45,
  speed: 49,
  sizeInherit: 53,
  color0: 56,
  color1: 60,
  emitterV: 64
};
function gpuSimGlEmitGlsl() {
  const S = GPU_EMIT_SALTS;
  return `#version 300 es
// @rune/particles — Task 135: the GPU-side emission, the GLSL twin of the
// WGSL emit entry. The uniform set mirrors GPU_GL_EMIT_UNIFORMS (the
// orchestrator packs them in order).
precision highp float;
uniform float u_emitBase;
uniform float u_emitCount;
uniform float u_streamLo;
uniform float u_streamHi;
uniform float u_shapeKind;
uniform float u_velMode;
uniform float u_seedLo;
uniform float u_seedHi;
uniform vec3 u_shapeOrigin;
uniform vec3 u_atOrigin;
uniform vec3 u_axis;
uniform vec3 u_t1;
uniform vec3 u_t2;
uniform vec3 u_fixedDir;
uniform vec3 u_lineTo;
uniform vec4 u_radius;     // (rMin, rMax, hemArc, donR)
uniform vec4 u_cone;       // (cosHalf, baseRadius, lenMin, lenMax)
uniform vec4 u_donut;      // (tubeMin, tubeMax, donArc, arms)
uniform vec4 u_misc;       // (armSpread, twist, rectW, rectH)
uniform vec4 u_misc2;      // (gridW, gridH, gridRows, gridCols)
uniform vec4 u_speed;      // (speedMin, speedMax, lifeMin, lifeMax)
uniform vec3 u_sizeInherit; // (sizeMin, sizeMax, inheritK)
uniform vec4 u_color0;
uniform vec4 u_color1;
uniform vec3 u_emitterV;
// the TF outputs: the 20-float state row (17 fields + 3 pad).
out vec4 v_s0; // px, py, pz, vx
out vec4 v_s1; // vy, vz, age, life
out vec4 v_s2; // size, cr, cg, cb
out vec4 v_s3; // ca, seed, tx, ty
out vec4 v_s4; // tz, pad, pad, pad

// @rune/core random.ts's hash01 — bit-identical in uint (GLSL ES 3.00's
// uint arithmetic wraps mod 2^32 exactly like Math.imul; the quotient's
// f32 rounding is the same 1-ULP class as the WGSL twin)
float hash01f(uint sd, uint gi, uint salt) {
  uint h = sd * 374761393u + gi * 668265263u + salt * 2246822519u;
  h = (h ^ (h >> 13u)) * 1274126177u;
  h = h ^ (h >> 16u);
  return float(h) / 4294967296.0;
}

const float TAU = 6.283185307179586;

void main() {
  // the 32-bit hash domain from the two float halves (exact to 2^24 each —
  // the halves are 16-bit, the recombination is pure uint) PLUS the
  // window-local vertex index: gi = streamBase + i (the WGSL twin's own
  // streamBase + i — every newborn is its own hash draw)
  uint gi = uint(gl_VertexID) + ((uint(u_streamHi + 0.5) << 16u) | uint(u_streamLo + 0.5));
  uint sd = (uint(u_seedHi + 0.5) << 16u) | uint(u_seedLo + 0.5);
  int shapeKind = int(u_shapeKind + 0.5);
  int velMode = int(u_velMode + 0.5);

  float u = hash01f(sd, gi, ${S.dir}u);
  float v = hash01f(sd, gi, ${S.dir + 100}u);
  vec3 p = u_shapeOrigin;
  vec3 d = u_fixedDir;

  if (shapeKind == 1) { // sphere — a uniform direction + the radius band
    float z = 1.0 - 2.0 * u;
    float s = sqrt(max(0.0, 1.0 - z * z));
    float phi = TAU * v;
    d = vec3(s * cos(phi), s * sin(phi), z);
    float r = u_radius.x + (u_radius.y - u_radius.x) * hash01f(sd, gi, ${S.p0}u);
    p = u_shapeOrigin + d * r;
  } else if (shapeKind == 2) { // cone — the fan-compressed lobe + the base disc
    float z = 1.0 - (1.0 - u_cone.x) * u;
    float s = sqrt(max(0.0, 1.0 - z * z));
    float phi = TAU * v;
    d = u_axis * z + (u_t1 * cos(phi) + u_t2 * sin(phi)) * s;
    float rr = u_cone.y * sqrt(hash01f(sd, gi, ${S.p0}u));
    float rphi = TAU * hash01f(sd, gi, ${S.p1}u);
    float stretch = u_cone.z + (u_cone.w - u_cone.z) * hash01f(sd, gi, ${S.p2}u);
    vec2 c = vec2(cos(rphi) * rr, sin(rphi) * rr);
    p = u_shapeOrigin + u_t1 * c.x + u_t2 * c.y + u_axis * stretch;
  } else if (shapeKind == 3) { // disc — the area-uniform annulus (+ the arms)
    float r2 = u_radius.x * u_radius.x + (u_radius.y * u_radius.y - u_radius.x * u_radius.x) * u;
    float rr = sqrt(r2);
    float phi = TAU * v;
    if (u_donut.w >= 1.0) { // arms
      float arm = floor(hash01f(sd, gi, ${S.p0}u) * u_donut.w);
      float scatter = (hash01f(sd, gi, ${S.p1}u) - 0.5) * 2.0 * u_misc.x;
      float tR = (rr - u_radius.x) / max(1e-6, u_radius.y - u_radius.x);
      phi = arm * (TAU / u_donut.w) + u_misc.y * tR + scatter;
    }
    p = u_shapeOrigin + (u_t1 * cos(phi) + u_t2 * sin(phi)) * rr;
  } else if (shapeKind == 4) { // hemisphere — the area-correct dome
    float cosTheta = u;
    float sinTheta = sqrt(max(0.0, 1.0 - cosTheta * cosTheta));
    float phi = u_radius.z * v;
    d = u_axis * cosTheta + (u_t1 * cos(phi) + u_t2 * sin(phi)) * sinTheta;
    float r = u_radius.x + (u_radius.y - u_radius.x) * hash01f(sd, gi, ${S.p0}u);
    p = u_shapeOrigin + d * r;
  } else if (shapeKind == 5) { // donut — the ring + the tube circle
    float phi = u_donut.z * u;
    float tr = u_donut.x + (u_donut.y - u_donut.x) * hash01f(sd, gi, ${S.p0}u);
    float psi = TAU * hash01f(sd, gi, ${S.p1}u);
    vec3 radial = u_t1 * cos(phi) + u_t2 * sin(phi);
    p = u_shapeOrigin + radial * (u_radius.w + tr * cos(psi)) + u_axis * (tr * sin(psi));
  } else if (shapeKind == 6) { // rectangle — the plane patch ⊥ axis
    vec2 h = vec2((u - 0.5) * u_misc.z, (v - 0.5) * u_misc.w);
    p = u_shapeOrigin + u_t1 * h.x + u_t2 * h.y;
  } else if (shapeKind == 7) { // grid — the hash-picked cell ('random')
    float col = floor(hash01f(sd, gi, ${S.p0}u) * u_misc2.w);
    float row = floor(hash01f(sd, gi, ${S.p1}u) * u_misc2.z);
    vec2 g = vec2((col + 0.5) / u_misc2.w - 0.5, (row + 0.5) / u_misc2.z - 0.5);
    p = u_shapeOrigin + u_t1 * (g.x * u_misc2.x) + u_t2 * (g.y * u_misc2.y);
  } else if (shapeKind == 8) { // line — the uniform span ('random')
    p = u_shapeOrigin + (u_lineTo - u_shapeOrigin) * u;
  }

  // the velocity mode overrides (radial/tangential read the SHAPE-LOCAL
  // position — the at() translation comes after, the CPU's own order)
  if (velMode == 2) { // radial
    vec3 r = p - u_shapeOrigin;
    float l = length(r);
    if (l > 1e-12) {
      d = r / l;
    } else {
      // the degenerate scatter (Task 124's fix — a uniform random direction)
      float theta = TAU * hash01f(sd, gi, ${S.scat0}u);
      float cphi = 2.0 * hash01f(sd, gi, ${S.scat1}u) - 1.0;
      float sphi = sqrt(max(0.0, 1.0 - cphi * cphi));
      d = vec3(sphi * cos(theta), sphi * sin(theta), cphi);
    }
  } else if (velMode == 3) { // axis
    d = u_axis;
  } else if (velMode == 4) { // tangential — cross(axis, radial)
    vec3 r = p - u_shapeOrigin;
    d = cross(u_axis, r);
    float l = length(d);
    if (l > 1e-12) { d = d / l; } else { d = u_axis; }
  }
  // velMode 1 (fixed) / 5 (lobe): keep the shape branch's direction

  float spd = u_speed.x + (u_speed.y - u_speed.x) * hash01f(sd, gi, ${S.spd}u);
  float mixC = hash01f(sd, gi, ${S.col}u);
  float life = u_speed.z + (u_speed.w - u_speed.z) * hash01f(sd, gi, ${S.life}u);
  float size = u_sizeInherit.x + (u_sizeInherit.y - u_sizeInherit.x) * hash01f(sd, gi, ${S.size}u);
  float seedF = hash01f(sd, gi, ${S.seed}u);

  vec3 w = p + u_atOrigin;
  vec3 vel = d * spd + u_emitterV * u_sizeInherit.z;
  vec4 col = mix(u_color0, u_color1, mixC);
  v_s0 = vec4(w, vel.x);                       // px, py, pz, vx
  v_s1 = vec4(vel.y, vel.z, 0.0, life);        // vy, vz, age 0, life
  v_s2 = vec4(size, col.r, col.g, col.b);      // size, cr, cg, cb
  v_s3 = vec4(col.a, seedF, w.x, w.y);         // ca, seed, tx, ty (no target — the spawn position)
  v_s4 = vec4(w.z, 0.0, 0.0, 0.0);            // tz + the pad
  gl_Position = vec4(0.0, 0.0, 0.5, 1.0); // never rasterized (discard on)
}
`;
}
// packages/particles/src/trails.ts
var SCRATCH3 = new Float32Array(6);
// packages/particles/src/meshes.ts
var SCRATCH4 = new Float32Array(6);
// packages/particles/src/facade.ts
init_src();
var MAX_STEP = 1 / 20;
// packages/gl/src/particlesGpuGl.ts
init_src();

// packages/gl/src/particlesGpuConfig.ts
function readGpuTierConfig(facade) {
  const forces = facade.forces;
  const gravity = forces.gravity ?? [0, 0, 0];
  const attract = forces.attract ?? null;
  const noise = forces.noise ?? null;
  const limit = forces.limitSpeed ?? null;
  const wrap = facade.gpuHandoff?.wrapSize ?? null;
  const render = facade.render;
  const wrapSize = wrap ?? [0, 0, 0];
  return {
    gravity,
    drag: forces.drag,
    turbulence: forces.turbulence,
    attract: attract === null ? { point: [0, 0, 0], strength: 0, softening2: 0 } : {
      point: attract.point,
      strength: attract.strength,
      softening2: (attract.softening ?? 0.25) ** 2
    },
    noise: noise === null ? { strength: 0, scale: 0, speed: 0 } : { strength: noise.strength, scale: noise.scale, speed: noise.speed },
    limit: limit === null ? { limit: 0, dampen: 0 } : { limit: limit.limit, dampen: limit.dampen },
    wrapSize,
    active: {
      gravity: gravity[0] !== 0 || gravity[1] !== 0 || gravity[2] !== 0,
      drag: forces.drag > 0,
      turbulence: forces.turbulence !== 0,
      attract: attract !== null,
      noise: noise !== null && noise.strength !== 0,
      limit: limit !== null,
      wrap: wrap !== null && (wrap[0] > 0 || wrap[1] > 0 || wrap[2] > 0)
    },
    tiles: render.tiles ?? [1, 1],
    frameJitter: render.frameJitter ?? 0,
    sort: render.sort === true,
    cull: render.cull === true
  };
}

// packages/gl/src/particlesGpuGl.ts
function gpuGlProvenance(preCount, swaps, swapCount, prov) {
  for (let i = 0;i < preCount; i++)
    prov[i] = i;
  for (let s = 0;s < swapCount; s++) {
    const to = swaps[s * 2];
    const from = swaps[s * 2 + 1];
    prov[to] = prov[from];
  }
}
function packGlEmitStatic(emitUni, cfg) {
  const E = GPU_GL_EMIT_F;
  emitUni[E.shapeKind] = cfg.shapeKind;
  emitUni[E.velMode] = cfg.velMode;
  const sd = cfg.seed >>> 0;
  emitUni[E.seedLo] = sd & 65535;
  emitUni[E.seedHi] = sd >>> 16 & 65535;
  emitUni[E.shapeOrigin] = cfg.shapeOrigin[0];
  emitUni[E.shapeOrigin + 1] = cfg.shapeOrigin[1];
  emitUni[E.shapeOrigin + 2] = cfg.shapeOrigin[2];
  emitUni[E.axis] = cfg.axis[0];
  emitUni[E.axis + 1] = cfg.axis[1];
  emitUni[E.axis + 2] = cfg.axis[2];
  emitUni[E.t1] = cfg.t1[0];
  emitUni[E.t1 + 1] = cfg.t1[1];
  emitUni[E.t1 + 2] = cfg.t1[2];
  emitUni[E.t2] = cfg.t2[0];
  emitUni[E.t2 + 1] = cfg.t2[1];
  emitUni[E.t2 + 2] = cfg.t2[2];
  emitUni[E.fixedDir] = cfg.fixedDir[0];
  emitUni[E.fixedDir + 1] = cfg.fixedDir[1];
  emitUni[E.fixedDir + 2] = cfg.fixedDir[2];
  if (cfg.lineTo !== null) {
    emitUni[E.lineTo] = cfg.lineTo[0];
    emitUni[E.lineTo + 1] = cfg.lineTo[1];
    emitUni[E.lineTo + 2] = cfg.lineTo[2];
  }
  emitUni[E.radius] = cfg.rMin;
  emitUni[E.radius + 1] = cfg.rMax;
  emitUni[E.radius + 2] = cfg.hemArc;
  emitUni[E.radius + 3] = cfg.donR;
  emitUni[E.cone] = cfg.cosHalf;
  emitUni[E.cone + 1] = cfg.baseRadius;
  emitUni[E.cone + 2] = cfg.lenMin;
  emitUni[E.cone + 3] = cfg.lenMax;
  emitUni[E.donut] = cfg.tubeMin;
  emitUni[E.donut + 1] = cfg.tubeMax;
  emitUni[E.donut + 2] = cfg.donArc;
  emitUni[E.donut + 3] = cfg.arms;
  emitUni[E.misc] = cfg.armSpread;
  emitUni[E.misc + 1] = cfg.twist;
  emitUni[E.misc + 2] = cfg.rectW;
  emitUni[E.misc + 3] = cfg.rectH;
  emitUni[E.misc2] = cfg.gridW;
  emitUni[E.misc2 + 1] = cfg.gridH;
  emitUni[E.misc2 + 2] = cfg.gridRows;
  emitUni[E.misc2 + 3] = cfg.gridCols;
  emitUni[E.speed] = cfg.speedMin;
  emitUni[E.speed + 1] = cfg.speedMax;
  emitUni[E.speed + 2] = cfg.lifeMin;
  emitUni[E.speed + 3] = cfg.lifeMax;
  emitUni[E.sizeInherit] = cfg.sizeMin;
  emitUni[E.sizeInherit + 1] = cfg.sizeMax;
  emitUni[E.color0] = cfg.color0[0];
  emitUni[E.color0 + 1] = cfg.color0[1];
  emitUni[E.color0 + 2] = cfg.color0[2];
  emitUni[E.color0 + 3] = cfg.color0[3];
  emitUni[E.color1] = cfg.color1[0];
  emitUni[E.color1 + 1] = cfg.color1[1];
  emitUni[E.color1 + 2] = cfg.color1[2];
  emitUni[E.color1 + 3] = cfg.color1[3];
}
function createGpuParticlesTf(facade, gpu) {
  const handoff = facade.gpuHandoff;
  if (handoff === null) {
    throw new Error('rune/gl: createGpuParticlesTf needs a sim:"gpu" facade (this one runs the CPU tier)');
  }
  const ho = handoff;
  const capacity = facade.capacity;
  const W = GPU_GL_STATE_TEXTURE_W;
  const H = gpuGlStateTextureH(capacity);
  const stateTex = gpu.createTexture(W, H, { format: "rgba32f" });
  const lut = gpuRampLUTTexture(facade.ramp.points);
  const rampW = Math.max(2, facade.ramp.points.length * 2);
  const rampTex = gpu.createTexture(rampW, 1, { format: "rgba32f" });
  gpu.texSubImage2D(rampTex, 0, 0, rampW, 1, lut);
  const stateOut = gpu.createBuffer(new Float32Array(W * H * 4), "dynamic");
  const records = gpu.createBuffer(new Float32Array(capacity * INSTANCE_STRIDE), "dynamic");
  const mapBuf = gpu.createBuffer(new Float32Array(capacity), "dynamic");
  const emitOn = facade.emitGpu;
  const emitPass = emitOn ? gpu.createPass({
    vertex: gpuSimGlEmitGlsl(),
    outputs: GPU_GL_ADVANCE_OUTPUTS,
    uniforms: GPU_GL_EMIT_UNIFORMS
  }) : -1;
  const emitOut = emitOn ? gpu.createBuffer(new Float32Array(capacity * 20), "dynamic") : -1;
  const emitUni = gpu.scratch(GPU_GL_EMIT_UNIFORMS.reduce((n, u) => n + u.size, 0)).f32;
  if (emitOn)
    packGlEmitStatic(emitUni, readGpuEmitConfig(facade.spawnerDesc));
  const cfg = readGpuTierConfig(facade);
  const tiered = cfg.sort || cfg.cull;
  const advPass = gpu.createPass({
    vertex: gpuSimGlAdvanceGlsl(),
    outputs: GPU_GL_ADVANCE_OUTPUTS,
    attributes: [{ name: "a_map", size: 1, stride: 4 }],
    textures: ["u_state"],
    uniforms: GPU_GL_ADVANCE_UNIFORMS
  });
  const packPass = gpu.createPass({
    vertex: gpuSimGlPackGlsl(),
    outputs: GPU_GL_PACK_OUTPUTS,
    textures: ["u_state", "u_ramp"],
    uniforms: GPU_GL_PACK_UNIFORMS
  });
  const maxPadN = bitonicPadCount(capacity);
  const pairsH = gpuGlPairsTextureH(capacity);
  const pairsTex = tiered ? gpu.createTexture(W, pairsH, { format: "rgba32f" }) : -1;
  const pairsOut = tiered ? gpu.createBuffer(new Float32Array(maxPadN * 4), "dynamic") : -1;
  const sortKeysPass = tiered ? gpu.createPass({
    vertex: gpuSimGlSortKeysGlsl(),
    outputs: GPU_GL_SORT_OUTPUTS,
    textures: ["u_state"],
    uniforms: GPU_GL_SORTKEYS_UNIFORMS
  }) : -1;
  const bitonicPass = tiered ? gpu.createPass({
    vertex: gpuSimGlBitonicGlsl(),
    outputs: GPU_GL_SORT_OUTPUTS,
    textures: ["u_pairs"],
    uniforms: GPU_GL_BITONIC_UNIFORMS
  }) : -1;
  const packSortedPass = tiered ? gpu.createPass({
    vertex: gpuSimGlPackSortedGlsl(),
    outputs: GPU_GL_PACK_OUTPUTS,
    textures: ["u_state", "u_ramp", "u_pairs"],
    uniforms: GPU_GL_PACK_UNIFORMS
  }) : -1;
  ho.attached = true;
  const advUni = gpu.scratch(GPU_GL_ADVANCE_UNIFORMS.reduce((n, u) => n + u.size, 0)).f32;
  const packUni = gpu.scratch(GPU_GL_PACK_UNIFORMS.reduce((n, u) => n + u.size, 0)).f32;
  const packF = GPU_GL_PACK_F;
  packUni[packF.tileU] = cfg.tiles[0];
  packUni[packF.tileV] = cfg.tiles[1];
  packUni[packF.frameJitter] = cfg.frameJitter;
  packUni[packF.rampN] = facade.ramp.points.length;
  const A = GPU_GL_ADVANCE_F;
  const a = cfg.active;
  advUni[A.fDrag] = a.drag ? 1 : 0;
  advUni[A.fLimit] = a.limit ? 1 : 0;
  advUni[A.fGravity] = a.gravity ? 1 : 0;
  advUni[A.fAttract] = a.attract ? 1 : 0;
  advUni[A.fTurb] = a.turbulence ? 1 : 0;
  advUni[A.fNoise] = a.noise ? 1 : 0;
  advUni[A.fWrap] = a.wrap ? 1 : 0;
  if (a.gravity) {
    advUni[A.gravity] = cfg.gravity[0];
    advUni[A.gravity + 1] = cfg.gravity[1];
    advUni[A.gravity + 2] = cfg.gravity[2];
  }
  if (a.drag) {
    advUni[A.drag] = cfg.drag;
  }
  if (a.turbulence) {
    advUni[A.turbulence] = cfg.turbulence;
  }
  if (a.attract) {
    advUni[A.attractPoint] = cfg.attract.point[0];
    advUni[A.attractPoint + 1] = cfg.attract.point[1];
    advUni[A.attractPoint + 2] = cfg.attract.point[2];
    advUni[A.attractStrength] = cfg.attract.strength;
    advUni[A.softening2] = cfg.attract.softening2;
  }
  if (a.noise) {
    advUni[A.noiseStrength] = cfg.noise.strength;
    advUni[A.noiseScale] = cfg.noise.scale;
    advUni[A.noiseSpeed] = cfg.noise.speed;
  }
  if (a.limit) {
    advUni[A.limit] = cfg.limit.limit;
    advUni[A.dampen] = cfg.limit.dampen;
  }
  if (a.wrap) {
    advUni[A.wrapSize] = cfg.wrapSize[0];
    advUni[A.wrapSize + 1] = cfg.wrapSize[1];
    advUni[A.wrapSize + 2] = cfg.wrapSize[2];
  }
  const emitPacked = emitOn ? null : new Float32Array(capacity * 20);
  const prov = new Int32Array(capacity);
  const mapFloats = new Float32Array(capacity);
  const skUni = gpu.scratch(GPU_GL_SORTKEYS_UNIFORMS.reduce((n, u) => n + u.size, 0)).f32;
  const btUni = gpu.scratch(GPU_GL_BITONIC_UNIFORMS.reduce((n, u) => n + u.size, 0)).f32;
  const frustumScratch = new Float32Array(24);
  {
    const K = GPU_GL_SORTKEYS_F;
    skUni[K.radiusK] = gpuRampMaxSize(facade.ramp.points) * 0.5;
  }
  const DIAG_AT = 30;
  let diagDone = false;
  const diag = { checked: false, readable: true, sane: true, atFrame: 0, count: 0, zeroRows: 0, nan: 0, halfMax: 0, caMax: 0 };
  const DIAG_ROWS = 7;
  const diagScratch = new Float32Array(DIAG_ROWS * INSTANCE_STRIDE);
  const diagF32 = new Float32Array(1);
  const diagU32 = new Uint32Array(diagF32.buffer);
  function runDiagnostics(frame, count) {
    diagDone = true;
    diag.atFrame = frame;
    diag.count = count;
    const read = gpu.readBuffer(records, diagScratch);
    diag.checked = true;
    diag.readable = read;
    if (!read)
      return;
    let zeroRows = 0;
    let nan = 0;
    let halfMax = 0;
    let caMax = 0;
    const rows = Math.floor(diagScratch.length / INSTANCE_STRIDE);
    for (let i = 0;i < rows; i++) {
      const b = i * INSTANCE_STRIDE;
      let allZero = true;
      for (let k = 0;k < INSTANCE_STRIDE; k++) {
        const v = diagScratch[b + k];
        if (v !== 0) {
          allZero = false;
          if (Number.isNaN(v))
            nan++;
        }
      }
      if (allZero) {
        zeroRows++;
        continue;
      }
      diagF32[0] = diagScratch[b + 5];
      const half = f16BitsToF32(diagU32[0] >>> 16);
      diagF32[0] = diagScratch[b + 7];
      const ca = f16BitsToF32(diagU32[0] >>> 16);
      if (half > halfMax)
        halfMax = half;
      if (ca > caMax)
        caMax = ca;
    }
    diag.zeroRows = zeroRows;
    diag.nan = nan;
    diag.halfMax = halfMax;
    diag.caMax = caMax;
    const rowsSeen = rows - zeroRows;
    diag.sane = !(nan > 0 || count >= rows * INSTANCE_STRIDE && rowsSeen === 0);
    if (!diag.sane) {
      console.warn(`[rune/particles] GPGPU TF diagnostics: the records buffer read back DEGENERATE at frame ${frame} (count ${count}, zeroRows ${zeroRows}/${rows}, nan ${nan}) — the transform-feedback write was dropped or poisoned on this driver; the consumer should step down one rung at a time, pixel-confirming each (the readback itself can be the liar): a conservative reconfiguration of this tier (emit:'cpu', cull off) is worth one live re-verdict before the CPU-tier drop — the reporting Android-Chrome class drops only the full pipeline's passes and renders the minimal tier SANE at the full capacity (Task 149's live minimal-config proof); the terminal safe harbor is the CPU tier (sim:'cpu' — per-frame uploads, no transform feedback, the one configuration every driver renders).`);
    }
  }
  let frameIndex = 0;
  let mapIdentity = false;
  let mapSynced = 0;
  function step(dt, camera) {
    const count = facade.count;
    if (count <= 0 && ho.emitCount === 0 && ho.swapCount === 0)
      return;
    advUni[A.dt] = dt;
    const wc = ho.emitOrigin;
    advUni[A.wrapCenter] = wc[0];
    advUni[A.wrapCenter + 1] = wc[1];
    advUni[A.wrapCenter + 2] = wc[2];
    if (ho.emitCount > 0) {
      if (emitOn) {
        const E = GPU_GL_EMIT_F;
        emitUni[E.emitBase] = ho.emitBase;
        emitUni[E.emitCount] = ho.emitCount;
        const sb = ho.emitStreamBase | 0;
        emitUni[E.streamLo] = sb & 65535;
        emitUni[E.streamHi] = sb >>> 16 & 65535;
        const eo = ho.emitOrigin;
        emitUni[E.atOrigin] = eo[0];
        emitUni[E.atOrigin + 1] = eo[1];
        emitUni[E.atOrigin + 2] = eo[2];
        const ev = ho.emitterV;
        emitUni[E.emitterV] = ev[0];
        emitUni[E.emitterV + 1] = ev[1];
        emitUni[E.emitterV + 2] = ev[2];
        emitUni[E.sizeInherit + 2] = ho.emitInheritK;
        gpu.runPass(emitPass, ho.emitCount, {
          bufferId: emitOut,
          uniformData: emitUni
        });
        const start = ho.emitBase * GPU_GL_TEXELS_PER_PARTICLE;
        const end = start + ho.emitCount * GPU_GL_TEXELS_PER_PARTICLE;
        const y0 = Math.floor(start / W);
        const y1 = Math.floor((end - 1) / W);
        for (let y = y0;y <= y1; y++) {
          const x0 = y === y0 ? start - y * W : 0;
          const x1 = y === y1 ? end - y * W : W;
          gpu.texSubImage2DBuffer(stateTex, x0, y, x1 - x0, 1, emitOut, (y * W + x0 - start) * 16);
        }
      } else {
        const rows = ho.emitRows;
        const n = ho.emitCount;
        for (let i = 0;i < n; i++) {
          const s = i * 17;
          const d = i * 20;
          for (let f = 0;f < 17; f++)
            emitPacked[d + f] = rows[s + f];
          emitPacked[d + 17] = 0;
          emitPacked[d + 18] = 0;
          emitPacked[d + 19] = 0;
        }
        const start = ho.emitBase * GPU_GL_TEXELS_PER_PARTICLE;
        const end = start + n * GPU_GL_TEXELS_PER_PARTICLE;
        const y0 = Math.floor(start / W);
        const y1 = Math.floor((end - 1) / W);
        for (let y = y0;y <= y1; y++) {
          const x0 = y === y0 ? start - y * W : 0;
          const x1 = y === y1 ? end - y * W : W;
          const byteOffset = (y * W + x0 - start) * 16;
          const byteLength = (x1 - x0) * 16;
          gpu.texSubImage2D(stateTex, x0, y, x1 - x0, 1, new Float32Array(emitPacked.buffer, byteOffset, byteLength / 4));
        }
      }
    }
    const preCount = ho.emitBase + ho.emitCount;
    const swapsThisFrame = ho.swapCount > 0;
    if (swapsThisFrame || !mapIdentity || count > mapSynced) {
      gpuGlProvenance(preCount, ho.swaps, ho.swapCount, prov);
      for (let i = 0;i < count; i++)
        mapFloats[i] = prov[i];
      gpu.updateBuffer(mapBuf, mapFloats.subarray(0, count));
      mapIdentity = !swapsThisFrame;
      mapSynced = count;
    }
    gpu.runPass(advPass, count, {
      bufferId: stateOut,
      attribBuffers: [mapBuf],
      textures: [stateTex],
      uniformData: advUni
    });
    const stateRows = Math.max(1, Math.ceil(count * GPU_GL_TEXELS_PER_PARTICLE / W));
    gpu.texSubImage2DBuffer(stateTex, 0, 0, W, stateRows, stateOut, 0);
    if (count > 0 && tiered) {
      let camForward = null;
      let camViewProj = null;
      if (cfg.sort) {
        const fw = camera?.forward;
        if (fw === undefined || fw.length < 3) {
          throw new Error("rune/gl: render.sort needs the camera forward at step(dt, { forward, viewProj }) — the depth key is dot(forward, position)");
        }
        camForward = fw;
      }
      if (cfg.cull) {
        const vp = camera?.viewProj;
        if (vp === undefined || vp.length !== 16) {
          throw new Error("rune/gl: render.cull needs the view-projection at step(dt, { forward, viewProj }) — the six frustum planes come from the frame context mvp (column-major)");
        }
        camViewProj = vp;
      }
      const K = GPU_GL_SORTKEYS_F;
      const padN = bitonicPadCount(count);
      skUni[K.count] = count;
      skUni[K.cull] = cfg.cull ? 1 : 0;
      if (camForward !== null) {
        const fw = camForward;
        skUni[K.forward] = fw[0];
        skUni[K.forward + 1] = fw[1];
        skUni[K.forward + 2] = fw[2];
      }
      if (camViewProj !== null) {
        frustumPlanes(camViewProj, frustumScratch);
        skUni.set(frustumScratch, K.planes);
      }
      const pairsRows = Math.max(1, Math.ceil(padN / W));
      gpu.runPass(sortKeysPass, padN, {
        bufferId: pairsOut,
        textures: [stateTex],
        uniformData: skUni
      });
      gpu.texSubImage2DBuffer(pairsTex, 0, 0, W, pairsRows, pairsOut, 0);
      if (cfg.sort) {
        const B = GPU_GL_BITONIC_F;
        bitonicPassSequence(padN, (k, j) => {
          btUni[B.k] = k;
          btUni[B.j] = j;
          gpu.runPass(bitonicPass, padN, {
            bufferId: pairsOut,
            textures: [pairsTex],
            uniformData: btUni
          });
          gpu.texSubImage2DBuffer(pairsTex, 0, 0, W, pairsRows, pairsOut, 0);
        });
      }
      gpu.runPass(packSortedPass, count, {
        bufferId: records,
        textures: [stateTex, rampTex, pairsTex],
        uniformData: packUni
      });
    } else if (count > 0) {
      gpu.runPass(packPass, count, {
        bufferId: records,
        textures: [stateTex, rampTex],
        uniformData: packUni
      });
    }
    frameIndex++;
    if (!diagDone && frameIndex >= DIAG_AT && count >= diagScratch.length) {
      runDiagnostics(frameIndex, count);
    }
  }
  return {
    step,
    get recordsBufferId() {
      return records;
    },
    get stateBufferId() {
      return stateOut;
    },
    get diagnostics() {
      return diag;
    },
    dispose() {
      gpu.dispose();
      ho.attached = false;
    }
  };
}

// packages/gl/src/particlesGpu.ts
var WORKGROUP = 64;
function createGpuParticles(facade, backend) {
  const tier = createGpgpu(backend);
  return tier.kind === "transform-feedback" ? createGpuParticlesTf(facade, tier) : createGpuParticlesCompute(facade, tier);
}
function createGpuParticlesCompute(facade, gpu) {
  const handoff = facade.gpuHandoff;
  if (handoff === null) {
    throw new Error('rune/gl: createGpuParticles needs a sim:"gpu" facade (this one runs the CPU tier)');
  }
  const ho = handoff;
  const capacity = facade.capacity;
  const cfg = readGpuTierConfig(facade);
  const stateId = gpu.createBuffer(GPU_STATE_STRIDE * capacity * 4, GPU_BUFFER_USAGE.STORAGE | GPU_BUFFER_USAGE.COPY_DST);
  const swapsId = gpu.createBuffer(2 * capacity * 4, GPU_BUFFER_USAGE.STORAGE | GPU_BUFFER_USAGE.COPY_DST);
  const recordsId = gpu.createBuffer(9 * capacity * 4, GPU_BUFFER_USAGE.STORAGE | GPU_BUFFER_USAGE.VERTEX);
  const lut = gpuRampLUT(facade.ramp.points);
  const rampId = gpu.createBuffer(lut.byteLength, GPU_BUFFER_USAGE.STORAGE | GPU_BUFFER_USAGE.COPY_DST);
  gpu.writeBuffer(rampId, lut);
  const computeId = gpu.createKernel(gpuSimWgsl(), GPU_SIM_UNIFORM_FLOATS * 4, [stateId, swapsId, recordsId, rampId]);
  const tiered = cfg.sort || cfg.cull;
  let sortId = -1;
  const sortScratch = gpu.scratch(GPU_SORT_UNIFORM_FLOATS);
  const frustumScratch = new Float32Array(24);
  if (tiered) {
    const maxPadN = bitonicPadCount(capacity);
    const pairsId = gpu.createBuffer(maxPadN * 8, GPU_BUFFER_USAGE.STORAGE);
    const netId = gpu.createBuffer(16, GPU_BUFFER_USAGE.STORAGE);
    sortId = gpu.createKernel(gpuSortWgsl(), GPU_SORT_UNIFORM_FLOATS * 4, [pairsId, stateId, recordsId, rampId, netId]);
    if (sortId < 0 || pairsId < 0) {
      gpu.dispose();
      throw new Error("rune/gl: createGpuParticles — the facade rejected the sort family (see the GPU error log)");
    }
  }
  if (computeId < 0 || stateId < 0 || swapsId < 0 || recordsId < 0 || rampId < 0) {
    gpu.dispose();
    throw new Error("rune/gl: createGpuParticles — the facade rejected a buffer (see the GPU error log)");
  }
  ho.attached = true;
  const scratch = gpu.scratch(GPU_SIM_UNIFORM_FLOATS);
  const uni = scratch.f32;
  const u32 = scratch.u32;
  const F = GPU_SIM_F32_FIELDS;
  const V = GPU_SIM_VEC4_FIELDS;
  const a = cfg.active;
  let mask = 0;
  if (a.gravity) {
    mask |= GPU_FORCE_MASK.gravity;
    uni[V.gravity] = cfg.gravity[0];
    uni[V.gravity + 1] = cfg.gravity[1];
    uni[V.gravity + 2] = cfg.gravity[2];
  }
  if (a.drag) {
    mask |= GPU_FORCE_MASK.drag;
    uni[F.drag] = cfg.drag;
  }
  if (a.turbulence) {
    mask |= GPU_FORCE_MASK.turbulence;
    uni[F.turbulence] = cfg.turbulence;
  }
  if (a.attract) {
    mask |= GPU_FORCE_MASK.attract;
    uni[V.attractPoint] = cfg.attract.point[0];
    uni[V.attractPoint + 1] = cfg.attract.point[1];
    uni[V.attractPoint + 2] = cfg.attract.point[2];
    uni[F.attractStrength] = cfg.attract.strength;
    uni[F.softening2] = cfg.attract.softening2;
  }
  if (a.noise) {
    mask |= GPU_FORCE_MASK.noise;
    uni[F.noiseStrength] = cfg.noise.strength;
    uni[F.noiseScale] = cfg.noise.scale;
    uni[F.noiseSpeed] = cfg.noise.speed;
  }
  if (a.limit) {
    mask |= GPU_FORCE_MASK.limitSpeed;
    uni[F.limit] = cfg.limit.limit;
    uni[F.dampen] = cfg.limit.dampen;
  }
  if (a.wrap) {
    mask |= GPU_FORCE_MASK.wrap;
    uni[V.wrapSize] = cfg.wrapSize[0];
    uni[V.wrapSize + 1] = cfg.wrapSize[1];
    uni[V.wrapSize + 2] = cfg.wrapSize[2];
  }
  uni[F.tileU] = cfg.tiles[0];
  uni[F.tileV] = cfg.tiles[1];
  uni[F.frameJitter] = cfg.frameJitter;
  u32[GPU_SIM_U32_FIELDS.forceMask] = mask;
  const staticMask = mask;
  const emitOn = facade.emitGpu;
  if (emitOn) {
    gpuEmitPackStatic(uni, u32, readGpuEmitConfig(facade.spawnerDesc));
  }
  {
    const sUni = sortScratch.f32;
    const SU = GPU_SORT_F32_FIELDS;
    sUni[SU.tileU] = cfg.tiles[0];
    sUni[SU.tileV] = cfg.tiles[1];
    sUni[SU.frameJitter] = cfg.frameJitter;
    sUni[SU.rampMaxSize] = gpuRampMaxSize(facade.ramp.points);
  }
  function step(dt, camera) {
    const count = facade.count;
    if (count <= 0 && ho.emitCount === 0 && ho.swapCount === 0)
      return;
    u32[GPU_SIM_U32_FIELDS.count] = count;
    uni[GPU_SIM_F32_FIELDS.dt] = dt;
    u32[GPU_SIM_U32_FIELDS.swapCount] = ho.swapCount;
    u32[GPU_SIM_U32_FIELDS.forceMask] = staticMask;
    const wc = ho.emitOrigin;
    uni[V.wrapCenter] = wc[0];
    uni[V.wrapCenter + 1] = wc[1];
    uni[V.wrapCenter + 2] = wc[2];
    if (ho.swapCount > 0) {
      gpu.writeBuffer(swapsId, ho.swaps, 0, ho.swapCount * 8);
    }
    if (ho.emitCount > 0) {
      if (emitOn) {
        const EU = GPU_EMIT_U32_FIELDS;
        const EV = GPU_EMIT_VEC4_FIELDS;
        u32[EU.emitBase] = ho.emitBase;
        u32[EU.emitCount] = ho.emitCount;
        u32[EU.streamBase] = ho.emitStreamBase | 0;
        const eo = ho.emitOrigin;
        uni[EV.atOrigin] = eo[0];
        uni[EV.atOrigin + 1] = eo[1];
        uni[EV.atOrigin + 2] = eo[2];
        const ev = ho.emitterV;
        uni[EV.emitterV] = ev[0];
        uni[EV.emitterV + 1] = ev[1];
        uni[EV.emitterV + 2] = ev[2];
        uni[EV.sizeInherit + 2] = ho.emitInheritK;
        gpu.runKernel(computeId, "emit", uni, Math.ceil(ho.emitCount / WORKGROUP));
      } else {
        gpu.writeBuffer(stateId, ho.emitRows, ho.emitBase * GPU_STATE_STRIDE * 4, ho.emitCount * GPU_STATE_STRIDE * 4);
      }
    }
    if (ho.swapCount > 0)
      gpu.runKernel(computeId, "compact", uni, 1);
    const workgroups = Math.ceil(count / WORKGROUP);
    if (workgroups > 0) {
      gpu.runKernel(computeId, "advance", uni, workgroups);
      if (tiered) {
        let camForward = null;
        let camViewProj = null;
        if (cfg.sort) {
          const fw = camera?.forward;
          if (fw === undefined || fw.length < 3) {
            throw new Error("rune/gl: render.sort needs the camera forward at step(dt, { forward, viewProj }) — the depth key is dot(forward, position)");
          }
          camForward = fw;
        }
        if (cfg.cull) {
          const vp = camera?.viewProj;
          if (vp === undefined || vp.length !== 16) {
            throw new Error("rune/gl: render.cull needs the view-projection at step(dt, { forward, viewProj }) — the six frustum planes come from the frame context mvp (column-major)");
          }
          camViewProj = vp;
        }
        const sUni = sortScratch.f32;
        const sU32 = sortScratch.u32;
        const SU = GPU_SORT_F32_FIELDS;
        const padN = bitonicPadCount(count);
        sU32[GPU_SORT_U32_FIELDS.count] = count;
        sU32[GPU_SORT_U32_FIELDS.padN] = padN;
        sU32[GPU_SORT_U32_FIELDS.renderMask] = cfg.cull ? GPU_SORT_RENDER_MASK.cull : 0;
        if (camForward !== null) {
          const fw = camForward;
          sUni[SU.forward] = fw[0];
          sUni[SU.forward + 1] = fw[1];
          sUni[SU.forward + 2] = fw[2];
        }
        if (camViewProj !== null) {
          frustumPlanes(camViewProj, frustumScratch);
          sUni.set(frustumScratch, SU.planes);
        }
        const netWorkgroups = Math.ceil(padN / WORKGROUP);
        sU32[GPU_SORT_U32_FIELDS.workgroups] = netWorkgroups;
        gpu.runKernel(sortId, "sortKeys", sUni, netWorkgroups);
        if (cfg.sort) {
          let passes = 0;
          bitonicPassSequence(padN, () => {
            passes++;
          });
          for (let p = 0;p < passes; p++) {
            gpu.runKernel(sortId, "bitonic", sUni, netWorkgroups);
          }
        }
        gpu.runKernel(sortId, "pack", sUni, workgroups);
      } else {
        gpu.runKernel(computeId, "pack", uni, workgroups);
      }
    }
  }
  return {
    step,
    get recordsBufferId() {
      return recordsId;
    },
    get stateBufferId() {
      return stateId;
    },
    dispose() {
      gpu.dispose();
      ho.attached = false;
    }
  };
}
// packages/math/src/mat4.ts
function mat4Identity(out) {
  out.fill(0);
  out[0] = out[5] = out[10] = out[15] = 1;
  return out;
}
function mat4Translation(out, x, y, z) {
  mat4Identity(out);
  out[12] = x;
  out[13] = y;
  out[14] = z;
  return out;
}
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
function mat4RotationX(out, angle) {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  mat4Identity(out);
  out[5] = c;
  out[6] = s;
  out[9] = -s;
  out[10] = c;
  return out;
}
function mat4RotationY(out, angle) {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  mat4Identity(out);
  out[0] = c;
  out[2] = -s;
  out[8] = s;
  out[10] = c;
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
// packages/gl/src/scene.ts
function show(target, options = {}) {
  const spin = options.spin ?? 0.7;
  const background = options.background ?? [0.07, 0.08, 0.11, 1];
  const albedo = options.albedo ?? [0.35, 0.6, 0.95];
  const renderer = createWebGL2Renderer({
    canvas: target,
    clear: { color: background, depth: 1 },
    createGL: options.createGL,
    requestFrame: options.requestFrame,
    now: options.now,
    observeResize: options.observeResize
  });
  const geometry = cube(1);
  const hasTexture = options.texture !== undefined;
  const VERT = `#version 300 es
layout(location = 0) in vec3 position;
layout(location = 1) in vec3 normal;
${hasTexture ? `layout(location = 2) in vec2 uv;
out vec2 v_uv;` : ""}
uniform mat4 u_mvp;
uniform mat4 u_model;
out vec3 v_normal;
void main() {
  v_normal = mat3(u_model) * normal;
  ${hasTexture ? "v_uv = uv;" : ""}
  gl_Position = u_mvp * vec4(position, 1.0);
}`;
  const FRAG = `#version 300 es
precision mediump float;
in vec3 v_normal;
${hasTexture ? `in vec2 v_uv;
uniform sampler2D u_tex;` : ""}
uniform vec3 u_lightDir;
uniform vec3 u_albedo;
out vec4 o_color;
void main() {
  float lambert = max(dot(normalize(v_normal), normalize(u_lightDir)), 0.0);
  ${hasTexture ? `vec3 tex = texture(u_tex, v_uv).rgb;
  o_color = vec4(tex * (0.3 + lambert * 0.7), 1.0);` : "o_color = vec4(u_albedo * (0.3 + lambert * 0.7), 1.0);"}
}`;
  const attributes = {
    position: { data: geometry.positions, size: 3 },
    normal: { data: geometry.normals, size: 3 }
  };
  if (hasTexture)
    attributes.uv = { data: geometry.uvs, size: 2 };
  const uniforms = {
    u_mvp: (p) => p.mvp,
    u_model: (p) => p.model,
    u_lightDir: [0.5, 0.8, 0.6],
    u_albedo: albedo
  };
  let texture;
  if (hasTexture && options.texture !== undefined) {
    const size = options.textureSize ?? 1024;
    texture = renderer.texture(size, size);
  }
  const textures = hasTexture && texture !== undefined ? { u_tex: texture } : undefined;
  const drawCube = renderer.command({
    shader: { glsl: { vertex: VERT, fragment: FRAG } },
    pipeline: { depth: { test: "less", write: true }, raster: { cull: "back" } },
    attributes,
    uniforms,
    textures,
    count: geometry.vertexCount
  });
  if (texture !== undefined && options.texture !== undefined) {
    texture.upload(options.texture, {
      priority: 3,
      onProgress: options.onProgress
    }).done.catch(() => {});
  }
  const view = new Float32Array(16);
  const projection = new Float32Array(16);
  const viewProj = new Float32Array(16);
  const model = new Float32Array(16);
  const rotX = new Float32Array(16);
  const rotated = new Float32Array(16);
  const mvp = new Float32Array(16);
  let cachedAspect = 0;
  mat4Translation(view, 0, 0, -6);
  renderer.frame((ctx, record) => {
    if (ctx.aspect !== cachedAspect) {
      cachedAspect = ctx.aspect;
      mat4Perspective(projection, Math.PI / 4, ctx.aspect, 0.1, 100);
      mat4Multiply(viewProj, projection, view);
    }
    mat4RotationY(model, ctx.time * spin);
    mat4RotationX(rotX, ctx.time * spin * 0.55);
    mat4Multiply(rotated, model, rotX);
    mat4Multiply(mvp, viewProj, rotated);
    record(drawCube, { mvp, model: rotated });
  });
  setBackendLabel("WebGL2", options.badge);
  if (options.label !== undefined)
    setSceneLabel(options.label);
  renderer.start();
  return {
    renderer,
    stop: () => renderer.stop(),
    pause: () => renderer.stop(),
    resume: () => renderer.start()
  };
}
function setBackendLabel(text, selector = "#backend") {
  if (typeof document === "undefined")
    return;
  const label2 = document.querySelector(selector);
  if (label2 !== null)
    label2.textContent = text;
}
function setSceneLabel(text) {
  if (typeof document === "undefined")
    return;
  const label2 = document.querySelector("#scene-label");
  if (label2 !== null)
    label2.textContent = text;
}
// packages/gl/src/showWebgpu.ts
var WGSL_TEX = `
struct Params {
  u_mvp     : mat4x4<f32>,
  u_model   : mat4x4<f32>,
  u_lightDir : vec4<f32>,
}
@group(0) @binding(0) var<uniform> params : Params;
@group(1) @binding(0) var texSampler : sampler;
@group(1) @binding(1) var texTexture : texture_2d<f32>;

struct VSOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) worldNormal : vec3<f32>,
  @location(1) uv : vec2<f32>,
}

@vertex
fn vsMain(
  @location(0) inPos : vec3<f32>,
  @location(1) inNormal : vec3<f32>,
  @location(2) inUv : vec2<f32>,
) -> VSOut {
  var out : VSOut;
  out.pos = params.u_mvp * vec4<f32>(inPos, 1.0);
  out.worldNormal = (params.u_model * vec4<f32>(inNormal, 0.0)).xyz;
  out.uv = inUv;
  return out;
}

@fragment
fn fsMain(frag : VSOut) -> @location(0) vec4<f32> {
  let lambert = max(dot(normalize(frag.worldNormal), normalize(params.u_lightDir.xyz)), 0.0);
  let tex = textureSample(texTexture, texSampler, frag.uv);
  return vec4<f32>(tex.rgb * (0.3 + lambert * 0.7), 1.0);
}`;
var WGSL_FLAT = `
struct Params {
  u_mvp     : mat4x4<f32>,
  u_model   : mat4x4<f32>,
  u_lightDir : vec4<f32>,
  u_albedo   : vec4<f32>,
}
@group(0) @binding(0) var<uniform> params : Params;

struct VSOut {
  @builtin(position) pos : vec4<f32>,
  @location(0) worldNormal : vec3<f32>,
}

@vertex
fn vsMain(
  @location(0) inPos : vec3<f32>,
  @location(1) inNormal : vec3<f32>,
) -> VSOut {
  var out : VSOut;
  out.pos = params.u_mvp * vec4<f32>(inPos, 1.0);
  out.worldNormal = (params.u_model * vec4<f32>(inNormal, 0.0)).xyz;
  return out;
}

@fragment
fn fsMain(frag : VSOut) -> @location(0) vec4<f32> {
  let lambert = max(dot(normalize(frag.worldNormal), normalize(params.u_lightDir.xyz)), 0.0);
  return vec4<f32>(params.u_albedo.rgb * (0.3 + lambert * 0.7), 1.0);
}`;
async function showOnWebGpu(canvas, options) {
  const spin = options.spin ?? 0.7;
  const albedo = options.albedo ?? [0.35, 0.6, 0.95];
  const renderer = await createWebGpuRenderer({
    canvas,
    onGpuError: () => {},
    createGPU: options.createGPU,
    requestFrame: options.requestFrame,
    now: options.now,
    observeResize: options.observeResize
  });
  const geometry = cube(1);
  const hasTexture = options.texture !== undefined;
  let textureId;
  if (hasTexture && options.texture !== undefined) {
    const size = options.textureSize ?? 1024;
    textureId = renderer.gpu.createTexture(size, size);
  }
  const attributes = {
    inPos: { data: geometry.positions, size: 3 },
    inNormal: { data: geometry.normals, size: 3 }
  };
  if (hasTexture)
    attributes.inUv = { data: geometry.uvs, size: 2 };
  const uniforms = {
    u_mvp: (p) => p.mvp,
    u_model: (p) => p.model,
    u_lightDir: [0.5, 0.8, 0.6, 0]
  };
  if (!hasTexture)
    uniforms.u_albedo = [albedo[0], albedo[1], albedo[2], 1];
  const spec = {
    shader: { wgsl: hasTexture ? WGSL_TEX : WGSL_FLAT },
    pipeline: { depth: { test: "less", write: true }, raster: { cull: "back" } },
    uniforms,
    attributes,
    count: geometry.vertexCount
  };
  if (hasTexture && textureId !== undefined) {
    spec.textures = { texTexture: { textureId } };
  }
  const drawCube = renderer.command(spec);
  if (hasTexture && options.texture !== undefined && textureId !== undefined) {
    const { streamTexture: streamTexture2 } = await Promise.resolve().then(() => (init_src(), exports_src));
    streamTexture2(renderer.uploads, options.texture, options.textureSize ?? 1024, options.textureSize ?? 1024, (tile, bytes) => {
      renderer.gpu.texSubImage2D(textureId, tile.x, tile.y, tile.width, tile.height, bytes);
    }, { priority: 3, onProgress: options.onProgress }).done.catch(() => {});
  }
  const view = new Float32Array(16);
  const projection = new Float32Array(16);
  const viewProj = new Float32Array(16);
  const model = new Float32Array(16);
  const rotX = new Float32Array(16);
  const rotated = new Float32Array(16);
  const mvp = new Float32Array(16);
  let cachedAspect = 0;
  mat4Translation(view, 0, 0, -6);
  renderer.frame((ctx, record) => {
    if (ctx.aspect !== cachedAspect) {
      cachedAspect = ctx.aspect;
      mat4Perspective(projection, Math.PI / 4, ctx.aspect, 0.1, 100);
      mat4Multiply(viewProj, projection, view);
    }
    mat4RotationY(model, ctx.time * spin);
    mat4RotationX(rotX, ctx.time * spin * 0.55);
    mat4Multiply(rotated, model, rotX);
    mat4Multiply(mvp, viewProj, rotated);
    record(drawCube, { mvp, model: rotated });
  });
  renderer.start();
  return {
    renderer,
    stop: () => renderer.stop(),
    pause: () => renderer.stop(),
    resume: () => renderer.start()
  };
}

// packages/gl/src/showOn.ts
async function showOn(target, backend, options = {}) {
  return backend === "webgpu" ? bootWebGpu(target, options) : bootWebGl2(target, options);
}
async function bootWebGl2(target, options) {
  try {
    const webgl2 = show(target, options);
    return alive("webgl2", { webgl2 });
  } catch (error) {
    return dead("webgl2", error);
  }
}
async function bootWebGpu(target, options) {
  const canvas = resolveCanvas(target);
  if (!await probeWebGpu()) {
    return dead("webgpu", new Error("WebGPU unavailable: navigator.gpu is missing or no adapter was obtained"));
  }
  try {
    const webgpu = await showOnWebGpu(canvas, options);
    setLabel(options.badge, "WebGPU");
    return alive("webgpu", { webgpu });
  } catch (error) {
    return dead("webgpu", error);
  }
}
function alive(backend, shows) {
  const inner = shows.webgl2 ?? shows.webgpu;
  return {
    backend,
    active: backend,
    ...shows,
    pause: () => inner?.pause(),
    resume: () => inner?.resume(),
    stop: () => inner?.stop()
  };
}
function dead(backend, error) {
  return {
    backend,
    active: null,
    failureReason: error instanceof Error ? error.message : String(error),
    pause: () => {},
    resume: () => {},
    stop: () => {}
  };
}
async function probeWebGpu() {
  if (typeof navigator === "undefined" || !("gpu" in navigator))
    return false;
  try {
    const adapter = await navigator.gpu.requestAdapter();
    return adapter !== null;
  } catch {
    return false;
  }
}
function resolveCanvas(target) {
  if (typeof target !== "string")
    return target;
  if (typeof document === "undefined")
    throw new Error("rune: showOn without DOM requires an element");
  const canvas = document.querySelector(target);
  if (canvas === null)
    throw new Error(`rune: canvas "${target}" not found`);
  return canvas;
}
function setLabel(selector, text) {
  if (typeof document === "undefined")
    return;
  const label2 = document.querySelector(selector ?? "#backend");
  if (label2 !== null)
    label2.textContent = text;
}

// packages/gl/src/showAny.ts
async function showAny(target, options = {}) {
  const canvas = resolveCanvas2(target);
  if (await probeWebGpu()) {
    try {
      const webgpu = await showOnWebGpu(canvas, options);
      setBackendLabel2("WebGPU");
      return { backend: "webgpu", webgpu, stop: () => webgpu.stop() };
    } catch (error) {
      reportFallbackReason(error);
    }
  }
  const fresh = freshCanvas(canvas);
  const webgl2 = show(fresh, options);
  setBackendLabel2("WebGL2 (fallback)", options.badge);
  return { backend: "webgl2", webgl2, stop: () => webgl2.stop() };
}
function resolveCanvas2(target) {
  if (typeof target !== "string")
    return target;
  if (typeof document === "undefined")
    throw new Error("rune: show without DOM requires an element");
  const canvas = document.querySelector(target);
  if (canvas === null)
    throw new Error(`rune: canvas "${target}" not found`);
  return canvas;
}
function freshCanvas(old) {
  const replacement = old.cloneNode(false);
  old.replaceWith(replacement);
  return replacement;
}
function setBackendLabel2(text, selector = "#backend") {
  if (typeof document === "undefined")
    return;
  const label2 = document.querySelector(selector);
  if (label2 !== null)
    label2.textContent = text;
}
function reportFallbackReason(error) {
  if (typeof document === "undefined")
    return;
  const reason = document.querySelector("#reason");
  if (reason === null)
    return;
  reason.style.display = "block";
  reason.textContent = `WebGPU failed to start: ${String(error instanceof Error ? error.message : error)}
Falling back to WebGL2.`;
}
// packages/gl/src/webgpuScope.ts
var WEBUGPU_PROBE_MARKER = "__runeWebgpuProbe";
var WEBUGPU_PROBE_SRC = `self.postMessage({ ${WEBUGPU_PROBE_MARKER}: typeof navigator !== 'undefined' && navigator.gpu !== undefined })`;
function hasGpuApiHere() {
  return typeof navigator !== "undefined" && navigator.gpu !== undefined;
}
function isMainThreadLike() {
  return typeof document !== "undefined";
}
var facts = {
  main: null,
  worker: null,
  probe: "idle",
  pending: null
};
function combineWebgpuScope(main, worker) {
  if (main === null || worker === null)
    return null;
  if (main && worker)
    return "everywhere";
  if (main && !worker)
    return "main-only";
  if (!main && worker)
    return "worker-only";
  return "nowhere";
}
function webgpuAvailability() {
  const here = hasGpuApiHere();
  const mainThread = isMainThreadLike();
  const main = mainThread ? here : facts.main;
  return {
    main,
    worker: facts.worker,
    scope: combineWebgpuScope(main, facts.worker),
    workerProbe: facts.probe,
    mainThread,
    here
  };
}
function reportWebgpuMainFact(hasApi) {
  facts.main = hasApi;
}
function reportWebgpuWorkerFact(hasApi) {
  facts.worker = hasApi;
  facts.probe = "external";
}
function probeWebgpuScope(options = {}) {
  if (facts.worker !== null)
    return Promise.resolve(webgpuAvailability());
  if (facts.pending !== null)
    return facts.pending;
  if (typeof Worker === "undefined" || typeof Blob === "undefined" || typeof URL?.createObjectURL !== "function") {
    facts.probe = "unsupported";
    return Promise.resolve(webgpuAvailability());
  }
  facts.probe = "pending";
  const promise = new Promise((resolve3) => {
    let worker = null;
    let url = null;
    let settled = false;
    const finish = () => {
      if (settled)
        return;
      settled = true;
      clearTimeout(timer);
      try {
        worker?.terminate();
      } catch {}
      if (url !== null) {
        try {
          URL.revokeObjectURL(url);
        } catch {}
      }
    };
    const timer = setTimeout(() => {
      facts.probe = "timeout";
      finish();
      resolve3(webgpuAvailability());
    }, options.timeoutMs ?? 3000);
    try {
      url = URL.createObjectURL(new Blob([WEBUGPU_PROBE_SRC], { type: "text/javascript" }));
      worker = new Worker(url);
    } catch {
      facts.probe = "unsupported";
      finish();
      resolve3(webgpuAvailability());
      return;
    }
    worker.onmessage = (event) => {
      const value = event.data?.[WEBUGPU_PROBE_MARKER];
      if (typeof value === "boolean") {
        facts.worker = value;
        facts.probe = "done";
      } else {
        facts.probe = "unsupported";
      }
      finish();
      resolve3(webgpuAvailability());
    };
    worker.onerror = () => {
      facts.probe = "unsupported";
      finish();
      resolve3(webgpuAvailability());
    };
  });
  facts.pending = promise;
  promise.then(() => {
    if (facts.worker === null)
      facts.pending = null;
  });
  return promise;
}
function describeWebgpuScope(a) {
  switch (a.scope) {
    case "everywhere":
      return "WebGPU API is granted everywhere: navigator.gpu exists both in the main thread and in workers.";
    case "main-only":
      return "WebGPU API only in the main thread: workers are not granted navigator.gpu (Chrome on Android, Safari, Firefox). WebGPU rendering in a worker is impossible — only WebGL2 there.";
    case "worker-only":
      return "WebGPU API only in workers: navigator.gpu is missing in the main thread (a rare configuration).";
    case "nowhere":
      return "WebGPU API is missing both in the main thread and in workers — there is no WebGPU in this environment.";
  }
  if (a.workerProbe === "unsupported") {
    return "WebGPU scope unknown: the worker micro-probe did not start (Worker/Blob unavailable or CSP).";
  }
  if (a.workerProbe === "timeout") {
    return "WebGPU scope unknown: the worker micro-probe did not answer in time.";
  }
  if (a.workerProbe === "pending") {
    return "WebGPU scope is being determined: the worker micro-probe is in flight (milliseconds, no GPU initialization).";
  }
  if (a.main === null) {
    return `WebGPU scope unknown: the main-thread fact was not reported (the snapshot was taken outside main; the current thread's fact: navigator.gpu ${a.here ? "present" : "absent"}).`;
  }
  return `WebGPU scope determined partially: main=${a.main ? "yes" : "no"}, worker unknown — call probeWebgpuScope().`;
}

// packages/gl/src/index.ts
init_src();

// packages/gl/src/adapters.ts
init_src();
function webgl2Adapter() {
  return {
    kind: "webgl2",
    create: () => createCompileContext(createUniformArena(), "codegen"),
    compile: (context, spec) => {
      const ctx = context;
      const command = compileDrawSpec(toWebgl2Spec(spec), ctx);
      return {
        bindings: command.bindings.map((binding) => binding.name),
        record: (props, frameCtx, writer) => command.record(props, frameCtx, writer)
      };
    }
  };
}
function webgpuAdapter() {
  return {
    kind: "webgpu",
    create: () => createWgpuContext(createSliceArena(1 << 20)),
    compile: (context, spec) => {
      const ctx = context;
      const command = compileWgslSpec(toWebgpuSpec(spec), ctx);
      return {
        bindings: command.bindings.map((binding) => binding.name),
        record: (props, frameCtx, writer) => command.record(props, frameCtx, writer)
      };
    }
  };
}
function toWebgl2Spec(spec) {
  return {
    shader: { glsl: spec.shader.glsl },
    pipeline: spec.pipeline,
    uniforms: spec.uniforms,
    count: spec.count,
    instances: spec.instances
  };
}
function toWebgpuSpec(spec) {
  return {
    shader: { wgsl: spec.shader.wgsl },
    pipeline: spec.pipeline,
    uniforms: spec.uniforms,
    count: spec.count,
    instances: spec.instances
  };
}
// packages/gl/src/harness.ts
function createPortability(adapters, initial = "webgl2") {
  const ops = [];
  const journal = {
    declare: (id) => ops.push({ kind: "declare", id }),
    destroy: (id) => ops.push({ kind: "destroy", id }),
    get length() {
      return ops.length;
    }
  };
  const live = new Map;
  let active = initial;
  let context = adapters[active].create();
  let nextId = 0;
  function compile(spec) {
    const id = nextId++;
    journal.declare(id);
    const entry = { id, spec, compiled: compileOn(adapters, active, context, spec) };
    live.set(id, entry);
    return makeFacade(entry);
  }
  function destroy(command) {
    journal.destroy(command.id);
    live.delete(command.id);
  }
  function switchBackend(kind) {
    active = kind;
    context = adapters[kind].create();
    return replay2();
  }
  function simulateLoss() {
    context = adapters[active].create();
    return replay2();
  }
  function replay2() {
    let recompiled = 0;
    for (const op of ops) {
      if (op.kind === "destroy") {
        live.delete(op.id);
        continue;
      }
      if (!live.has(op.id))
        continue;
      recompiled++;
      const target = live.get(op.id);
      target.compiled = compileOn(adapters, active, context, target.spec);
    }
    return { recompiled, backend: active };
  }
  return {
    get backend() {
      return active;
    },
    journal,
    compile,
    destroy,
    switchBackend,
    simulateLoss
  };
}
function compileOn(adapters, kind, context, spec) {
  return adapters[kind].compile(context, spec);
}
function makeFacade(entry) {
  return {
    id: entry.id,
    record: (props, ctx, writer) => entry.compiled.record(props, ctx, writer)
  };
}
export {
  withJournalGpu,
  withJournal,
  webgpuAvailability,
  webgpuAdapter,
  webgl2Adapter,
  unpackKeyLo,
  unpackKeyHi,
  torusKnot,
  torus,
  terrainGrid,
  terrain,
  surfaceFormatToGl,
  sphere,
  softwareOccluder,
  showOnWebGpu,
  showOn,
  showAny,
  show,
  shaderCoverage,
  resolveCanvasAny,
  resolveBackend,
  reportWebgpuWorkerFact,
  reportWebgpuMainFact,
  replayJournalOnGpu,
  replayJournalOn,
  recordView,
  rayBoxes,
  quad,
  projectBox,
  probeWebgpuScope,
  probeWebGpu,
  plane,
  packKey,
  layerPolicy,
  isOffscreenCanvas,
  hysteresisPolicy,
  heightHills,
  gridHeightSampler,
  getCanvasCssSize,
  frustumVerdicts,
  frustumPlanes,
  flatCull,
  describeWebgpuScope,
  decodeVerdict,
  decodeStreak,
  cube,
  createWebGpuRenderer,
  createWebGL2Renderer,
  createStore,
  createScaleGovernor,
  createResourceSessionGPU,
  createResourceSessionGL,
  createResourceJournal,
  createRendererFeedGPU,
  createRendererFeedGL,
  createRenderer,
  createPortability,
  createMarkSetFrom,
  createMarkSet,
  createGpuParticles,
  createFrameGraph,
  createDevice,
  createCharacter,
  computeMipLevels,
  combineWebgpuScope,
  clusterize,
  capsule,
  canvasDpr,
  cameraRay,
  buildOctreeRecords,
  buildOctree,
  buildBVHRecords,
  buildBVH,
  box,
  applyResOpGL,
  adoptStore,
  aabbOutsideFrustum,
  aabbInsideFrustum,
  WEBUGPU_PROBE_SRC,
  WEBUGPU_PROBE_MARKER,
  HYST_STREAK_SCALE,
  BackendResolutionError
};
