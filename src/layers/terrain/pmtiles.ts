import { loadImage } from "../../image-load";
import type { Vec3 } from "../../model";

export const createPmtilesLoader = (url: string) => {
  const loadArchive = async () => {
    const { PMTiles } = await import("pmtiles");
    return new PMTiles(url);
  };
  const archive = loadArchive();

  return async ([x, y, z]: Vec3, signal: AbortSignal) => {
    const pmtiles = await archive;
    signal.throwIfAborted();
    const result = await pmtiles.getZxy(z, x, y, signal);
    signal.throwIfAborted();
    if (!result) return undefined;
    return loadImage(new Blob([result.data]), signal);
  };
};
