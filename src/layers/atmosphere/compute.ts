import { $ } from "signaloits";
import type { Signal } from "signaloits";

import { viewLayout } from "../../common";
import type { Context } from "../../context";
import { createComputePipelineAsync } from "../../pipeline";
import shader from "./sky.wesl?static";

export const createComputePipeline = ({
  context,
  sun,
  sky,
  skySize,
}: {
  context: Context;
  sun: Signal<GPUBuffer>;
  sky: GPUTexture;
  skySize: number;
}) => {
  const { device } = context;

  const bindGroupLayout = device.createBindGroupLayout({
    entries: [
      {
        binding: 0,
        visibility: GPUShaderStage.COMPUTE,
        buffer: { type: "uniform" },
      },
      {
        binding: 1,
        visibility: GPUShaderStage.COMPUTE,
        storageTexture: { access: "write-only", format: "rgba16float" },
      },
    ],
  });

  const pipelineLayout = device.createPipelineLayout({
    bindGroupLayouts: [viewLayout(device), bindGroupLayout],
  });

  const bindGroup = $(() =>
    device.createBindGroup({
      layout: bindGroupLayout,
      entries: [
        { binding: 0, resource: { buffer: sun() } },
        { binding: 1, resource: sky.createView() },
      ],
    }),
  );

  const module = device.createShaderModule({ code: shader });
  const pipeline = createComputePipelineAsync(device, {
    layout: pipelineLayout,
    compute: {
      module,
      entryPoint: "compute",
    },
  });

  return (pass: GPUComputePassEncoder) => {
    const pipeline_ = pipeline();
    if (!pipeline_) return;
    pass.setPipeline(pipeline_);
    pass.setBindGroup(1, bindGroup());
    pass.dispatchWorkgroups(skySize / 8, skySize / 8);
  };
};
