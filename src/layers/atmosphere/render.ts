import { $, resolve } from "signaloits";
import type { Signal } from "signaloits";

import type { Context } from "../../context";
import { degreesToRadians } from "../../math";
import { createLayerRenderer } from "../common";
import commonShader from "./common.wgsl";
import lightingWgsl from "./lighting.wgsl";
import skyWgsl from "./sky.wgsl";

export const createRenderPipeline = ({
  context,
  sun,
  sky,
}: {
  context: Context;
  sun: Signal<GPUBuffer>;
  sky: GPUTexture;
}) => {
  const { device } = context;
  const skyShader = `${commonShader}\n${skyWgsl}`;
  const lightingShader = `${commonShader}\n${lightingWgsl}`;

  const sampler = device.createSampler({
    addressModeU: "repeat",
    minFilter: "linear",
    magFilter: "linear",
  });

  const bindGroupLayout = device.createBindGroupLayout({
    entries: [
      {
        binding: 0,
        visibility: GPUShaderStage.VERTEX,
        buffer: { type: "uniform" },
      },
      {
        binding: 2,
        visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
        texture: { sampleType: "float" },
      },
      {
        binding: 3,
        visibility: GPUShaderStage.FRAGMENT,
        sampler: { type: "filtering" },
      },
    ],
  });

  const bindGroup = $(() =>
    device.createBindGroup({
      layout: bindGroupLayout,
      entries: [
        { binding: 0, resource: { buffer: sun() } },
        { binding: 2, resource: sky.createView() },
        { binding: 3, resource: sampler },
      ],
    }),
  );

  const { render: renderSky } = createLayerRenderer({
    context,
    shader: skyShader,
    bindGroupLayout,
    depth: true,
    depthWrite: false,
    blend: false,
    bindGroup,
    draw: pass => pass.draw(3),
  });

  const { render: renderDayNight } = createLayerRenderer({
    context,
    shader: lightingShader,
    bindGroupLayout,
    depth: true,
    depthCompare: "greater",
    depthWrite: false,
    bindGroup,
    draw: pass => pass.draw(3),
  });

  const dayNightVisible = $(() => {
    const {
      center: [, , altitude],
      distance,
      fieldOfView,
    } = resolve(context.view);
    const fov = degreesToRadians(fieldOfView);
    const fieldScale = Math.tan(Math.PI / 8) / Math.tan(fov / 2);
    return altitude + distance * fieldScale > 20000;
  });

  return (pass: GPURenderPassEncoder) => {
    renderSky(pass);
    if (dayNightVisible()) renderDayNight(pass);
  };
};
