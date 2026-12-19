import { defer, derived, signal, untrack } from "signaloits";

export const createBuffer = (
  device: GPUDevice,
  descriptor: GPUBufferDescriptor,
): GPUBuffer => {
  const buffer = device.createBuffer(descriptor);
  defer(() => buffer.destroy());
  return buffer;
};

export const createDataBuffer = (
  device: GPUDevice,
  usage: GPUBufferUsageFlags,
  data: ArrayBufferView,
) => {
  const { buffer: source, byteOffset, byteLength } = data;
  const size = (byteLength + 3) & ~3;
  const buffer = createBuffer(device, {
    size,
    usage: usage | GPUBufferUsage.COPY_DST,
  });
  if (size === byteLength)
    device.queue.writeBuffer(buffer, 0, source, byteOffset, byteLength);
  else {
    const padded = new Uint8Array(size);
    padded.set(new Uint8Array(source, byteOffset, byteLength));
    device.queue.writeBuffer(buffer, 0, padded);
  }
  return buffer;
};

export const createResizableBuffer = (
  device: GPUDevice,
  usage: GPUBufferUsageFlags,
  initialSize: number,
) => {
  const [size, setSize] = signal(0);

  const ensureSize = (required: number) => {
    const aligned = Math.max(4, (required + 3) & ~3);
    let next = untrack(size);
    if (aligned <= next) return;

    if (next === 0) next = aligned;
    else while (next < aligned) next *= 2;
    setSize(next);
  };

  ensureSize(initialSize);
  const buffer = derived(() => createBuffer(device, { size: size(), usage }));

  return {
    buffer,
    ensureSize,
  };
};
