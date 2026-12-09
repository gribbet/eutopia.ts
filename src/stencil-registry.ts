import { defer } from "signaloits";

export type StencilRegistry = ReturnType<typeof createStencilRegistry>;

export const createStencilRegistry = () => {
  const used = new Set<number>();

  const allocate = () => {
    for (let id = 1; id <= 255; id++) {
      if (used.has(id)) continue;
      used.add(id);
      defer(() => used.delete(id));
      return id;
    }
    throw new Error("Stencil ID space exhausted");
  };

  return { allocate };
};
