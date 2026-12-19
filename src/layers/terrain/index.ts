import { $, effect, resolve, untrack } from "signaloits";

import { createDataBuffer } from "../../buffer";
import { createLayerType } from "../../common";
import {
  elevationMaxZoom,
  imageryMaxZoom,
  terrainDownsample,
} from "../../configuration";
import type { Vec2, Vec4 } from "../../model";
import type { PickHandlers } from "../../pick-registry";
import type { CommonLayerProps } from "../common";
import { createComputePipeline } from "./compute";
import { createRenderPipeline } from "./render";
import { createTileMapBuffer } from "./tile-map-buffer";
import { createTileTextureGroup } from "./tile-texture-group";

export type TerrainProps = PickHandlers &
  CommonLayerProps & {
    imageryUrl: string;
    elevationUrl: string;
    color?: Vec4;
    saturation?: number;
  };

export const terrain = createLayerType<TerrainProps>(
  (context, { imageryUrl, elevationUrl, pickable = true, ...props }) => {
    const { device, pickRegistry, devicePixelRatio, size, pixelSize, view } =
      context;

    const maxTiles = 1024;
    const tilesBuffer = createDataBuffer(
      device,
      GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
      new Uint32Array(maxTiles * 8),
    );

    const countBuffer = createDataBuffer(
      device,
      GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC,
      new Uint32Array([0]),
    );

    const imageryMap = createTileMapBuffer(device);

    const imagery = $(() => {
      const imagery = createTileTextureGroup({
        context,
        map: imageryMap,
        urlPattern: resolve(imageryUrl),
        layers: estimateImageryLayers(untrack(pixelSize)),
        maxZ: imageryMaxZoom,
        mipmap: true,
      });
      imagery.ensure([[0, 0, 0]]);
      return imagery;
    });

    const imageryTextures = $(() => imagery().texture());

    const elevationMap = createTileMapBuffer(device);

    const elevation = $(() =>
      createTileTextureGroup({
        context,
        map: elevationMap,
        urlPattern: resolve(elevationUrl),
        layers: estimateImageryLayers(untrack(pixelSize)) / 4,
        initialDownsample: terrainDownsample,
        maxZ: elevationMaxZoom,
      }),
    );

    const elevationTextures = $(() => elevation().texture());

    const pickId = pickRegistry.allocate({
      ...props,
      pickable,
    });

    const computePipeline = createComputePipeline({
      device,
      tilesBuffer,
      countBuffer,
      imageryMapBuffer: imageryMap.buffer,
      elevationMapBuffer: elevationMap.buffer,
      elevationTextures,
      imageryTextures,
      devicePixelRatio,
    });

    const renderPipeline = createRenderPipeline({
      context,
      tilesBuffer,
      countBuffer,
      imageryTextures,
      elevationTextures,
      pickId,
      ...props,
    });

    let dirty = true;
    let computed = false;

    effect(() => {
      resolve(view);
      size();
      imageryTextures();
      elevationTextures();
      dirty = true;
    });

    const compute = (pass: GPUComputePassEncoder) => {
      if (!dirty) return;
      if (!computePipeline.compute(pass)) return;
      dirty = false;
      computed = true;
    };

    const update = (encoder: GPUCommandEncoder) => {
      if (imageryMap.update()) dirty = true;
      if (elevationMap.update()) dirty = true;
      renderPipeline.update(encoder);
    };

    const { render, pick } = renderPipeline;

    const postFrame = () => void updateTiles();

    const updateTiles = async () => {
      if (!computed || computePipeline.reading) return;
      computed = false;
      const tiles = await computePipeline.read();
      if (!tiles) return;
      elevation().ensure(tiles);
      imagery().ensure(tiles);
    };

    return {
      compute,
      update,
      render,
      pick,
      postFrame,
    };
  },
);

const estimateImageryLayers = ([width, height]: Vec2) => {
  const baseLayers = 192;
  const tilesPerMegapixel = 55;
  const target =
    baseLayers + ((width * height) / 1_000_000) * tilesPerMegapixel;
  return 2 ** Math.ceil(Math.log2(target));
};
