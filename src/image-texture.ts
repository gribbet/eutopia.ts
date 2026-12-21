import { $, defer, effect, resolve, signal } from "signaloits";
import type { MaybeSignal, Signal } from "signaloits";

import { loadImage } from "./image-load";
import type { ImageSource } from "./model";
import { createTexture } from "./texture";

export const createImageTexture = ({
  device,
  image,
  label,
}: {
  device: GPUDevice;
  image: MaybeSignal<ImageSource | undefined>;
  label: string;
}): Signal<GPUTexture> => {
  const [source, setSource] = signal<ImageBitmap | undefined>(undefined);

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
      device.queue.writeTexture({ texture }, pixel, { bytesPerRow: 4 }, [1, 1]);
      return texture;
    }

    const { width, height } = current;
    const nextTexture = createTexture(device, {
      size: [width, height],
      format: "rgba8unorm",
      usage:
        GPUTextureUsage.TEXTURE_BINDING |
        GPUTextureUsage.COPY_DST |
        GPUTextureUsage.RENDER_ATTACHMENT,
    });
    device.queue.copyExternalImageToTexture(
      { source: current },
      { texture: nextTexture, premultipliedAlpha: false },
      [width, height],
    );
    return nextTexture;
  });

  const load = async (target: ImageSource, signal: AbortSignal) => {
    try {
      const loaded = await loadImage(target, signal);
      if (signal.aborted) {
        loaded.close();
        return;
      }
      setSource(loaded);
    } catch (error) {
      if (signal.aborted) return;
      console.warn(`Failed to load ${label} image`, error);
    }
  };

  effect(() => {
    const current = source();
    if (current) defer(() => current.close());
  });

  effect(() => {
    const resolved = resolve(image);
    if (!resolved) {
      setSource(undefined);
      return;
    }
    const abortController = new AbortController();
    defer(() => abortController.abort());
    void load(resolved, abortController.signal);
  });

  return imageTexture;
};
