import { $, effect, resolve } from "signaloits";

import { createDataBuffer } from "../../buffer";
import { createLayerType } from "../../common";
import {
  elevationMaxZoom,
  imageryMaxZoom,
  terrainDownsample,
} from "../../configuration";
import { degreesToRadians, radiansToDegrees } from "../../math";
import type { Vec2, Vec4 } from "../../model";
import type { PickHandlers } from "../../pick-registry";
import { buffer, f32, struct, vec2u } from "../../storage";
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
    const { device, pickRegistry, view } = context;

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

    const center = buffer(struct({ xy: vec2u(), altitude: f32() }), device, {
      usage: GPUBufferUsage.UNIFORM,
    });
    const centerBuffer = center.buffer();
    effect(() => {
      const [lon, lat, altitude] = resolve(view).center;
      center.value.xy = mercatorFromLonLat(lon, lat);
      center.value.altitude = altitude;
    });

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
      centerBuffer,
      imageryMap,
      elevationMap,
      elevationTextures,
      imageryTextures,
    });

    const renderPipeline = createRenderPipeline({
      context,
      tilesBuffer,
      countBuffer,
      centerBuffer,
      imageryTextures,
      elevationTextures,
      pickId,
      ...props,
    });

    const { compute } = computePipeline;

    const update = (encoder: GPUCommandEncoder) => {
      center.flush();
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

const maxMercatorLat = radiansToDegrees(Math.atan(Math.sinh(Math.PI)));

const mercatorFromLonLat = (lon: number, lat: number): Vec2 => {
  const clamped = Math.max(-maxMercatorLat, Math.min(maxMercatorLat, lat));
  const latRad = degreesToRadians(clamped);
  const mx = (lon + 180) / 360;
  const my = 0.5 - Math.log(Math.tan(Math.PI / 4 + latRad / 2)) / (Math.PI * 2);
  return [
    Math.round(mx * 2 ** 31) & 0x7fffffff,
    Math.min(0x7fffffff, Math.max(1, Math.round(my * 2 ** 31))),
  ];
};
