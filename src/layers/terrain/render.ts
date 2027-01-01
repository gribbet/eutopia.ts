import type { MaybeSignal } from "signaloits";
import { $, effect, resolve } from "signaloits";

import { createDataBuffer } from "../../buffer";
import { terrainDownsample } from "../../configuration";
import type { Context } from "../../context";
import type { Vec4 } from "../../model";
import { buffer, f32, struct, u32, vec4f } from "../../storage";
import { createLayerRenderer } from "../common";
import shader from "./render.wesl?static";

export const createRenderPipeline = ({
  context,
  tilesBuffer,
  countBuffer,
  centerBuffer,
  imageryTextures,
  elevationTextures,
  pickId,
  outline,
  color,
  saturation,
  ...props
}: {
  context: Context;
  tilesBuffer: GPUBuffer;
  countBuffer: GPUBuffer;
  centerBuffer: GPUBuffer;
  imageryTextures: () => GPUTexture;
  elevationTextures: () => GPUTexture;
  pickId: () => number;
  outline?: MaybeSignal<Vec4 | undefined>;
  color?: MaybeSignal<Vec4 | undefined>;
  saturation?: MaybeSignal<number | undefined>;
  depth?: MaybeSignal<boolean | undefined>;
  depthWrite?: MaybeSignal<boolean | undefined>;
  polygonOffset?: MaybeSignal<number | undefined>;
}) => {
  const { device, devicePixelRatio } = context;

  const resolution = $(() => {
    const { width, height } = elevationTextures();
    const size = Math.max(width, height);
    return Math.max(32, Math.floor(size / 2 ** terrainDownsample));
  });

  const bindGroupLayout = device.createBindGroupLayout({
    entries: [
      {
        binding: 0,
        visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
        buffer: { type: "read-only-storage" },
      },
      {
        binding: 1,
        visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
        texture: { viewDimension: "2d-array" },
      },
      {
        binding: 2,
        visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
        texture: { viewDimension: "2d-array" },
      },
      {
        binding: 3,
        visibility: GPUShaderStage.FRAGMENT,
        sampler: { type: "filtering" },
      },
      {
        binding: 4,
        visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
        buffer: { type: "uniform" },
      },
      {
        binding: 5,
        visibility: GPUShaderStage.VERTEX,
        buffer: { type: "uniform" },
      },
    ],
  });

  const uniforms = buffer(
    struct({
      color: vec4f(),
      saturation: f32(),
      outline: vec4f(),
      pickId: u32(),
      resolution: f32(),
    }),
    device,
    { usage: GPUBufferUsage.UNIFORM },
  );
  effect(() => {
    uniforms.value.color = resolve(color) ?? [1, 1, 1, 1];
  });
  effect(() => {
    uniforms.value.saturation = resolve(saturation) ?? 1;
  });
  effect(() => {
    uniforms.value.outline = resolve(outline) ?? [0, 0, 0, 0];
  });
  effect(() => {
    uniforms.value.pickId = pickId();
  });
  effect(() => {
    uniforms.value.resolution = resolution();
  });

  const mesh = $(() => createMesh(device, resolution()));

  const sampler = device.createSampler({
    magFilter: "linear",
    minFilter: "linear",
    mipmapFilter: "linear",
    maxAnisotropy: 16,
  });

  const bindGroup = $(() =>
    device.createBindGroup({
      layout: bindGroupLayout,
      entries: [
        { binding: 0, resource: { buffer: tilesBuffer } },
        {
          binding: 1,
          resource: imageryTextures().createView({ dimension: "2d-array" }),
        },
        {
          binding: 2,
          resource: elevationTextures().createView({ dimension: "2d-array" }),
        },
        { binding: 3, resource: sampler },
        { binding: 4, resource: { buffer: uniforms.buffer() } },
        { binding: 5, resource: { buffer: centerBuffer } },
      ],
    }),
  );

  const { render, pick } = createLayerRenderer({
    context,
    bindGroupLayout,
    buffers: [
      {
        arrayStride: 12,
        attributes: [{ shaderLocation: 0, format: "uint32x3", offset: 0 }],
      },
    ],
    topology: "triangle-list",
    shader,
    constants: { ["device_pixel_ratio"]: devicePixelRatio },
    ...props,
    bindGroup,
    draw: (pass: GPURenderPassEncoder) => {
      const { verticesBuffer, indicesBuffer, indirectBuffer } = mesh();
      pass.setVertexBuffer(0, verticesBuffer);
      pass.setIndexBuffer(indicesBuffer, "uint32");
      pass.drawIndexedIndirect(indirectBuffer, 0);
    },
  });

  const update = (encoder: GPUCommandEncoder) => {
    encoder.copyBufferToBuffer(countBuffer, 0, mesh().indirectBuffer, 4, 4);
    uniforms.flush();
  };

  return {
    update,
    render,
    pick,
  };
};

const createMesh = (device: GPUDevice, resolution: number) => {
  const count = resolution + 2;
  const vertices = Array.from({ length: count + 1 }, (_, x) =>
    Array.from({ length: count + 1 }, (_, y) => [
      ...[x, y].map(
        _ => (Math.min(Math.max(_ - 1, 0), resolution) / resolution) * 2 ** 31,
      ),
      [x, y].some(_ => _ === 0 || _ === count) ? 1 : 0,
    ]),
  ).flat(2);
  const indexCount = count ** 2 * 6;
  const indirectBuffer = createDataBuffer(
    device,
    GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_DST,
    new Uint32Array([indexCount, 0, 0, 0, 0]),
  );
  const verticesBuffer = createDataBuffer(
    device,
    GPUBufferUsage.VERTEX,
    new Uint32Array(vertices),
  );

  const band = 8;
  const indices = Array.from({ length: Math.ceil(count / band) }, (_, strip) =>
    Array.from({ length: count }, (_, y) =>
      Array.from({ length: Math.min(band, count - strip * band) }, (_, dx) => {
        const x = strip * band + dx;
        const i = y * (count + 1) + x;
        const [a, b, c, d] = [i, i + 1, i + count + 1, i + count + 2];
        return (x + y) & 1 ? [a, b, c, b, d, c] : [a, d, c, a, b, d];
      }),
    ),
  ).flat(3);
  const indicesBuffer = createDataBuffer(
    device,
    GPUBufferUsage.INDEX,
    new Uint32Array(indices),
  );

  return { verticesBuffer, indicesBuffer, indirectBuffer };
};
