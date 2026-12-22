import { createBuffer, createDataBuffer } from "./buffer";
import { viewLayout } from "./common";
import type { Context } from "./context";
import { lonLatFromMercator } from "./math";
import type { Vec2, Vec3 } from "./model";
import { createTexture } from "./texture";

export type Picker = ReturnType<typeof createPicker>;

export type PickResult = {
  position: Vec3;
  id: number;
};

export const createPicker = (context: Context, viewBuffer: GPUBuffer) => {
  const readStride = 256;
  const xyReadOffset = 0;
  const zReadOffset = readStride;
  const idReadOffset = readStride * 2;
  const readBufferCount = 3;

  const { device, size, pixelSize } = context;

  const xyTexture = createTexture(device, {
    size: [1, 1],
    format: "rg32uint",
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  });

  const zTexture = createTexture(device, {
    size: [1, 1],
    format: "r32float",
    usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
  });

  const idTexture = createTexture(device, {
    size: [1, 1],
    format: "r32uint",
    usage:
      GPUTextureUsage.RENDER_ATTACHMENT |
      GPUTextureUsage.COPY_SRC |
      GPUTextureUsage.TEXTURE_BINDING,
  });

  const depthTexture = createTexture(device, {
    size: [1, 1],
    format: "depth24plus",
    usage: GPUTextureUsage.RENDER_ATTACHMENT,
  });

  const xyView = xyTexture.createView();
  const zView = zTexture.createView();
  const idView = idTexture.createView();
  const depthView = depthTexture.createView();

  const available = new Set(
    Array.from({ length: readBufferCount }, () =>
      createBuffer(device, {
        size: readStride * 3,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      }),
    ),
  );

  const viewportData = new Float32Array([0, 0, 1, 1]);
  const viewportBuffer = createDataBuffer(
    device,
    GPUBufferUsage.UNIFORM,
    viewportData,
  );

  const bindGroup = device.createBindGroup({
    layout: viewLayout(device),
    entries: [
      { binding: 0, resource: { buffer: viewBuffer } },
      { binding: 1, resource: { buffer: viewportBuffer } },
    ],
  });

  type PickRequest = {
    xy: Vec2;
    promise: Promise<PickResult>;
    resolve: (result: PickResult) => void;
    reject: (reason?: unknown) => void;
  };

  const queue: PickRequest[] = [];
  let pending: PickRequest | undefined;

  const pick = (xy: Vec2) => {
    const existing = queue.find(_ => vec2Equal(_.xy, xy));
    if (existing) return existing.promise;
    const { promise, resolve, reject } = Promise.withResolvers<PickResult>();
    queue.push({ xy, promise, resolve, reject });
    return promise;
  };

  const encode = (
    encoder: GPUCommandEncoder,
    render: (_: GPURenderPassEncoder) => void,
  ) => {
    if (queue.length === 0 || available.size === 0) return;

    const [width, height] = size();
    if (width === 0 || height === 0) return;

    const request = queue.shift();
    if (!request) return;

    const { xy } = request;
    const [x, y] = xy;
    const [pixelWidth, pixelHeight] = pixelSize();
    const ox = Math.min(
      Math.max(0, Math.floor((x / width) * pixelWidth)),
      pixelWidth - 1,
    );
    const oy = Math.min(
      Math.max(0, Math.floor((y / height) * pixelHeight)),
      pixelHeight - 1,
    );
    viewportData.set([
      ((ox + 0.5) / pixelWidth) * 2 - 1,
      1 - ((oy + 0.5) / pixelHeight) * 2,
      pixelWidth,
      pixelHeight,
    ]);
    device.queue.writeBuffer(viewportBuffer, 0, viewportData);

    const pass = encoder.beginRenderPass({
      colorAttachments: [
        {
          view: xyView,
          loadOp: "clear",
          storeOp: "store",
        },
        {
          view: zView,
          loadOp: "clear",
          storeOp: "store",
        },
        {
          view: idView,
          loadOp: "clear",
          storeOp: "store",
        },
      ],
      depthStencilAttachment: {
        view: depthView,
        depthLoadOp: "clear",
        depthStoreOp: "discard",
        depthClearValue: 1.0,
      },
    });

    pass.setBindGroup(0, bindGroup);
    render(pass);
    pass.end();

    pending = request;
  };

  const read = async () => {
    if (!pending) return;
    const [buffer] = available;
    if (!buffer) return;
    const { resolve, reject } = pending;
    pending = undefined;
    available.delete(buffer);

    try {
      const encoder = device.createCommandEncoder();
      encoder.copyTextureToBuffer(
        { texture: xyTexture },
        { buffer, offset: xyReadOffset, bytesPerRow: readStride },
        [1, 1, 1],
      );
      encoder.copyTextureToBuffer(
        { texture: zTexture },
        { buffer, offset: zReadOffset, bytesPerRow: readStride },
        [1, 1, 1],
      );
      encoder.copyTextureToBuffer(
        { texture: idTexture },
        { buffer, offset: idReadOffset, bytesPerRow: readStride },
        [1, 1, 1],
      );
      device.queue.submit([encoder.finish()]);

      await buffer.mapAsync(GPUMapMode.READ);
      try {
        const [x = 0, y = 0] = new Uint32Array(
          buffer.getMappedRange(xyReadOffset, 8),
        );
        const [z = 0] = new Float32Array(buffer.getMappedRange(zReadOffset, 4));
        const [id = 0xffffffff] = new Uint32Array(
          buffer.getMappedRange(idReadOffset, 4),
        );
        const [lon, lat] = lonLatFromMercator(x, y);
        resolve({ position: [lon, lat, z], id });
      } finally {
        buffer.unmap();
      }
    } catch (error) {
      reject(error);
    } finally {
      available.add(buffer);
    }
  };

  const idle = () => queue.length === 0 && available.size > 0;

  const postFrame = () => void read();

  return {
    pick,
    idle,
    encode,
    postFrame,
  };
};

const vec2Equal = ([x1, y1]: Vec2, [x2, y2]: Vec2) => x1 === x2 && y1 === y2;
