import { $ } from "signaloits";
import type { Signal } from "signaloits";

import { createBuffer, createDataBuffer } from "../../buffer";
import { viewLayout } from "../../common";
import { createComputePipelineAsync } from "../../pipeline";
import { loadShaders } from "../../shader";

export const createComputePipeline = ({
  device,
  tilesBuffer,
  countBuffer,
  elevationMapBuffer,
  imageryMapBuffer,
  elevationTextures,
  imageryTextures,
  devicePixelRatio,
}: {
  device: GPUDevice;
  tilesBuffer: GPUBuffer;
  countBuffer: GPUBuffer;
  imageryMapBuffer: GPUBuffer;
  elevationMapBuffer: GPUBuffer;
  elevationTextures: Signal<GPUTexture>;
  imageryTextures: Signal<GPUTexture>;
  devicePixelRatio: number;
}) => {
  const shader = loadShaders(
    new URL("../common.wgsl", import.meta.url),
    new URL("./compute.wgsl", import.meta.url),
  );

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
        buffer: { type: "storage" },
      },
      {
        binding: 3,
        visibility: GPUShaderStage.COMPUTE,
        buffer: { type: "read-only-storage" },
      },
      {
        binding: 4,
        visibility: GPUShaderStage.COMPUTE,
        buffer: { type: "read-only-storage" },
      },
      {
        binding: 5,
        visibility: GPUShaderStage.COMPUTE,
        texture: { viewDimension: "2d-array" },
      },
      {
        binding: 6,
        visibility: GPUShaderStage.COMPUTE,
        texture: { viewDimension: "2d-array" },
      },
    ],
  });

  const pipelineLayout = device.createPipelineLayout({
    bindGroupLayouts: [viewLayout(device), layout],
  });

  const pipeline = createComputePipelineAsync(device, () => {
    const code = shader();
    if (code === undefined) return undefined;
    const module = device.createShaderModule({
      code,
    });
    return {
      layout: pipelineLayout,
      compute: {
        module,
        entryPoint: "main",
        constants: { device_pixel_ratio: devicePixelRatio },
      },
    };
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

  const elevationCacheBuffer = $(() => {
    void elevationTextures();
    return createDataBuffer(
      device,
      GPUBufferUsage.STORAGE,
      new Uint32Array(4 * 16376).fill(0xffffffff),
    );
  });

  const bindGroup = $(() =>
    device.createBindGroup({
      layout,
      entries: [
        { binding: 0, resource: { buffer: tilesBuffer } },
        { binding: 1, resource: { buffer: countBuffer } },
        { binding: 2, resource: { buffer: elevationCacheBuffer() } },
        { binding: 3, resource: { buffer: imageryMapBuffer } },
        { binding: 4, resource: { buffer: elevationMapBuffer } },
        {
          binding: 5,
          resource: elevationTextures().createView({ dimension: "2d-array" }),
        },
        {
          binding: 6,
          resource: imageryTextures().createView({ dimension: "2d-array" }),
        },
      ],
    }),
  );

  let reading = false;

  const compute = (pass: GPUComputePassEncoder) => {
    const pipeline_ = pipeline();
    if (!pipeline_) return false;
    pass.setPipeline(pipeline_);
    pass.setBindGroup(1, bindGroup());
    pass.dispatchWorkgroups(1);
    return true;
  };

  const read = async () => {
    if (reading) return;
    reading = true;

    const encoder = device.createCommandEncoder();
    encoder.copyBufferToBuffer(tilesBuffer, 0, buffer, 0, buffer.size);
    encoder.copyBufferToBuffer(countBuffer, 0, countReadBuffer, 0, 4);
    device.queue.submit([encoder.finish()]);

    await Promise.all([
      countReadBuffer.mapAsync(GPUMapMode.READ),
      buffer.mapAsync(GPUMapMode.READ),
    ]);
    const [count = 0] = new Uint32Array(countReadBuffer.getMappedRange());
    const result = new Uint32Array(buffer.getMappedRange().slice(0));

    countReadBuffer.unmap();
    buffer.unmap();
    reading = false;

    return Array.from({ length: count }, (_, i): [number, number, number] => [
      result[i * 8] ?? 0,
      result[i * 8 + 1] ?? 0,
      result[i * 8 + 2] ?? 0,
    ]);
  };

  return {
    compute,
    read,
    get reading() {
      return reading;
    },
  };
};
