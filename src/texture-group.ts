import { $, defer, resolve, signal } from "signaloits";
import type { MaybeSignal } from "signaloits";

import { mipLevelCount } from "./configuration";
import type { Context } from "./context";
import { loadImage } from "./image-load";
import type { ImageSource, Vec2, Vec3 } from "./model";
import type { TextureCopy } from "./texture-loader";

type TextureEntry = {
  index: number;
  size: Vec2;
};

type State =
  | {
      status: "loading";
      index: number;
      cancel: () => void;
      ready: Promise<number | undefined>;
    }
  | { status: "loaded"; index: number }
  | { status: "failed"; retryAt: number }
  | { status: "empty" };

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
  load?: (
    key: ImageSource,
    signal: AbortSignal,
  ) => Promise<ImageBitmap | undefined>;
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
    const { signal } = abortController;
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
    return { texture, signal };
  });
  defer(() => current?.destroy());
  const texture = $(() => target().texture);

  const resize = (next: Vec3) => {
    setExtent(next);
    target();
  };

  const ensureLayers = (required: number) => {
    const [width, height, count] = extent();
    if (required <= count) return count;
    const next = Math.min(nextPowerOfTwo(required), maxTextureArrayLayers);
    if (next <= count) return count;
    range(count, next).forEach(_ => available.add(_));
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

  const [entries, setEntries] = signal<ReadonlyMap<ImageSource, TextureEntry>>(
    new Map(),
  );
  const available = new Set(range(0, initialLayers));
  const states = new Map<ImageSource, State>();

  const acquire = () => {
    const { done, value } = available.values().next();
    if (done) return undefined;
    available.delete(value);
    return value;
  };
  const release = (index: number) => available.add(index);

  const active = (key: ImageSource) =>
    ["loaded", "loading"].includes(states.get(key)?.status ?? "");

  const touch = (key: ImageSource) => {
    const state = states.get(key);
    if (!state) return;
    states.delete(key);
    states.set(key, state);
  };

  const evict = (key: ImageSource) => {
    const state = states.get(key);
    if (!state) return;
    states.delete(key);
    if (state.status === "loading") {
      state.cancel();
      return;
    }
    if (state.status !== "loaded") return;
    const { index } = state;
    release(index);
    setEntries(current => {
      const next = new Map(current);
      next.delete(key);
      return next;
    });
    onEvict?.(key, index);
  };

  const evictOldest = () => {
    for (const key of states.keys())
      if (active(key)) {
        evict(key);
        return;
      }
  };

  defer(() => [...states.keys()].forEach(evict));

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
      if (!image) {
        release(index);
        states.set(key, { status: "empty" });
        return undefined;
      }
      const { width, height } = image;

      ensureSize(width, height);

      const mipmaps = loadMipmaps
        ? (await loadMipmaps(key, image, signal)).slice(0, mips - 1)
        : [];
      signal.throwIfAborted();

      await upload(image, index, mipmaps, signal);
      signal.throwIfAborted();

      states.set(key, { status: "loaded", index });
      touch(key);
      setEntries(current =>
        new Map(current).set(key, { index, size: [width, height] }),
      );
      onLoad?.(key, index, width, height);
      return index;
    } catch (error) {
      if (signal.aborted) return undefined;
      release(index);

      const retryDelay = 5_000;
      states.set(key, { status: "failed", retryAt: Date.now() + retryDelay });
      console.warn("Failed to load texture", error);
      return undefined;
    } finally {
      image?.close();
      loading--;
    }
  };

  const ensureOne = (key: ImageSource) => {
    if (active(key)) {
      touch(key);
      return;
    }
    const state = states.get(key);
    if (state?.status === "failed" && state.retryAt > Date.now()) return;

    let index = acquire();
    if (index === undefined) {
      evictOldest();
      index = acquire();
      if (index === undefined) return;
    }

    const abortController = new AbortController();
    const { signal } = abortController;
    const cancel = () => {
      abortController.abort();
      states.delete(key);
      release(index);
    };

    states.set(key, {
      status: "loading",
      index,
      cancel,
      ready: doLoad(key, index, signal),
    });
  };

  const ensure = (keys: readonly ImageSource[]) => {
    keys = keys.filter(_ => states.get(_)?.status !== "empty");
    const count = ensureLayers(keys.length);
    if (
      loading === 0 &&
      keys.length <= count &&
      keys.every(_ => states.get(_)?.status === "loaded")
    ) {
      keys.forEach(touch);
      return;
    }
    keys = keys
      .toSorted((a, b) => Number(active(b)) - Number(active(a)))
      .slice(0, count);
    const requested = new Set(keys);
    states.forEach((state, key) => {
      if (state.status === "loading" && !requested.has(key)) state.cancel();
    });
    keys.forEach(ensureOne);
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

  const waitFor = async (key: ImageSource, signal?: AbortSignal) => {
    signal?.throwIfAborted();
    const state = states.get(key);
    if (state?.status === "loaded") return state.index;
    if (state?.status === "loading") return withAbort(state.ready, signal);
  };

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
  const { width, height, depthOrArrayLayers, mipLevelCount } = source;
  const encoder = device.createCommandEncoder();
  range(0, mipLevelCount).forEach(mip =>
    encoder.copyTextureToTexture(
      { texture: source, mipLevel: mip },
      { texture: destination, mipLevel: mip },
      [
        Math.max(1, width >> mip),
        Math.max(1, height >> mip),
        depthOrArrayLayers,
      ],
    ),
  );
  device.queue.submit([encoder.finish()]);
};

const range = (start: number, end: number) =>
  Array.from({ length: end - start }, (_, i) => start + i);

const withAbort = async <T>(
  promise: Promise<T>,
  signal?: AbortSignal,
): Promise<T> => {
  signal?.throwIfAborted();
  if (!signal) return promise;
  const { promise: aborted, reject } = Promise.withResolvers<never>();
  const onAbort = () => reject(signal.reason);
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    return await Promise.race([promise, aborted]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
};

const nextPowerOfTwo = (n: number) => 2 ** Math.ceil(Math.log2(Math.max(1, n)));
