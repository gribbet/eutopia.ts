import { defer, effect, resolve, signal } from "signaloits";
import type { MaybeSignal, Signal } from "signaloits";

export const createRenderPipelineAsync = (
  device: GPUDevice,
  descriptor: MaybeSignal<GPURenderPipelineDescriptor>,
): Signal<GPURenderPipeline | undefined> =>
  createAsyncPipeline(descriptor, _ => device.createRenderPipelineAsync(_));

export const createComputePipelineAsync = (
  device: GPUDevice,
  descriptor: MaybeSignal<GPUComputePipelineDescriptor>,
): Signal<GPUComputePipeline | undefined> =>
  createAsyncPipeline(descriptor, _ => device.createComputePipelineAsync(_));

const createAsyncPipeline = <Descriptor, Pipeline>(
  descriptor: MaybeSignal<Descriptor>,
  create: (descriptor: Descriptor) => Promise<Pipeline>,
): Signal<Pipeline | undefined> => {
  const [pipeline, setPipeline] = signal<Pipeline | undefined>(undefined);

  effect(() => {
    const resolved = resolve(descriptor);

    let cancelled = false;
    defer(() => {
      cancelled = true;
    });

    const compile = async () => {
      try {
        const next = await create(resolved);
        if (!cancelled) setPipeline(() => next);
      } catch (error) {
        if (!cancelled) throw error;
      }
    };
    void compile();
  });

  return pipeline;
};
