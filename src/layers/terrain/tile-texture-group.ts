import { mipLevelCount } from "../../configuration";
import type { Context } from "../../context";
import { fetchImage } from "../../image-load";
import type { Vec3 } from "../../model";
import { createTextureGroup } from "../../texture-group";
import type { TextureCopy } from "../../texture-loader";
import { fromKey, toKey } from "./common";
import { createPmtilesLoader } from "./pmtiles";
import type { TileMapBuffer } from "./tile-map-buffer";

export const createTileTextureGroup = ({
  context,
  map,
  url,
  layers = 32,
  initialDownsample = 0,
  maxZ = 22,
  mipmap = false,
}: {
  context: Context;
  map: TileMapBuffer;
  url: string;
  layers?: number;
  initialDownsample?: number;
  maxZ?: number;
  mipmap?: boolean;
}) => {
  const loadTile = createTileLoader(url);

  const textureGroup = createTextureGroup({
    context,
    layers,
    mipmap,
    load: (key, signal) => loadTile(fromKey(Number(key)), signal),
    loadMipmaps: mipmap
      ? (key, image, signal) =>
          loadTileMipmaps(fromKey(Number(key)), image, signal)
      : undefined,
    onLoad: (key, index) => map.set(fromKey(Number(key)), index),
    onEvict: key => map.clear(fromKey(Number(key))),
  });
  const { texture } = textureGroup;

  const loadTileMipmaps = async (
    [x, y, z]: Vec3,
    { width: imageWidth, height: imageHeight }: ImageBitmap,
    signal: AbortSignal,
  ): Promise<TextureCopy[]> => {
    const copies: TextureCopy[] = [];

    for (let m = 1; m < mipLevelCount && z - m >= 0; m++) {
      const scale = 2 ** m;
      const ancestor = toKey([
        Math.floor(x / scale),
        Math.floor(y / scale),
        z - m,
      ]).toString();
      const layer = await textureGroup.waitFor(ancestor, signal);
      if (layer === undefined) break;
      const width = imageWidth / scale;
      const height = imageHeight / scale;
      copies.push({
        layer,
        origin: [(x % scale) * width, (y % scale) * height],
        size: [width, height],
      });
    }

    return copies;
  };

  const ensure = (tiles: readonly Vec3[]) => {
    const downsampled = tiles
      .map(tile => {
        const [, , z] = tile;
        return downsample(tile, Math.max(initialDownsample, z - maxZ));
      })
      .filter(_ => !!_);
    textureGroup.ensure(
      ancestors(downsampled)
        .toSorted(([, , az], [, , bz]) => az - bz)
        .map(xyz => toKey(xyz).toString()),
    );
  };

  return { ensure, texture };
};

const createTileLoader = (
  url: string,
): ((tile: Vec3, signal: AbortSignal) => Promise<ImageBitmap | undefined>) => {
  if (isPmtilesUrl(url)) return createPmtilesLoader(url);
  if (!/\{[xyz]\}/.test(url))
    return async ([, , z], signal) =>
      z === 0 ? fetchImage(url, signal) : undefined;
  return ([x, y, z], signal) =>
    fetchImage(
      url
        .replace("{z}", z.toString())
        .replace("{x}", x.toString())
        .replace("{y}", y.toString()),
      signal,
    );
};

const isPmtilesUrl = (url: string) => {
  try {
    return new URL(url, location.href).pathname
      .toLowerCase()
      .endsWith(".pmtiles");
  } catch {
    return false;
  }
};

const downsample = ([x, y, z]: Vec3, downsample: number): Vec3 | undefined => {
  if (downsample > z) return undefined;
  const k = 2 ** downsample;
  return [Math.floor(x / k), Math.floor(y / k), z - downsample];
};

const ancestors = (tiles: readonly Vec3[]): Vec3[] => {
  const result = new Map<number, Vec3>();
  for (const tile of tiles) {
    let current: Vec3 | undefined = tile;
    while (current) {
      const key = toKey(current);
      if (result.has(key)) break;
      result.set(key, current);
      current = downsample(current, 1);
    }
  }
  return [...result.values()];
};
