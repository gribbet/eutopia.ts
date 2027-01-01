import { defer, signal } from "signaloits";
import type { Signal } from "signaloits";

import { createResizableBuffer } from "./buffer";
import { ecefFromPosition } from "./math";
import type { Vec2, Vec3, Vec4 } from "./model";

type Value<T> = {
  readonly kind: "value";
  readonly align: number;
  readonly size: number;
  readonly stride: number;
  write(view: DataView, offset: number, value: T): void;
};

type AnyValue = Value<any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type StructFields = Record<string, AnyValue>;
type ValueOf<V> = V extends Value<infer T> ? T : never;
type StructView<S extends StructFields> = {
  [K in keyof S]: ValueOf<S[K]>;
};

type Struct<S extends StructFields> = {
  readonly kind: "struct";
  readonly align: number;
  readonly size: number;
  readonly stride: number;
  readonly fields: S;
  readonly offsets: Record<string, number>;
};

type ElementShape = AnyValue | Struct<StructFields>;

type ArrayShape<S extends ElementShape> = {
  readonly kind: "array";
  readonly align: number;
  readonly size: number;
  readonly stride: number;
  readonly element: S;
};

type Shape = ElementShape | ArrayShape<ElementShape>;

type ArrayItemOf<S extends ElementShape> =
  S extends Value<infer T>
    ? T
    : S extends Struct<infer F>
      ? StructView<F>
      : never;

type ArrayView<S extends ElementShape> = {
  readonly stride: number;
  readonly items: ArrayItemOf<S>[];
  resize(n: number): void;
};

type ViewOf<S extends Shape> =
  S extends Value<infer T>
    ? T
    : S extends Struct<infer F>
      ? StructView<F>
      : S extends ArrayShape<infer E>
        ? ArrayView<E>
        : never;

type BufferBase = {
  readonly buffer: Signal<GPUBuffer>;
  flush(): boolean;
};

type BufferOptions = {
  usage: GPUBufferUsageFlags;
  initialCapacity?: number;
};

type ValueBuffer<T> = BufferBase & {
  value: T;
};

type ShapeBuffer<S extends Shape> = BufferBase & {
  readonly value: ViewOf<S>;
};

type SlotAllocator<S extends StructFields> = BufferBase & {
  readonly count: Signal<number>;
  allocate(): [item: StructView<S>, index: Signal<number>];
};

export const f32 = (): Value<number> =>
  createValue(4, 4, (v, o, x) => v.setFloat32(o, x, true));

export const i32 = (): Value<number> =>
  createValue(4, 4, (v, o, x) => v.setInt32(o, x, true));

export const u32 = (): Value<number> =>
  createValue(4, 4, (v, o, x) => v.setUint32(o, x, true));

export const vec2f = (): Value<Vec2> =>
  createValue(8, 8, (v, o, [x, y]) => {
    v.setFloat32(o, x, true);
    v.setFloat32(o + 4, y, true);
  });

export const vec2u = (): Value<Vec2> =>
  createValue(8, 8, (v, o, [x, y]) => {
    v.setUint32(o, x, true);
    v.setUint32(o + 4, y, true);
  });

export const vec4f = (): Value<Vec4> =>
  createValue(16, 16, (v, o, [x, y, z, w]) => {
    v.setFloat32(o, x, true);
    v.setFloat32(o + 4, y, true);
    v.setFloat32(o + 8, z, true);
    v.setFloat32(o + 12, w, true);
  });

export const mat4f = (): Value<Float32Array> =>
  createValue(16, 64, (v, o, m) => {
    for (let i = 0; i < 16; i++) v.setFloat32(o + i * 4, m[i] ?? 0, true);
  });

export const position = (): Value<Vec3> =>
  createValue(16, 32, (view, offset, value) => {
    const [x, y, z] = ecefFromPosition(value);
    const hx = Math.fround(x);
    const hy = Math.fround(y);
    const hz = Math.fround(z);
    view.setFloat32(offset, hx, true);
    view.setFloat32(offset + 4, hy, true);
    view.setFloat32(offset + 8, hz, true);
    view.setFloat32(offset + 16, x - hx, true);
    view.setFloat32(offset + 20, y - hy, true);
    view.setFloat32(offset + 24, z - hz, true);
  });

