import { $, effect, map, resolve } from "signaloits";
import type { Properties } from "signaloits";

import { createLayerType } from "../../common";
import { lngLatDistance } from "../../math";
import type { ImageSource, Vec2, Vec3, Vec4 } from "../../model";
import type { PickHandlers } from "../../pick-registry";
import {
  array,
  buffer,
  createSlotAllocator,
  f32,
  i32,
  position,
  struct,
  u32,
  vec2f,
  vec4f,
} from "../../storage";
import { createTextureGroup } from "../../texture-group";
import { createLayerRenderer } from "../common";
import type { CommonLayerProps } from "../common";
import shader from "./render.wesl?static";

export type Line = PickHandlers & {
  vertices: readonly Vec3[];
  color?: Vec4;
  width: number;
  minWidthPixels?: number;
  maxWidthPixels?: number;
  image?: ImageSource;
  imageSize?: number;
  imageOffset?: number;
};

export type LineProps = CommonLayerProps & {
  lines: readonly Properties<Line>[];
};

const defaultColor: Vec4 = [1, 1, 1, 1];
const defaultOutline: Vec4 = [0, 0, 0, 0];
const defaultSize: Vec2 = [0, 0];

export const line = createLayerType<LineProps>(
  (context, { lines, ...commonProps }) => {
    const { device, pickRegistry } = context;

    const vertexStorage = buffer(
      array(
        struct({
          position: position(),
          flags: u32(), // bit 0 = isFirst, bit 1 = isLast
          lineIndex: u32(),
          distance: f32(),
        }),
      ),
      device,
      {
        usage: GPUBufferUsage.STORAGE,
        initialCapacity: 1024,
      },
    );

    const slots = createSlotAllocator(
      struct({
        color: vec4f(),
        width: f32(),
        minWidthPixels: f32(),
        maxWidthPixels: f32(),
        pickId: u32(),
        outline: vec4f(),
        texture: i32(),
        textureSize: vec2f(),
        imageSize: f32(),
        imageOffset: f32(),
      }),
      device,
      {
        usage: GPUBufferUsage.STORAGE,
        initialCapacity: 16,
      },
    );

    const textureGroup = createTextureGroup({
      context,
      mipmap: false,
    });

    const bindGroupLayout = device.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX,
          buffer: { type: "read-only-storage" },
        },
        {
          binding: 1,
          visibility: GPUShaderStage.VERTEX,
          buffer: { type: "read-only-storage" },
        },
        {
          binding: 2,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { viewDimension: "2d-array" },
        },
        {
          binding: 3,
          visibility: GPUShaderStage.FRAGMENT,
          sampler: { type: "filtering" },
        },
      ],
    });

    const sampler = device.createSampler({
      magFilter: "linear",
      minFilter: "linear",
      addressModeU: "repeat",
      addressModeV: "clamp-to-edge",
    });

    const bindGroup = $(() =>
      device.createBindGroup({
        layout: bindGroupLayout,
        entries: [
          { binding: 0, resource: { buffer: vertexStorage.buffer() } },
          { binding: 1, resource: { buffer: slots.buffer() } },
          { binding: 2, resource: textureGroup.texture().createView() },
          { binding: 3, resource: sampler },
        ],
      }),
    );

    const { render, pick } = createLayerRenderer({
      context,
      bindGroupLayout,
      shader,
      cullMode: "none",
      ...commonProps,
      bindGroup,
      draw: pass => {
        if (totalVertices === 0) return;
        pass.draw(12, totalVertices);
      },
    });

    const whiteImage = new ImageData(
      new Uint8ClampedArray([255, 255, 255, 255]),
      1,
      1,
    );

    const entries = map(lines, entry => {
      const [item, index] = slots.allocate();

      const {
        vertices,
        color,
        width,
        minWidthPixels,
        maxWidthPixels,
        image,
        imageSize,
        imageOffset,
        outline,
        ...rest
      } = resolve(entry);
      const metadata = textureGroup.get($(() => resolve(image) ?? whiteImage));
      const pickId = pickRegistry.allocate(rest);

      effect(() => {
        item.color = resolve(color) ?? defaultColor;
      });
      effect(() => {
        item.width = resolve(width);
        item.minWidthPixels = resolve(minWidthPixels) ?? 0;
        item.maxWidthPixels = resolve(maxWidthPixels) ?? Infinity;
      });
      effect(() => {
        item.pickId = pickId();
      });
      effect(() => {
        item.outline = resolve(outline) ?? defaultOutline;
      });
      effect(() => {
        const { index = -1, size = defaultSize } = metadata() ?? {};
        item.texture = index;
        item.textureSize = size;
      });
      effect(() => {
        item.imageSize = resolve(imageSize) ?? 1000;
      });
      effect(() => {
        const offset = resolve(imageOffset) ?? 0;
        item.imageOffset = ((offset % 1) + 1) % 1;
      });

      return { vertices, index };
    });

    let totalVertices = 0;

    effect(() => {
      const polylines = entries().map(({ vertices, index }) => ({
        vertices: resolve(vertices),
        lineIndex: index(),
      }));
      const count = polylines.reduce((sum, p) => sum + p.vertices.length, 0);
      vertexStorage.value.resize(count);

      let vi = 0;
      polylines.forEach(({ vertices: polyline, lineIndex }) => {
        let distance = 0;
        polyline.forEach((position, k) => {
          if (k > 0) distance += lngLatDistance(polyline[k - 1]!, position);
          const item = vertexStorage.value.items[vi++];
          if (!item) return;
          item.position = position;
          item.flags = (k === 0 ? 1 : 0) | (k === polyline.length - 1 ? 2 : 0);
          item.lineIndex = lineIndex;
          item.distance = distance;
        });
      });
      totalVertices = count;
    });

    const images = $(() => [
      ...new Set(resolve(lines).map(_ => resolve(_.image) ?? whiteImage)),
    ]);

    const update = () => {
      textureGroup.ensure(images());
      vertexStorage.flush();
      slots.flush();
    };

    return { update, render, pick };
  },
);
