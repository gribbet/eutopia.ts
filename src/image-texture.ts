import { $, defer, effect, resolve, signal } from "signaloits";
import type { MaybeSignal, Signal } from "signaloits";

import { createTexture } from "./texture";
import { loadTextureImage } from "./texture-loader";
import type { TextureImage } from "./texture-loader";

export const createImageTexture = ({
  device,
  image,
  label,
}: {
  device: GPUDevice;
  image: MaybeSignal<string | undefined>;
  label: string;
}): Signal<GPUTexture> => {
  const [source, setSource] = signal<TextureImage | undefined>(undefined);

  const imageTexture = $(() => {
    const current = source();
    if (!current) {
      const texture = createTexture(device, {
        size: [1, 1],
        format: "rgba8unorm",
        usage:
          GPUTextureUsage.TEXTURE_BINDING |
          GPUTextureUsage.COPY_DST |
          GPUTextureUsage.RENDER_ATTACHMENT,
      });
      const pixel = new Uint8Array(
        resolve(image) ? [0, 0, 0, 0] : [255, 255, 255, 255],
      );
      device.queue.writeTexture(
        { texture },
        pixel,
        { bytesPerRow: 4 },
        [1, 1],
      );
      return texture;
    }

    const {
      image: bitmap,
      size: [width, height],
    } = current;
    const nextTexture = createTexture(device, {
      size: [width, height],
      format: "rgba8unorm",
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_DST |
        GPUTextureUsage.RENDER_ATTACHMENT,
    });
    device.queue.copyExternalImageToTexture(
      { source: bitmap },
      { texture: nextTexture },
      [width, height],
    );
    return nextTexture;
  });

  const loadImage = async (url: string, signal: AbortSignal) => {
    try {
      const loaded = await loadTextureImage(url, signal);
      if (signal.aborted) return;
      setSource(loaded);
    } catch (error) {
      if (signal.aborted) return;
      console.warn(`Failed to load ${label} image`, error);
    }
  };

  effect(() => {
    const url = resolve(image);
    if (!url) {
      setSource(undefined);
      return;
    }
    const abortController = new AbortController();
    defer(() => abortController.abort());
    void loadImage(url, abortController.signal);
  });

  return imageTexture;
};
