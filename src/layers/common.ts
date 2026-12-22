import { $, resolve } from "signaloits";
import type { Properties, Signal } from "signaloits";

import { alphaBlend, viewLayout } from "../common";
import type { Context } from "../context";
import { createRenderPipelineAsync } from "../pipeline";
import commonShader from "./common.wgsl";

export type CommonLayerProps = {
  depth?: boolean;
  depthWrite?: boolean;
  polygonOffset?: number;
  overdraw?: boolean;
  cullMode?: GPUCullMode;
};

export const createLayerRenderer = ({
  context,
  shader,
  topology = "triangle-list",
  cullMode,
  bindGroupLayout,
  buffers,
  constants,
  depth,
  depthCompare,
  depthWrite,
  blend = true,
  polygonOffset,
  overdraw,
  bindGroup,
  draw,
}: {
  context: Context;
  shader: string;
  topology?: GPUPrimitiveTopology;
  bindGroupLayout: GPUBindGroupLayout;
  buffers?: GPUVertexBufferLayout[];
  constants?: Record<string, GPUPipelineConstantValue>;
  depthCompare?: GPUCompareFunction;
  blend?: boolean;
  bindGroup: Signal<GPUBindGroup>;
  draw: (pass: GPURenderPassEncoder) => void;
} & Properties<CommonLayerProps>) => {
  const { device, format, sampleCount, stencilRegistry } = context;

  const stencilId =
    overdraw !== undefined ? stencilRegistry.allocate() : undefined;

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
      depthCompare: depthCompare ?? (depthEnabled ? "less" : "always"),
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

  const module = device.createShaderModule({ code: commonShader + shader });

  const pipeline = createRenderPipelineAsync(
    device,
    $(() => ({
      layout: pipelineLayout,
      vertex: { module, entryPoint: "vertex", buffers, constants },
      primitive: { topology, cullMode: resolve(cullMode) ?? "back" },
      depthStencil: depthStencil(),
      fragment: {
        module,
        entryPoint: "render",
        targets: [
          {
            format,
            blend: blend ? alphaBlend : undefined,
          },
          {
            format: "rgba8unorm",
            blend: blend ? alphaBlend : undefined,
          },
        ],
      },
      multisample: { count: sampleCount },
    })),
  );

  const pickPipeline = createRenderPipelineAsync(
    device,
    $(() => ({
      layout: pipelineLayout,
      vertex: { module, entryPoint: "vertex", buffers, constants },
      primitive: { topology, cullMode: resolve(cullMode) ?? "back" },
      depthStencil: pickDepthStencil(),
      fragment: {
        module,
        entryPoint: "pick",
        targets: [
          { format: "rg32uint" },
          { format: "r32float" },
          { format: "r32uint" },
        ],
      },
      multisample: { count: 1 },
    })),
  );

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
