import { defer, effect, resolve, root } from "signaloits";
import type { MaybeSignal } from "signaloits";
import { mat4 } from "wgpu-matrix";

import { createDataBuffer } from "./buffer";
import { createLayer, viewLayout } from "./common";
import type { LayerDescriptor } from "./common";
import { container } from "./container";
import { createContext } from "./context";
import { degreesToRadians } from "./math";
import type { View } from "./model";
import { createMouse } from "./mouse";
import { createPicker } from "./picker";
import { createRenderer } from "./renderer";
import { buffer, f32, mat4f, position, struct, vec2f } from "./storage";
import { setNow } from "./transition";

export type World = ReturnType<typeof createWorld>;

export type WorldProperties = {
  element: HTMLCanvasElement;
  device: GPUDevice;
  view: MaybeSignal<View>;
  layers: MaybeSignal<readonly LayerDescriptor[]>;
};

export const createWorld = ({
  element,
  device,
  view,
  layers,
}: WorldProperties) => {
  const world = root(dispose => {
    const context = createContext(element, device, view);
    const { size, textureLoader, pickRegistry } = context;

    const renderer = createRenderer(context);

    const viewUniform = buffer(
      struct({
        center: position(),
        projection: mat4f(),
        screenSize: vec2f(),
        distance: f32(),
      }),
      device,
      { usage: GPUBufferUsage.UNIFORM },
    );
    const viewportBuffer = createDataBuffer(
      device,
      GPUBufferUsage.UNIFORM,
      new Float32Array([0, 0, 1, 1]),
    );

    const picker = createPicker(context, viewUniform.buffer());
    const { pick } = picker;

    const layout = viewLayout(device);

    const bindGroup = device.createBindGroup({
      layout,
      entries: [
        { binding: 0, resource: { buffer: viewUniform.buffer() } },
        { binding: 1, resource: { buffer: viewportBuffer } },
      ],
    });

    const projection = mat4.identity();
    effect(() => {
      const [width, height] = size();
      if (width === 0 || height === 0) return;
      const { center, distance, orientation, fieldOfView } = resolve(view);
      const [yaw, pitch, roll] = orientation;

      const aspect = width / height;
      const fov = degreesToRadians(fieldOfView);
      const fieldScale = Math.tan(Math.PI / 8) / Math.tan(fov / 2);
      const translateDist = distance * fieldScale;
      const near = Math.max(translateDist - distance, distance * 0.001);
      const far = Math.hypot(translateDist, distance * 100);

      mat4.perspective(fov, aspect, near, far, projection);

      mat4.translate(projection, [0, 0, -translateDist], projection);
      mat4.rotateY(projection, roll, projection);
      mat4.rotateX(projection, pitch, projection);
      mat4.rotateZ(projection, -yaw, projection);

      viewUniform.value.center = center;
      viewUniform.value.projection = projection;
      viewUniform.value.screenSize = [width, height];
      viewUniform.value.distance = distance;
    });

    const root = createLayer(context, container({ layers }));

    const mouse = createMouse({ element, pick, pickRegistry, view });
    const { isDragging } = mouse;

    const renderPass = (pass: GPURenderPassEncoder) => {
      pass.setBindGroup(0, bindGroup);
      root.render(pass);
    };
    const pickPass = (pass: GPURenderPassEncoder) => root.pick?.(pass);

    let running = true;
    const frame = (t: number) => {
      if (!running) return;
      setNow(t);
      viewUniform.flush();

      const encoder = device.createCommandEncoder();

      const compute = encoder.beginComputePass();
      compute.setBindGroup(0, bindGroup);
      root.compute?.(compute);
      compute.end();

      root.update?.(encoder);

      textureLoader.update(encoder);

      renderer.render(encoder, renderPass);

      if (picker.idle()) mouse.update();
      picker.encode(encoder, pickPass);

      device.queue.submit([encoder.finish()]);

      root.postFrame?.();
      picker.postFrame();

      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);

    defer(() => {
      running = false;
    });

    return {
      pick,
      isDragging,
      dispose,
    };
  });
  defer(world.dispose);
  return world;
};