export const struct = <S extends StructFields>(fields: S): Struct<S> => {
  const offsets: Record<string, number> = {};
  let cursor = 0;
  let maxAlign = 1;

  Object.entries(fields).forEach(([key, { align, size }]) => {
    cursor = alignTo(cursor, align);
    offsets[key] = cursor;
    cursor += size;
    maxAlign = Math.max(maxAlign, align);
  });

  const size = alignTo(cursor, maxAlign);
  return {
    kind: "struct",
    align: maxAlign,
    size,
    stride: size,
    fields,
    offsets,
  };
};

export const array = <S extends ElementShape>(element: S): ArrayShape<S> => ({
  kind: "array",
  align: element.align,
  size: element.stride,
  stride: element.stride,
  element,
});

export function buffer<T>(
  shape: Value<T>,
  device: GPUDevice,
  options: BufferOptions,
): ValueBuffer<T>;
export function buffer<S extends StructFields>(
  shape: Struct<S>,
  device: GPUDevice,
  options: BufferOptions,
): ShapeBuffer<Struct<S>>;
export function buffer<S extends ElementShape>(
  shape: ArrayShape<S>,
  device: GPUDevice,
  options: BufferOptions,
): ShapeBuffer<ArrayShape<S>>;
export function buffer(
  shape: Shape,
  device: GPUDevice,
  { usage, initialCapacity = 1 }: BufferOptions,
):
  | ValueBuffer<unknown>
  | ShapeBuffer<Struct<StructFields> | ArrayShape<ElementShape>> {
  if (shape.kind === "array") {
    const store = createBackingStore(
      device,
      usage,
      Math.max(1, initialCapacity) * shape.stride,
    );
    const { buffer, flush } = store;
    return {
      value: createArrayView(shape, store),
      buffer,
      flush,
    };
  }

  const store = createBackingStore(device, usage, shape.stride);

  if (shape.kind === "value") return createValueBuffer(shape, store);

  const entries = getStructEntries(shape);
  const { buffer, flush } = store;
  return {
    value: createStructView(entries, store, 0),
    buffer,
    flush,
  };
}

export const createSlotAllocator = <S extends StructFields>(
  shape: Struct<S>,
  device: GPUDevice,
  { usage, initialCapacity = 16 }: BufferOptions,
): SlotAllocator<S> => {
  const { stride } = shape;
  const store = createBackingStore(
    device,
    usage,
    Math.max(1, initialCapacity) * stride,
  );
  const entries = getStructEntries(shape);

  const [count, setCount] = signal(0);
  let liveCount = 0;
  const movers: ((slot: number) => void)[] = [];

  const allocate = (): [StructView<S>, Signal<number>] => {
    let slot = liveCount;
    const [index, setIndex] = signal(slot);
    let released = false;
    movers.push(next => {
      slot = next;
      setIndex(next);
    });
    liveCount++;
    setCount(liveCount);
    if (store.ensureCapacity(liveCount * stride))
      store.markDirty(0, (liveCount - 1) * stride);

    const item = createStructView<S>(entries, store, () =>
      released ? undefined : slot * stride,
    );

    defer(() => {
      released = true;
      liveCount--;
      setCount(liveCount);

      const lastMover = movers.pop();
      if (slot !== liveCount && lastMover) {
        store.copy(slot * stride, liveCount * stride, stride);
        lastMover(slot);
        movers[slot] = lastMover;
      }
    });

    return [item, index];
  };

  const { buffer, flush } = store;
  return {
    count,
    buffer,
    allocate,
    flush,
  };
};

type BackingStore = {
  readonly view: () => DataView;
  readonly buffer: Signal<GPUBuffer>;
  markDirty(from: number, to: number): void;
  ensureCapacity(minByteLength: number): boolean;
  copy(to: number, from: number, length: number): void;
  flush(): boolean;
};

const alignTo = (n: number, a: number) => Math.ceil(n / a) * a;

const createValue = <T>(
  align: number,
  size: number,
  write: Value<T>["write"],
): Value<T> => ({
  kind: "value",
  align,
  size,
  stride: alignTo(size, align),
  write,
});

