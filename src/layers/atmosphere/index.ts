import { effect, resolve } from "signaloits";

import { createLayerType } from "../../common";
import type { Mutable, Vec4 } from "../../model";
import { buffer, vec4f } from "../../storage";
import { createTexture } from "../../texture";
import { createComputePipeline } from "./compute";
import { createRenderPipeline } from "./render";
import { atmosphereSun } from "./sun";

export type AtmosphereProps = {
  time?: Date;
};

export const atmosphere = createLayerType<AtmosphereProps>(
  (context, { time }) => {
    const { device } = context;

    const sun = buffer(vec4f(), device, { usage: GPUBufferUsage.UNIFORM });

    const skySize = 64;
    const sky = createTexture(device, {
      size: [skySize, skySize],
      format: "rgba16float",
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
    });

    const computePipeline = createComputePipeline({
      context,
      sun: sun.buffer,
      sky,
      skySize,
    });

    const render = createRenderPipeline({ context, sun: sun.buffer, sky });

    const sunDirection: Mutable<Vec4> = [0, 0, 0, 0];
    effect(() => {
      sun.value = atmosphereSun(resolve(time) ?? new Date(), sunDirection);
    });

    const compute = (pass: GPUComputePassEncoder) => {
      sun.flush();
      computePipeline(pass);
    };

    return { compute, render };
  },
);
