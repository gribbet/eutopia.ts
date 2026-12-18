import { defer, effect, signal } from "signaloits";
import type { Signal } from "signaloits";

export const createRenderPipelineAsync = (
  device: GPUDevice,
  descriptor: () => GPURenderPipelineDescriptor | undefined,
): Signal<GPURenderPipeline | undefined> =>
  createAsyncPipeline(descriptor, _ => device.createRenderPipelineAsync(_));

export const createComputePipelineAsync = (
  device: GPUDevice,
  descriptor: () => GPUComputePipelineDescriptor | undefined,
): Signal<GPUComputePipeline | undefined> =>
  createAsyncPipeline(descriptor, _ => device.createComputePipelineAsync(_));

const createAsyncPipeline = <Descriptor, Pipeline>(
  descriptor: () => Descriptor | undefined,
  create: (descriptor: Descriptor) => Promise<Pipeline>,
): Signal<Pipeline | undefined> => {
  const [pipeline, setPipeline] = signal<Pipeline | undefined>(undefined);

  effect(() => {
    const desc = descriptor();
    if (desc === undefined) {
      setPipeline(() => undefined);
      return;
    }

    let cancelled = false;
    defer(() => {
      cancelled = true;
    });

    const compile = async () => {
      try {
        const next = await create(desc);
        if (!cancelled) setPipeline(() => next);
      } catch (error) {
        if (!cancelled) throw error;
      }
    };
    void compile();
  });

  return pipeline;
};
