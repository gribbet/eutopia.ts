import { $, effect, resolve } from "signaloits";
import type { Signal } from "signaloits";

import { createBuffer, createDataBuffer } from "../../buffer";
import { viewLayout } from "../../common";
import type { Context } from "../../context";
import { createComputePipelineAsync } from "../../pipeline";
import shader from "./compute.wesl?static";
import type { TileMapBuffer } from "./tile-map-buffer";

export const createComputePipeline = ({
  context,
  tilesBuffer,
  countBuffer,
  centerBuffer,
  elevationMap,
  imageryMap,
  elevationTextures,
  imageryTextures,
}: {
  context: Context;
  tilesBuffer: GPUBuffer;
  countBuffer: GPUBuffer;
  centerBuffer: GPUBuffer;
  imageryMap: TileMapBuffer;
  elevationMap: TileMapBuffer;
  elevationTextures: Signal<GPUTexture>;
  imageryTextures: Signal<GPUTexture>;
}) => {
  const { device, devicePixelRatio, size, view } = context;
  const layout = device.createBindGroupLayout({
    entries: [
      {
        binding: 0,
        visibility: GPUShaderStage.COMPUTE,
        buffer: { type: "storage" },
      },
      {
        binding: 1,
        visibility: GPUShaderStage.COMPUTE,
        buffer: { type: "storage" },
      },
      {
        binding: 2,
        visibility: GPUShaderStage.COMPUTE,
        buffer: { type: "read-only-storage" },
      },
      {
        binding: 3,
        visibility: GPUShaderStage.COMPUTE,
        buffer: { type: "read-only-storage" },
      },
      {
        binding: 4,
        visibility: GPUShaderStage.COMPUTE,
        texture: { viewDimension: "2d-array" },
      },
      {
        binding: 5,
        visibility: GPUShaderStage.COMPUTE,
        texture: { viewDimension: "2d-array" },
      },
      {
        binding: 6,
        visibility: GPUShaderStage.COMPUTE,
        buffer: { type: "uniform" },
      },
    ],
  });

  const pipelineLayout = device.createPipelineLayout({
    bindGroupLayouts: [viewLayout(device), layout],
  });

  const module = device.createShaderModule({ code: shader });
  const pipeline = createComputePipelineAsync(device, {
    layout: pipelineLayout,
    compute: {
      module,
      entryPoint: "main",
      constants: { ["device_pixel_ratio"]: devicePixelRatio },
    },
  });

  const countReadBuffer = createDataBuffer(
    device,
    GPUBufferUsage.MAP_READ,
    new Uint32Array([0]),
  );

  const buffer = createBuffer(device, {
    size: tilesBuffer.size,
    usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
  });

  const bindGroup = $(() =>
    device.createBindGroup({
      layout,
      entries: [
        { binding: 0, resource: { buffer: tilesBuffer } },
        { binding: 1, resource: { buffer: countBuffer } },
        { binding: 2, resource: { buffer: imageryMap.buffer } },
        { binding: 3, resource: { buffer: elevationMap.buffer } },
        {
          binding: 4,
          resource: elevationTextures().createView({ dimension: "2d-array" }),
        },
        {
          binding: 5,
          resource: imageryTextures().createView({ dimension: "2d-array" }),
        },
        { binding: 6, resource: { buffer: centerBuffer } },
      ],
    }),
  );

  let dirty = true;
  let computed = false;
  let copied = false;

  effect(() => {
    resolve(view);
    size();
    imageryTextures();
    elevationTextures();
    dirty = true;
  });

  const compute = (pass: GPUComputePassEncoder) => {
    if (!dirty) return;
    const pipeline_ = pipeline();
    if (!pipeline_) return;
    pass.setPipeline(pipeline_);
    pass.setBindGroup(1, bindGroup());
    pass.dispatchWorkgroups(1);
    dirty = false;
    computed = true;
  };

  const update = (encoder: GPUCommandEncoder) => {
    if (imageryMap.update()) dirty = true;
    if (elevationMap.update()) dirty = true;
    if (!computed || copied || buffer.mapState !== "unmapped") return;
    computed = false;
    copied = true;
    encoder.copyBufferToBuffer(tilesBuffer, 0, buffer, 0, buffer.size);
    encoder.copyBufferToBuffer(countBuffer, 0, countReadBuffer, 0, 4);
  };

  const read = async () => {
    if (!copied) return;
    copied = false;

    try {
      await Promise.all([
        countReadBuffer.mapAsync(GPUMapMode.READ),
        buffer.mapAsync(GPUMapMode.READ),
      ]);
      const [count = 0] = new Uint32Array(countReadBuffer.getMappedRange());
      if (count === 0) return [];
      const result = new Uint32Array(buffer.getMappedRange(0, count * 32));
      return Array.from({ length: count }, (_, i): [number, number, number] => [
        result[i * 8] ?? 0,
        result[i * 8 + 1] ?? 0,
        result[i * 8 + 2] ?? 0,
      ]);
    } finally {
      countReadBuffer.unmap();
      buffer.unmap();
    }
  };

  return {
    compute,
    update,
    read,
  };
};
