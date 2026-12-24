import { $, resolve } from "signaloits";

import { createDataBuffer } from "../../buffer";
import { createLayerType } from "../../common";
import {
  elevationMaxZoom,
  imageryMaxZoom,
  terrainDownsample,
} from "../../configuration";
import type { Vec4 } from "../../model";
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
    const { device, pickRegistry } = context;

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

    const imagery = $(() =>
      createTileTextureGroup({
        context,
        map: imageryMap,
        url: resolve(imageryUrl),
        maxZ: imageryMaxZoom,
        mipmap: true,
      }),
    );

    const imageryTextures = $(() => imagery().texture());

    const elevationMap = createTileMapBuffer(device);

    const elevation = $(() =>
      createTileTextureGroup({
        context,
        map: elevationMap,
        url: resolve(elevationUrl),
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
      context,
      tilesBuffer,
      countBuffer,
      imageryMap,
      elevationMap,
      elevationTextures,
      imageryTextures,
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

    const { compute } = computePipeline;

    const update = (encoder: GPUCommandEncoder) => {
      computePipeline.update(encoder);
      renderPipeline.update(encoder);
    };

    const { render, pick } = renderPipeline;

    const postFrame = () => void updateTiles();

    const updateTiles = async () => {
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
