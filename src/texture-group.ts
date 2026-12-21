import { $, defer, resolve, signal, untrack } from "signaloits";
import type { MaybeSignal } from "signaloits";

import { mipLevelCount } from "./configuration";
import type { Context } from "./context";
import { createLru } from "./lru";
import type { Vec2, Vec3 } from "./model";
import { createTexture } from "./texture";
import type { TextureSource } from "./texture-loader";

export const createTextureGroup = ({
  context,
  layers = 4,
  size = [8, 8],
  mipmap = true,
  load,
  onLoad,
  onEvict,
}: {
  context: Context;
  layers?: number;
  size?: Vec2;
  mipmap?: boolean;
  load: (key: string, signal: AbortSignal) => Promise<readonly TextureSource[]>;
  onLoad?: (key: string, index: number, width: number, height: number) => void;
  onEvict?: (key: string, index: number) => void;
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
  const [entries, setEntries] = signal<
    Record<string, TextureEntry | undefined>
  >({});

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
    const mapping = createLru<string, Entry>({
      maxSize: layers,
      onEvict: (key, { index, cancel }) => {
        if (cancel) return cancel();
        if (index === undefined) return;
        release(index);
        const { [key]: _, ...rest } = untrack(entries);
        setEntries(rest);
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
    key: string,
    index: number,
    signal: AbortSignal,
  ): Promise<number | undefined> => {
    const { mapping, release } = untrack(cache);
    loading++;
    try {
      const source = await load(key, signal);
      signal.throwIfAborted();
      const [first] = source;
      if (!first) throw new Error(`Texture loader returned no images: ${key}`);

      const [width, height] = first.size;

      if (ensureSize(width, height)) {
        ensureOne(key);
        return undefined;
      }

      const target = untrack(texture);
      const images = source.slice(0, target.mipLevelCount);

      await Promise.all(
        images.map((image, mipLevel) =>
          textureLoader.load(
            target,
            image,
            mipLevel,
            index,
            mipLevel === images.length - 1,
            signal,
          ),
        ),
      );
      signal.throwIfAborted();

      mapping.set(key, { index });
      setEntries(_ => ({ ..._, [key]: { index, size: [width, height] } }));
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

  const ensure = (keys: readonly string[]) => {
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

  const ensureOne = (key: string) => {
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

  const get = (key: MaybeSignal<string | undefined>) => {
    let previous: string | undefined;
    return $(() => {
      const target = resolve(key);
      if (!target) return (previous = undefined);
      const all = entries();
      if (all[target]) previous = target;
      return previous ? all[previous] : undefined;
    });
  };

  const waitFor = (key: string, signal?: AbortSignal) =>
    withAbort(
      untrack(entries)[key]?.index ?? untrack(cache).mapping.get(key)?.ready,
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
