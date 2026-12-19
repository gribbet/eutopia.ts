import { $, defer, resolve, signal, untrack } from "signaloits";
import type { MaybeSignal } from "signaloits";

import { mipLevelCount, tileTextureLayers } from "./configuration";
import type { Context } from "./context";
import { createLru } from "./lru";
import type { Vec2 } from "./model";
import { createTexture } from "./texture";
import type { TextureImage } from "./texture-loader";

const retryDelay = 5_000;

type TextureEntry = {
  index: number;
  size: Vec2;
};

export const createTextureGroup = ({
  context,
  layers = tileTextureLayers,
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
  load: (key: string, signal: AbortSignal) => Promise<readonly TextureImage[]>;
  onLoad?: (key: string, index: number, width: number, height: number) => void;
  onEvict?: (key: string, index: number) => void;
}) => {
  const { device, textureLoader } = context;

  const createGroupTexture = (width: number, height: number) =>
    createTexture(device, {
      size: [width, height, layers],
      format: "rgba8unorm",
      mipLevelCount: mipmap
        ? Math.min(
            mipLevelCount,
            Math.floor(Math.log2(Math.max(width, height))) + 1,
          )
        : 1,
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_DST |
        GPUTextureUsage.RENDER_ATTACHMENT,
    });

  const [textureSize, setTextureSize] = signal<Vec2>(size);
  const texture = $(() => createGroupTexture(...textureSize()));
  const [entries, setEntries] = signal<
    Record<string, TextureEntry | undefined>
  >({});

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
  };
  const mapping = createLru<string, Entry>({
    maxSize: layers,
    onEvict: (key, { index, cancel }) => {
      cancel?.();
      if (index === undefined) return;
      if (!cancel) {
        release(index);
        const { [key]: _, ...rest } = entries();
        setEntries(rest);
      }
      onEvict?.(key, index);
    },
  });

  const reset = (width: number, height: number) => {
    mapping.clear();
    setTextureSize([width, height]);
  };

  const ensureSize = (w: number, h: number) => {
    const [width, height] = untrack(textureSize);
    if (w > width || h > height) {
      reset(Math.max(w, width), Math.max(h, height));
      return true;
    }
    return false;
  };

  const doLoad = async (key: string, index: number, signal: AbortSignal) => {
    try {
      const source = await load(key, signal);
      signal.throwIfAborted();
      const [first] = source;
      if (!first) throw new Error(`Texture loader returned no images: ${key}`);

      const [width, height] = first.size;

      if (ensureSize(width, height)) {
        release(index);
        ensureOne(key);
        return;
      }

      const target = texture();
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
    } catch (error) {
      release(index);
      if (signal.aborted) return;

      mapping.set(key, { failed: Date.now() + retryDelay });
      console.warn("Failed to load texture", error);
    }
  };

  const ensure = (keys: readonly string[]) => {
    const current = new Set(mapping.keys());
    keys = [...new Set(keys)]
      .sort((a, b) => Number(current.has(b)) - Number(current.has(a)))
      .slice(0, layers);
    const requested = new Set(keys);
    mapping
      .entries()
      .filter(([key]) => !requested.has(key))
      .forEach(([, { cancel }]) => cancel?.());
    keys.forEach(ensureOne);
  };

  const ensureOne = (key: string) => {
    const current = mapping.get(key);
    if (current?.failed && current.failed > Date.now()) return;
    if (current?.index !== undefined) return mapping.set(key, current);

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
    };

    mapping.set(key, { index, cancel });

    void doLoad(key, index, signal);
  };

  const get = (key: MaybeSignal<string | undefined>) => {
    let previous: string | undefined;
    return $(() => {
      const target = resolve(key);
      if (!target) return (previous = undefined);
      const all = entries();
      const current = all[target];
      if (current) {
        previous = target;
        return current;
      }
      return previous ? all[previous] : undefined;
    });
  };

  defer(() => {
    mapping.clear();
  });

  return {
    ensure,
    get,
    texture,
  };
};