const getStructEntries = <S extends StructFields>(shape: Struct<S>) =>
  Object.entries(shape.fields).map(([key, value]) => ({
    key,
    value,
    offset: shape.offsets[key] ?? 0,
  }));

const installValueSetter = (
  target: object,
  key: PropertyKey,
  element: AnyValue,
  store: BackingStore,
  abs: number,
) =>
  Object.defineProperty(target, key, {
    enumerable: true,
    set(value: unknown) {
      element.write(store.view(), abs, value);
      store.markDirty(abs, abs + element.size);
    },
  });

const createStructView = <S extends StructFields>(
  entries: ReturnType<typeof getStructEntries<S>>,
  store: BackingStore,
  baseOffset: number | (() => number | undefined),
): StructView<S> => {
  const item = {} as StructView<S>;
  entries.forEach(({ key, value, offset }) => {
    if (typeof baseOffset === "number")
      installValueSetter(item, key, value, store, baseOffset + offset);
    else {
      const { write, size } = value;
      Object.defineProperty(item, key, {
        enumerable: true,
        set(next: unknown) {
          const base = baseOffset();
          if (base === undefined) return;
          const abs = base + offset;
          write(store.view(), abs, next);
          store.markDirty(abs, abs + size);
        },
      });
    }
  });
  return item;
};

const createValueBuffer = <T>(
  shape: Value<T>,
  store: BackingStore,
): ValueBuffer<T> => {
  const { buffer, flush } = store;
  const result = { buffer, flush } as ValueBuffer<T>;
  installValueSetter(result, "value", shape, store, 0);
  return result;
};

const createArrayView = (
  { element, stride }: ArrayShape<ElementShape>,
  store: BackingStore,
): ArrayView<ElementShape> => {
  const items: ArrayItemOf<ElementShape>[] = [];
  const entries = element.kind === "struct" ? getStructEntries(element) : [];
  let count = 0;

  const installItem = (index: number) => {
    const abs = index * stride;
    if (element.kind === "value")
      installValueSetter(items, index, element, store, abs);
    else items.push(createStructView(entries, store, abs));
  };

  const resize = (n: number) => {
    const next = Math.max(0, n);
    if (store.ensureCapacity(next * stride)) store.markDirty(0, count * stride);
    count = next;
    while (items.length < count) installItem(items.length);
  };

  return { stride, items, resize };
};

const createBackingStore = (
  device: GPUDevice,
  usage: GPUBufferUsageFlags,
  initialByteLength: number,
): BackingStore => {
  const bufferUsage = usage | GPUBufferUsage.COPY_DST;
  let bytes = new Uint8Array(initialByteLength);
  let view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const gpu = createResizableBuffer(device, bufferUsage, bytes.byteLength);
  let dirtyFrom = Infinity;
  let dirtyTo = 0;

  const markDirty = (from: number, to: number) => {
    dirtyFrom = Math.min(dirtyFrom, from);
    dirtyTo = Math.max(dirtyTo, to);
  };

  const ensureCapacity = (minByteLength: number) => {
    if (bytes.byteLength >= minByteLength) return false;
    let nextLength = Math.max(1, bytes.byteLength);
    while (nextLength < minByteLength) nextLength *= 2;
    const nextBytes = new Uint8Array(nextLength);
    nextBytes.set(bytes);
    bytes = nextBytes;
    view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    gpu.ensureSize(nextBytes.byteLength);
    return true;
  };

  const copy = (to: number, from: number, length: number) => {
    bytes.copyWithin(to, from, from + length);
    markDirty(to, to + length);
  };

  const flush = () => {
    if (dirtyFrom >= dirtyTo) return false;
    device.queue.writeBuffer(
      gpu.buffer(),
      dirtyFrom,
      bytes,
      dirtyFrom,
      dirtyTo - dirtyFrom,
    );
    dirtyFrom = Infinity;
    dirtyTo = 0;
    return true;
  };

  const { buffer } = gpu;
  return {
    view: () => view,
    buffer,
    markDirty,
    ensureCapacity,
    copy,
    flush,
  };
};
