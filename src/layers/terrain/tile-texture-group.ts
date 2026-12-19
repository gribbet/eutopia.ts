import { mipLevelCount, tileTextureSize } from "../../configuration";
import type { Context } from "../../context";
import { loadImage } from "../../image-load";
import type { Vec3 } from "../../model";
import { createTextureGroup } from "../../texture-group";
import type { TextureSource } from "../../texture-loader";
import { fromKey, toKey } from "./common";
import type { TileMapBuffer } from "./tile-map-buffer";

export const createTileTextureGroup = ({
  context,
  map,
  urlPattern,
  layers,
  tileSize = tileTextureSize,
  initialDownsample = 0,
  maxZ = 22,
  mipmap = false,
}: {
  context: Context;
  map: TileMapBuffer;
  urlPattern: string;
  layers?: number;
  tileSize?: number;
  initialDownsample?: number;
  maxZ?: number;
  mipmap?: boolean;
}) => {
  const textureGroup = createTextureGroup({
    context,
    layers,
    size: [tileSize, tileSize],
    mipmap,
    load: (key, signal) => {
      const tile = fromKey(Number(key));
      return mipmap
        ? loadTileMipmaps(tile, signal)
        : loadTileImage(tile, signal);
    },
    onLoad: (key, index) => map.set(fromKey(Number(key)), index),
    onEvict: key => map.clear(fromKey(Number(key))),
  });
  const { texture } = textureGroup;

  const tileUrl = (x: number, y: number, z: number) =>
    urlPattern
      .replace("{z}", z.toString())
      .replace("{x}", x.toString())
      .replace("{y}", y.toString());

  const loadTileImage = async ([x, y, z]: Vec3, signal?: AbortSignal) => [
    await loadImage(tileUrl(x, y, z), signal),
  ];

  const loadTileMipmaps = async (
    [x, y, z]: Vec3,
    signal: AbortSignal,
  ): Promise<TextureSource[]> => {
    const base = await loadImage(tileUrl(x, y, z), signal);
    const [imageWidth, imageHeight] = base.size;
    const sources: TextureSource[] = [base];

    for (let m = 1; m < mipLevelCount && z - m >= 0; m++) {
      const scale = 2 ** m;
      const ancestor = toKey([
        Math.floor(x / scale),
        Math.floor(y / scale),
        z - m,
      ]).toString();
      const layer = await textureGroup.waitFor(ancestor);
      if (layer === undefined) break;
      const width = imageWidth / scale;
      const height = imageHeight / scale;
      sources.push({
        type: "copy",
        layer,
        origin: [(x % scale) * width, (y % scale) * height],
        size: [width, height],
      });
    }

    return sources;
  };

  const ensure = (tiles: readonly Vec3[]) => {
    tiles = unique(
      tiles
        .map(tile => {
          const [, , z] = tile;
          return downsample(tile, Math.max(initialDownsample, z - maxZ));
        })
        .filter(_ => !!_),
    );
    textureGroup.ensure(
      descendants(tiles)
        .toSorted(([, , az], [, , bz]) => az - bz)
        .map(xyz => toKey(xyz).toString()),
    );
  };

  return { ensure, texture };
};

const downsample = ([x, y, z]: Vec3, downsample: number): Vec3 | undefined => {
  if (downsample > z) return undefined;
  const k = 2 ** downsample;
  return [Math.floor(x / k), Math.floor(y / k), z - downsample];
};

const unique = (tiles: readonly Vec3[]) => [
  ...new Map(tiles.map(tile => [toKey(tile), tile])).values(),
];

const parents = (tiles: readonly Vec3[]) =>
  unique(tiles.map(_ => downsample(_, 1)).filter(_ => !!_));

const descendants: (tiles: readonly Vec3[]) => Vec3[] = tiles =>
  tiles.length > 0 ? unique([...tiles, ...descendants(parents(tiles))]) : [];
