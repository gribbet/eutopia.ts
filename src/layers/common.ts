import { $, resolve } from "signaloits";
import type { Properties, Signal } from "signaloits";

import { alphaBlend, viewLayout } from "../common";
import type { Context } from "../context";
import { createRenderPipelineAsync } from "../pipeline";
import { loadShader } from "../shader";

export type CommonLayerProps = {
  depth?: boolean;
  depthWrite?: boolean;
  polygonOffset?: number;
  overdraw?: boolean;
};

export const createLayerRenderer = ({
  context,
  shader,
  topology = "triangle-list",
  bindGroupLayout,
  buffers,
  constants,
  depth,
  depthWrite,
  polygonOffset,
  overdraw,
  bindGroup,
  draw,
}: {
  context: Context;
  shader: Signal<string | undefined>;
  topology?: GPUPrimitiveTopology;
  bindGroupLayout: GPUBindGroupLayout;
  buffers?: GPUVertexBufferLayout[];
  constants?: Record<string, GPUPipelineConstantValue>;
  bindGroup: Signal<GPUBindGroup>;
  draw: (pass: GPURenderPassEncoder) => void;
} & Properties<CommonLayerProps>) => {
  const { device, format, sampleCount, stencilRegistry } = context;

  const stencilId =
    overdraw !== undefined ? stencilRegistry.allocate() : undefined;

  const commonShader = loadShader(new URL("./common.wgsl", import.meta.url));

  const pipelineLayout = device.createPipelineLayout({
    bindGroupLayouts: [viewLayout(device), bindGroupLayout],
  });

  const depthStencil = $((): GPUDepthStencilState => {
    const depthEnabled = resolve(depth) ?? true;

    const noOverdrawStencil: GPUStencilFaceState = {
      compare: "not-equal",
      passOp: "replace",
      failOp: "keep",
      depthFailOp: "keep",
    };

    return {
      format: "depth24plus-stencil8" as const,
      depthWriteEnabled: resolve(depthWrite) ?? depthEnabled,
      depthCompare: depthEnabled ? "less" : "always",
      depthBias: resolve(polygonOffset) ?? 0,
      ...(resolve(overdraw) === false && {
        stencilFront: noOverdrawStencil,
        stencilBack: noOverdrawStencil,
      }),
    };
  });

  const pickDepthStencil = $((): GPUDepthStencilState => {
    const depthEnabled = resolve(depth) ?? true;
    return {
      format: "depth24plus" as const,
      depthWriteEnabled: true,
      depthCompare: depthEnabled ? "less" : "always",
      depthBias: resolve(polygonOffset) ?? 0,
    };
  });

  const module = $(() => {
    const commonCode = commonShader();
    const code = shader();
    if (commonCode === undefined || code === undefined) return undefined;
    return device.createShaderModule({ code: commonCode + code });
  });

  const pipeline = createRenderPipelineAsync(device, () => {
    const module_ = module();
    if (!module_) return undefined;
    return {
      layout: pipelineLayout,
      vertex: { module: module_, entryPoint: "vertex", buffers },
      primitive: { topology },
      depthStencil: depthStencil(),
      fragment: {
        module: module_,
        entryPoint: "render",
        constants,
        targets: [
          {
            format,
            blend: alphaBlend,
          },
          {
            format: "rgba8unorm",
            blend: alphaBlend,
          },
        ],
      },
      multisample: { count: sampleCount },
    };
  });

  const pickPipeline = createRenderPipelineAsync(device, () => {
    const module_ = module();
    if (!module_) return undefined;
    return {
      layout: pipelineLayout,
      vertex: { module: module_, entryPoint: "vertex", buffers },
      primitive: { topology },
      depthStencil: pickDepthStencil(),
      fragment: {
        module: module_,
        entryPoint: "pick",
        targets: [
          { format: "rg32uint" },
          { format: "r32float" },
          { format: "r32uint" },
        ],
      },
      multisample: { count: 1 },
    };
  });

  const render = (pass: GPURenderPassEncoder) => {
    const pipeline_ = pipeline();
    if (!pipeline_) return;
    pass.setPipeline(pipeline_);
    pass.setBindGroup(1, bindGroup());
    if (stencilId !== undefined && resolve(overdraw) === false)
      pass.setStencilReference(stencilId);
    draw(pass);
  };

  const pick = (pass: GPURenderPassEncoder) => {
    const pipeline_ = pickPipeline();
    if (!pipeline_) return;
    pass.setPipeline(pipeline_);
    pass.setBindGroup(1, bindGroup());
    draw(pass);
  };

  return { render, pick };
};
