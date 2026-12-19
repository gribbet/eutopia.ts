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

  const { element, device, pixelSize } = context;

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

  const readBuffer = createBuffer(device, {
    size: readStride * 3,
    usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
  });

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

  let pending:
    | {
        xy: Vec2;
        state: "queued" | "encoded" | "reading";
        promise: Promise<PickResult>;
        resolve: (result: PickResult) => void;
        reject: (reason?: unknown) => void;
      }
    | undefined;

  const pick = async (xy: Vec2) => {
    while (pending) {
      if (vec2Equal(pending.xy, xy)) return pending.promise;
      await pending.promise;
    }
    const { promise, resolve, reject } = Promise.withResolvers<PickResult>();
    pending = { xy, state: "queued", promise, resolve, reject };
    return promise;
  };

  const encode = (
    encoder: GPUCommandEncoder,
    render: (_: GPURenderPassEncoder) => void,
  ) => {
    if (pending?.state !== "queued") return;
    const [x, y] = pending.xy;
    const [width, height] = pixelSize();
    const { width: cssWidth, height: cssHeight } =
      element.getBoundingClientRect();
    if (cssWidth === 0 || cssHeight === 0) return;
    const ox = Math.min(
      Math.max(0, Math.floor((x / cssWidth) * width)),
      width - 1,
    );
    const oy = Math.min(
      Math.max(0, Math.floor((y / cssHeight) * height)),
      height - 1,
    );
    viewportData.set([
      ((ox + 0.5) / width) * 2 - 1,
      1 - ((oy + 0.5) / height) * 2,
      width,
      height,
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

    encoder.copyTextureToBuffer(
      { texture: xyTexture },
      { buffer: readBuffer, offset: xyReadOffset, bytesPerRow: readStride },
      [1, 1, 1],
    );
    encoder.copyTextureToBuffer(
      { texture: zTexture },
      { buffer: readBuffer, offset: zReadOffset, bytesPerRow: readStride },
      [1, 1, 1],
    );
    encoder.copyTextureToBuffer(
      { texture: idTexture },
      { buffer: readBuffer, offset: idReadOffset, bytesPerRow: readStride },
      [1, 1, 1],
    );
    pending.state = "encoded";
  };

  const read = async () => {
    await readBuffer.mapAsync(GPUMapMode.READ);

    const [x = 0, y = 0] = new Uint32Array(
      readBuffer.getMappedRange(xyReadOffset, 8),
    );
    const [z = 0] = new Float32Array(readBuffer.getMappedRange(zReadOffset, 4));
    const [id = 0xffffffff] = new Uint32Array(
      readBuffer.getMappedRange(idReadOffset, 4),
    );

    const [lon, lat] = lonLatFromMercator(x, y);

    readBuffer.unmap();

    const position: Vec3 = [lon, lat, z];

    return { position, id };
  };

  const update = async () => {
    if (pending?.state !== "encoded") return;
    const current = pending;
    current.state = "reading";
    try {
      current.resolve(await read());
    } catch (error) {
      current.reject(error);
    } finally {
      pending = undefined;
    }
  };

  const postFrame = () => void update();

  return {
    pick,
    encode,
    postFrame,
  };
};

const vec2Equal = ([x1, y1]: Vec2, [x2, y2]: Vec2) => x1 === x2 && y1 === y2;
