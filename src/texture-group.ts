import { $, defer, resolve, signal, untrack } from "signaloits";
import type { MaybeSignal } from "signaloits";

import { mipLevelCount } from "./configuration";
import type { Context } from "./context";
import { loadImage } from "./image-load";
import { createLru } from "./lru";
import type { ImageSource, Vec2, Vec3 } from "./model";
import { createTexture } from "./texture";
import type { TextureCopy } from "./texture-loader";

export const createTextureGroup = ({
  context,
  layers = 4,
  size = [8, 8],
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
  load?: (key: ImageSource, signal: AbortSignal) => Promise<ImageData>;
  loadMipmaps?: (
    key: ImageSource,
    image: ImageData,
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

  const initialLayers = Math.max(1, Math.min(layers, maxTextureArrayLayers));
  const [extent, setExtent] = signal<Vec3>([...size, initialLayers]);
  const texture = $(() => {
    const [width, height, count] = extent();
    return createTexture(device, {
      size: [width, height, count],
      format: "rgba8unorm",
      mipLevelCount: mipmap
        ? Math.min(
            mipLevelCount,
            Math.floor(Math.log2(Math.max(width, height))) + 1,
          )
        : 1,
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_SRC |
        GPUTextureUsage.COPY_DST |
        GPUTextureUsage.RENDER_ATTACHMENT,
    });
  });

  type TextureEntry = {
    index: number;
    size: Vec2;
  };
  const [entries, setEntries] = signal<ReadonlyMap<ImageSource, TextureEntry>>(
    new Map(),
  );

  const cache = $(() => {
    const [, , layers] = extent();
    const available = new Set(Array.from({ length: layers }, (_, i) => i));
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
    const mapping = createLru<ImageSource, Entry>({
      maxSize: layers,
      onEvict: (key, { index, cancel }) => {
        if (cancel) return cancel();
        if (index === undefined) return;
        release(index);
        const next = new Map(untrack(entries));
        next.delete(key);
        setEntries(next);
        onEvict?.(key, index);
      },
    });
    defer(() => mapping.clear());
    return { layers, mapping, acquire, release };
  });

  const ensureLayers = (required: number) => {
    const [width, height, layers] = untrack(extent);
    if (required <= layers) return;
    const next = Math.min(nextPowerOfTwo(required), maxTextureArrayLayers);
    if (next > layers) setExtent([width, height, next]);
  };

  const ensureSize = (w: number, h: number) => {
    const [width, height, layers] = untrack(extent);
    if (w <= width && h <= height) return false;
    setExtent([
      Math.max(nextPowerOfTwo(w), width),
      Math.max(nextPowerOfTwo(h), height),
      layers,
    ]);
    return true;
  };

  let loading = 0;

  const doLoad = async (
    key: ImageSource,
    index: number,
    signal: AbortSignal,
  ): Promise<number | undefined> => {
    const { mapping, release } = untrack(cache);
    loading++;
    try {
      const image = await load(key, signal);
      signal.throwIfAborted();
      const { width, height } = image;

      if (ensureSize(width, height)) {
        ensureOne(key);
        return undefined;
      }

      const target = untrack(texture);
      const mipmaps = loadMipmaps
        ? (await loadMipmaps(key, image, signal)).slice(
            0,
            target.mipLevelCount - 1,
          )
        : [];
      signal.throwIfAborted();

      await Promise.all([
        textureLoader.load(
          target,
          image,
          0,
          index,
          mipmaps.length === 0,
          signal,
        ),
        ...mipmaps.map((copy, i) =>
          textureLoader.copy(
            target,
            copy,
            i + 1,
            index,
            i === mipmaps.length - 1,
            signal,
          ),
        ),
      ]);
      signal.throwIfAborted();

      mapping.set(key, { index });
      setEntries(current => {
        const next = new Map(current);
        next.set(key, { index, size: [width, height] });
        return next;
      });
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
      loading--;
    }
  };

  const ensure = (keys: readonly ImageSource[]) => {
    ensureLayers(keys.length);
    const { layers, mapping } = untrack(cache);
    if (
      loading === 0 &&
      keys.length <= layers &&
      keys.every(key => mapping.get(key)?.index !== undefined)
    )
      return;
    keys = keys
      .toSorted((a, b) => Number(mapping.has(b)) - Number(mapping.has(a)))
      .slice(0, layers);
    const requested = new Set(keys);
    mapping
      .entries()
      .filter(([key]) => !requested.has(key))
      .forEach(([, { cancel }]) => cancel?.());
    keys.forEach(ensureOne);
  };

  const ensureOne = (key: ImageSource) => {
    const { acquire, release, mapping } = untrack(cache);
    const current = mapping.get(key);
    if (current?.failed && current.failed > Date.now()) return;
    if (current?.index !== undefined) return;

    const index = acquire();
    if (index === undefined) {
      mapping.set(key, current?.failed ? current : { index });
      return;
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
    withAbort(
      untrack(entries).get(key)?.index ??
        untrack(cache).mapping.get(key)?.ready,
      signal,
    );

  return {
    ensure,
    get,
    waitFor,
    texture,
  };
};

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
