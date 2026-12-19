import type { TextureImage } from "./image-load";
import { createMipmapper } from "./mipmapper";

export type { TextureImage };

export type TextureCopy = {
  type: "copy";
  layer: number;
  origin: [x: number, y: number];
  size: [width: number, height: number];
};

export type TextureSource = TextureImage | TextureCopy;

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

  const load = async (
    texture: GPUTexture,
    source: TextureSource,
    mipLevel = 0,
    layer = 0,
    generateMipmaps = false,
    signal?: AbortSignal,
  ) => {
    signal?.throwIfAborted();
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    const entry: Load = {
      texture,
      source,
      mipLevel,
      layer,
      generateMipmaps,
      complete: (error?: unknown) => {
        if (error === undefined) resolve();
        else reject(error);
      },
    };
    const cancel = () => {
      const index = loads.indexOf(entry);
      if (index >= 0) loads.splice(index, 1);
      entry.complete(signal?.reason);
    };
    loads.push(entry);
    signal?.addEventListener("abort", cancel, { once: true });
    return promise;
  };

  const upload = (entry: Load, encoder: GPUCommandEncoder) => {
    try {
      const { texture, source, mipLevel, layer, generateMipmaps } = entry;
      if (source.type === "image") {
        const {
          data,
          size: [width, height],
        } = source;
        device.queue.writeTexture(
          { texture, mipLevel, origin: { z: layer } },
          data,
          { bytesPerRow: width * 4, rowsPerImage: height },
          [width, height, 1],
        );
      } else {
        const {
          layer: sourceLayer,
          origin: [ox, oy],
          size: [width, height],
        } = source;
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

  return { load, update };
};
