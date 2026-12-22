import { $, defer, resolve, signal } from "signaloits";
import type { MaybeSignal } from "signaloits";

import { mipLevelCount } from "./configuration";
import type { Context } from "./context";
import { loadImage } from "./image-load";
import { createLru } from "./lru";
import type { ImageSource, Vec2, Vec3 } from "./model";
import type { TextureCopy } from "./texture-loader";

export const createTextureGroup = ({
  context,
  layers = 4,
  size = [16, 16],
  mipmap = true,
  load = loadImage,
  loadMipmaps,
  onLoad,
  onEvict,
}: {
  context: Context;
  layers?: number;
  size?: Vec2;
  mipmap?: boolean;
  load?: (key: ImageSource, signal: AbortSignal) => Promise<ImageBitmap>;
  loadMipmaps?: (
    key: ImageSource,
    image: ImageBitmap,
    signal: AbortSignal,
  ) => Promise<readonly TextureCopy[]>;
  onLoad?: (
    key: ImageSource,
    index: number,
    width: number,
    height: number,
  ) => void;
  onEvict?: (key: ImageSource, index: number) => void;
}) => {
  const { device, textureLoader } = context;
  const { maxTextureArrayLayers } = device.limits;

  const mips = mipmap ? mipLevelCount : 1;
  const minSize = 2 ** (mips - 1);
  const [initialWidth, initialHeight] = size;
  const initialLayers = Math.max(1, Math.min(layers, maxTextureArrayLayers));
  const [extent, setExtent] = signal<Vec3>([
    Math.max(minSize, nextPowerOfTwo(initialWidth)),
    Math.max(minSize, nextPowerOfTwo(initialHeight)),
    initialLayers,
  ]);

  let current: GPUTexture | undefined;
  const target = $(() => {
    const [width, height, count] = extent();
    const abortController = new AbortController();
    defer(() => abortController.abort());
    const texture = device.createTexture({
      size: [width, height, count],
      format: "rgba8unorm",
      mipLevelCount: mips,
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_SRC |
        GPUTextureUsage.COPY_DST |
        GPUTextureUsage.RENDER_ATTACHMENT,
    });
    if (current) {
      copyTexture(device, current, texture);
      current.destroy();
    }
    current = texture;
    return { texture, signal: abortController.signal };
  });
  defer(() => current?.destroy());
  const texture = $(() => target().texture);

  const resize = (next: Vec3) => {
    setExtent(next);
    target();
  };

  type TextureEntry = {
    index: number;
    size: Vec2;
  };
  const [entries, setEntries] = signal<ReadonlyMap<ImageSource, TextureEntry>>(
    new Map(),
  );

  const available = new Set(range(0, initialLayers));
  const acquire = () => {
    const { done, value } = available.values().next();
    if (done) return undefined;
    available.delete(value);
    return value;
  };
  const release = (index: number) => available.add(index);

  type Entry = {
    index?: number;
    cancel?: () => void;
    failed?: number;
    ready?: Promise<number | undefined>;
  };
  const createMapping = (maxSize: number) =>
    createLru<ImageSource, Entry>({
      maxSize,
      onEvict: (key, { index, cancel }) => {
        if (cancel) return cancel();
        if (index === undefined) return;
        release(index);
        setEntries(current => {
          const next = new Map(current);
          next.delete(key);
          return next;
        });
        onEvict?.(key, index);
      },
    });
  let mapping = createMapping(initialLayers);
  defer(() => mapping.clear());

  const ensureLayers = (required: number) => {
    const [width, height, count] = extent();
    if (required <= count) return count;
    const next = Math.min(nextPowerOfTwo(required), maxTextureArrayLayers);
    if (next <= count) return count;
    range(count, next).forEach(_ => available.add(_));
    const nextMapping = createMapping(next);
    mapping.entries().forEach(([key, entry]) => nextMapping.set(key, entry));
    mapping = nextMapping;
    resize([width, height, next]);
    return next;
  };

  const ensureSize = (w: number, h: number) => {
    const [width, height, count] = extent();
    if (w <= width && h <= height) return;
    resize([
      Math.max(nextPowerOfTwo(w), width),
      Math.max(nextPowerOfTwo(h), height),
      count,
    ]);
  };

  const upload = async (
    image: ImageBitmap,
    index: number,
    mipmaps: readonly TextureCopy[],
    signal: AbortSignal,
  ) => {
    while (true) {
      const { texture, signal: resizeSignal } = target();
      const uploadSignal = AbortSignal.any([signal, resizeSignal]);
      try {
        await Promise.all([
          textureLoader.load(
            texture,
            image,
            0,
            index,
            mipmaps.length === 0,
            uploadSignal,
          ),
          ...mipmaps.map((copy, i) =>
            textureLoader.copy(
              texture,
              copy,
              i + 1,
              index,
              i === mipmaps.length - 1,
              uploadSignal,
            ),
          ),
        ]);
        return;
      } catch (error) {
        if (!signal.aborted && resizeSignal.aborted) continue;
        throw error;
      }
    }
  };

  let loading = 0;

  const doLoad = async (
    key: ImageSource,
    index: number,
    signal: AbortSignal,
  ): Promise<number | undefined> => {
    loading++;
    let image: ImageBitmap | undefined;
    try {
      image = await load(key, signal);
      signal.throwIfAborted();
      const { width, height } = image;

      ensureSize(width, height);

      const mipmaps = loadMipmaps
        ? (await loadMipmaps(key, image, signal)).slice(0, mips - 1)
        : [];
      signal.throwIfAborted();

      await upload(image, index, mipmaps, signal);
      signal.throwIfAborted();

      mapping.set(key, { index });
      setEntries(current =>
        new Map(current).set(key, { index, size: [width, height] }),
      );
      onLoad?.(key, index, width, height);
      return index;
    } catch (error) {
      if (signal.aborted) return undefined;
      release(index);

      const retryDelay = 5_000;
      mapping.set(key, { failed: Date.now() + retryDelay });
      console.warn("Failed to load texture", error);
      return undefined;
    } finally {
      image?.close();
      loading--;
    }
  };

  const ensure = (keys: readonly ImageSource[]) => {
    const count = ensureLayers(keys.length);
    if (
      loading === 0 &&
      keys.length <= count &&
      keys.every(_ => mapping.get(_)?.index !== undefined)
    )
      return;
    keys = keys
      .toSorted((a, b) => Number(mapping.has(b)) - Number(mapping.has(a)))
      .slice(0, count);
    const requested = new Set(keys);
    mapping
      .entries()
      .filter(([key]) => !requested.has(key))
      .forEach(([, { cancel }]) => cancel?.());
    keys.forEach(ensureOne);
  };

  const ensureOne = (key: ImageSource) => {
    const current = mapping.get(key);
    if (current?.failed && current.failed > Date.now()) return;
    if (current?.index !== undefined) return;

    let index = acquire();
    if (index === undefined) {
      mapping.set(key, current?.failed ? current : {});
      index = acquire();
      if (index === undefined) return;
    }

    const abortController = new AbortController();
    const { signal } = abortController;
    const cancel = () => {
      abortController.abort();
      mapping.delete(key);
      release(index);
    };

    mapping.set(key, { index, cancel, ready: doLoad(key, index, signal) });
  };

  const get = (key: MaybeSignal<ImageSource | undefined>) => {
    let previous: ImageSource | undefined;
    return $(() => {
      const target = resolve(key);
      if (!target) return (previous = undefined);
      const all = entries();
      if (all.has(target)) previous = target;
      return previous ? all.get(previous) : undefined;
    });
  };

  const waitFor = (key: ImageSource, signal?: AbortSignal) =>
    withAbort(entries().get(key)?.index ?? mapping.get(key)?.ready, signal);

  return {
    ensure,
    get,
    waitFor,
    texture,
  };
};

const copyTexture = (
  device: GPUDevice,
  source: GPUTexture,
  destination: GPUTexture,
) => {
  const encoder = device.createCommandEncoder();
  range(0, source.mipLevelCount).forEach(mip =>
    encoder.copyTextureToTexture(
      { texture: source, mipLevel: mip },
      { texture: destination, mipLevel: mip },
      [
        Math.max(1, source.width >> mip),
        Math.max(1, source.height >> mip),
        source.depthOrArrayLayers,
      ],
    ),
  );
  device.queue.submit([encoder.finish()]);
};

const range = (start: number, end: number) =>
  Array.from({ length: end - start }, (_, i) => start + i);

const withAbort = async <T>(
  value: T | Promise<T>,
  signal?: AbortSignal,
): Promise<T> => {
  signal?.throwIfAborted();
  if (!signal || !(value instanceof Promise)) return value;
  const { promise: aborted, reject } = Promise.withResolvers<never>();
  const onAbort = () => reject(signal.reason);
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    return await Promise.race([value, aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
};

const nextPowerOfTwo = (n: number) => 2 ** Math.ceil(Math.log2(Math.max(1, n)));
