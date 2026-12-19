import { $ } from "signaloits";

import { alphaBlend } from "./common";
import type { Context } from "./context";
import { createRenderPipelineAsync } from "./pipeline";
import { loadShader } from "./shader";
import { createTexture } from "./texture";

const clearColor: GPUColor = [0, 0, 0, 0];

export const createOutliner = (context: Context) => {
  const { device, devicePixelRatio, format, sampleCount, pixelSize } = context;
  const shader = loadShader(new URL("./outliner.wgsl", import.meta.url));
  const outlineTextureFormat: GPUTextureFormat = "rgba8unorm";

  const outlineTexture = $(() =>
    createTexture(device, {
      size: [...pixelSize()],
      sampleCount,
      format: outlineTextureFormat,
      usage: GPUTextureUsage.RENDER_ATTACHMENT,
    }),
  );

  const resolvedOutlineTexture = $(() =>
    createTexture(device, {
      size: [...pixelSize()],
      format: outlineTextureFormat,
      usage:
        GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    }),
  );

  const outlineView = $(() => outlineTexture().createView());
  const resolvedOutlineView = $(() => resolvedOutlineTexture().createView());

  const bindGroupLayout = device.createBindGroupLayout({
    entries: [
      { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: {} },
      { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
    ],
  });
  const sampler = device.createSampler({
    addressModeU: "clamp-to-edge",
    addressModeV: "clamp-to-edge",
    magFilter: "linear",
    minFilter: "linear",
  });
  const bindGroup = $(() =>
    device.createBindGroup({
      layout: bindGroupLayout,
      entries: [
        { binding: 0, resource: resolvedOutlineView() },
        { binding: 1, resource: sampler },
      ],
    }),
  );

  const pipeline = createRenderPipelineAsync(device, () => {
    const code = shader();
    if (code === undefined) return undefined;
    const module = device.createShaderModule({ code });
    return {
      layout: device.createPipelineLayout({
        bindGroupLayouts: [bindGroupLayout],
      }),
      vertex: { module, entryPoint: "vertex" },
      fragment: {
        module,
        entryPoint: "fragment",
        constants: { ["device_pixel_ratio"]: devicePixelRatio },
        targets: [
          {
            format,
            blend: alphaBlend,
          },
        ],
      },
    };
  });

  const attachment = (): GPURenderPassColorAttachment => ({
    view: outlineView(),
    resolveTarget: resolvedOutlineView(),
    clearValue: clearColor,
    loadOp: "clear",
    storeOp: "discard",
  });

  const render = (encoder: GPUCommandEncoder) => {
    const pipeline_ = pipeline();
    if (!pipeline_) return;
    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: context.context.getCurrentTexture().createView(),
          loadOp: "load",
          storeOp: "store",
        },
      ],
    });
    pass.setPipeline(pipeline_);
    pass.setBindGroup(0, bindGroup());
    pass.draw(3);
    pass.end();
  };

  return {
    attachment,
    render,
  };
};
