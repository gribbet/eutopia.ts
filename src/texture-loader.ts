import { createMipmapper } from "./mipmapper";

export type TextureCopy = {
  layer: number;
  origin: [x: number, y: number];
  size: [width: number, height: number];
};

type TextureSource =
  | { type: "image"; image: ImageBitmap }
  | { type: "copy"; copy: TextureCopy };

export type TextureLoader = ReturnType<typeof createTextureLoader>;

export const createTextureLoader = ({ device }: { device: GPUDevice }) => {
  const mipmapper = createMipmapper(device);
  type Load = {
    texture: GPUTexture;
    source: TextureSource;
    mipLevel: number;
    generateMipmaps: boolean;
    layer: number;
    complete: (error?: unknown) => void;
  };
  const loads: Load[] = [];

  const enqueue = async (
    texture: GPUTexture,
    source: TextureSource,
    mipLevel: number,
    layer: number,
    generateMipmaps: boolean,
    signal?: AbortSignal,
  ) => {
    signal?.throwIfAborted();
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    const cancel = () => {
      const index = loads.indexOf(entry);
      if (index >= 0) loads.splice(index, 1);
      entry.complete(signal?.reason);
    };
    const entry: Load = {
      texture,
      source,
      mipLevel,
      layer,
      generateMipmaps,
      complete: (error?: unknown) => {
        signal?.removeEventListener("abort", cancel);
        if (error === undefined) resolve();
        else reject(error);
      },
    };
    loads.push(entry);
    signal?.addEventListener("abort", cancel, { once: true });
    return promise;
  };

  const load = (
    texture: GPUTexture,
    image: ImageBitmap,
    mipLevel = 0,
    layer = 0,
    generateMipmaps = false,
    signal?: AbortSignal,
  ) =>
    enqueue(
      texture,
      { type: "image", image },
      mipLevel,
      layer,
      generateMipmaps,
      signal,
    );

  const copy = (
    texture: GPUTexture,
    source: TextureCopy,
    mipLevel = 0,
    layer = 0,
    generateMipmaps = false,
    signal?: AbortSignal,
  ) =>
    enqueue(
      texture,
      { type: "copy", copy: source },
      mipLevel,
      layer,
      generateMipmaps,
      signal,
    );

  const upload = (entry: Load, encoder: GPUCommandEncoder) => {
    try {
      const { texture, source, mipLevel, layer, generateMipmaps } = entry;
      if (source.type === "image") {
        const { image } = source;
        const { width, height } = image;
        device.queue.copyExternalImageToTexture(
          { source: image },
          {
            texture,
            mipLevel,
            origin: { z: layer },
            premultipliedAlpha: false,
          },
          [width, height],
        );
      } else {
        const {
          layer: sourceLayer,
          origin: [ox, oy],
          size: [width, height],
        } = source.copy;
        encoder.copyTextureToTexture(
          { texture, mipLevel: 0, origin: [ox, oy, sourceLayer] },
          { texture, mipLevel, origin: [0, 0, layer] },
          [width, height, 1],
        );
      }
      if (generateMipmaps)
        mipmapper.generate(encoder, texture, layer, mipLevel + 1);
      entry.complete();
    } catch (error) {
      entry.complete(error);
    }
  };

  const update = (encoder: GPUCommandEncoder) => {
    if (!mipmapper.ready) return;
    loads.splice(0, 16).forEach(entry => upload(entry, encoder));
  };

  return { load, copy, update };
};
