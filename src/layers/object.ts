import { $, defer, effect, map, resolve, signal } from "signaloits";
import type { Properties } from "signaloits";

import { createDataBuffer } from "../buffer";
import { createLayerType } from "../common";
import { createImageTexture } from "../image-texture";
import type { Vec2, Vec3, Vec4 } from "../model";
import type { PickHandlers } from "../pick-registry";
import { loadShader } from "../shader";
import {
  createSlotAllocator,
  f32,
  position,
  struct,
  u32,
  vec4f,
} from "../storage";
import { createLayerRenderer } from "./common";
import type { CommonLayerProps } from "./common";

export type Vertex = {
  position: Vec3;
  color?: Vec4;
  uv?: Vec2;
  normal?: Vec3;
};

export type Mesh = {
  vertices: readonly Vertex[];
  indices: readonly Vec3[];
  image?: string;
};

export type Instance = PickHandlers & {
  position: Vec3;
  orientation?: Vec4;
  scale?: number;
  minScalePixels?: number;
  maxScalePixels?: number;
  color?: Vec4;
  diffuse?: Vec4;
};

export type ObjectProps = CommonLayerProps & {
  mesh: Mesh;
  instances: readonly Properties<Instance>[];
};

const defaultOrientation: Vec4 = [0, 0, 0, 1];
const defaultColor: Vec4 = [1, 1, 1, 1];
const defaultOutline: Vec4 = [0, 0, 0, 0];

export const object = createLayerType<ObjectProps>(
  (context, { mesh, instances, ...props }) => {
    const { device, pickRegistry } = context;

    const slots = createSlotAllocator(
      struct({
        position: position(),
        orientation: vec4f(),
        scale: f32(),
        minScalePixels: f32(),
        maxScalePixels: f32(),
        color: vec4f(),
        pickId: u32(),
        diffuse: vec4f(),
        outline: vec4f(),
      }),
      device,
      {
        usage: GPUBufferUsage.STORAGE,
        initialCapacity: 16,
      },
    );

    const image = $(() => resolve(mesh).image);
    const imageTexture = createImageTexture({ device, image, label: "mesh" });

    const shader = loadShader(new URL("./object.wgsl", import.meta.url));

    const bindGroupLayout = device.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX,
          buffer: { type: "read-only-storage" },
        },
        {
          binding: 1,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { viewDimension: "2d" },
        },
        {
          binding: 2,
          visibility: GPUShaderStage.FRAGMENT,
          sampler: { type: "filtering" },
        },
      ],
    });

    const sampler = device.createSampler({
      magFilter: "linear",
      minFilter: "linear",
    });

    const bindGroup = $(() =>
      device.createBindGroup({
        layout: bindGroupLayout,
        entries: [
          { binding: 0, resource: { buffer: slots.buffer() } },
          { binding: 1, resource: imageTexture().createView() },
          { binding: 2, resource: sampler },
        ],
      }),
    );

    const { render, pick } = createLayerRenderer({
      context,
      shader,
      topology: "triangle-list",
      bindGroupLayout,
      ...props,
      buffers: [
        {
          arrayStride: 48,
          attributes: [
            { shaderLocation: 0, offset: 0, format: "float32x3" },
            { shaderLocation: 1, offset: 12, format: "float32x4" },
            { shaderLocation: 2, offset: 28, format: "float32x2" },
            { shaderLocation: 3, offset: 36, format: "float32x3" },
          ],
        },
      ],
      bindGroup,
      draw: (pass: GPURenderPassEncoder) => {
        const mesh = meshBuffers();
        if (!mesh) return;
        const { vertex, indices, indexCount } = mesh;
        const count = slots.count();
        if (indexCount === 0 || count === 0) return;
        pass.setVertexBuffer(0, vertex);
        pass.setIndexBuffer(indices, "uint32");
        pass.drawIndexed(indexCount, count);
      },
    });

    type MeshBuffers = {
      vertex: GPUBuffer;
      indices: GPUBuffer;
      indexCount: number;
    };
    const [meshBuffers, setMeshBuffers] = signal<MeshBuffers | undefined>(
      undefined,
    );

    effect(() => {
      const _mesh = resolve(mesh);
      const vertexData = new Float32Array(_mesh.vertices.length * 12);
      _mesh.vertices.forEach((v, i) => {
        const offset = i * 12;
        vertexData.set(v.position, offset);
        vertexData.set(v.color ?? [1, 1, 1, 1], offset + 3);
        vertexData.set(v.uv ?? [0, 0], offset + 7);
        vertexData.set(v.normal ?? [0, 0, 1], offset + 9);
      });

      const vertex = createDataBuffer(
        device,
        GPUBufferUsage.VERTEX,
        vertexData,
      );
      const indicesData = new Uint32Array(_mesh.indices.flat());
      const indices = createDataBuffer(
        device,
        GPUBufferUsage.INDEX,
        new Uint8Array(
          indicesData.buffer,
          indicesData.byteOffset,
          indicesData.byteLength,
        ),
      );
      setMeshBuffers({
        vertex,
        indices,
        indexCount: indicesData.length,
      });
    });

    map(instances, instance => {
      const [item, release] = slots.allocate();
      defer(release);

      const {
        position,
        orientation,
        scale,
        minScalePixels,
        maxScalePixels,
        color,
        diffuse,
        outline,
        ...rest
      } = resolve(instance);

      const pickId = pickRegistry.allocate(rest);
      effect(() => {
        item.pickId = pickId();
      });
      effect(() => {
        item.position = resolve(position);
      });
      effect(() => {
        item.orientation = resolve(orientation) ?? defaultOrientation;
      });
      effect(() => {
        item.scale = resolve(scale) ?? 1;
        item.minScalePixels = resolve(minScalePixels) ?? -1;
        item.maxScalePixels = resolve(maxScalePixels) ?? -1;
      });
      effect(() => {
        item.color = resolve(color) ?? defaultColor;
      });
      effect(() => {
        item.diffuse = resolve(diffuse) ?? defaultColor;
      });
      effect(() => {
        item.outline = resolve(outline) ?? defaultOutline;
      });
    });

    const update = () => slots.flush();

    return {
      update,
      render,
      pick,
    };
  },
);
