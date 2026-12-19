export const createDevice = async () => {
  if (!("gpu" in navigator)) throw new Error("WebGPU is not supported");
  const { gpu } = navigator;
  const adapter = await gpu.requestAdapter();
  if (!adapter) throw new Error("No WebGPU adapter found");

  return await adapter.requestDevice({
    requiredLimits: {
      maxTextureArrayLayers: adapter.limits.maxTextureArrayLayers,
    },
  });
};
