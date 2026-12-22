import { $, map, resolve } from "signaloits";
import type { Properties } from "signaloits";

import { createLayer, createLayerType } from "../common";
import type { Vec3, Vec4 } from "../model";
import type { PickHandlers } from "../pick-registry";
import type { CommonLayerProps } from "./common";
import { earcut } from "./earcut";
import { fill } from "./fill";

export type Polygon = {
  rings: readonly (readonly Vec3[])[]; // first ring is the exterior, subsequent rings are holes
  color?: Vec4;
};

export type PolygonProps = PickHandlers &
  CommonLayerProps & {
    polygons: readonly Properties<Polygon>[];
  };

export const polygon = createLayerType<PolygonProps>(
  (context, { polygons, ...props }) => {
    const entries = map(polygons, entry => {
      const { rings, color } = resolve(entry);
      const triangulated = $(() => {
        const [exterior = [], ...holes] = resolve(rings);
        return {
          vertices: [exterior, ...holes].flat(),
          indices: earcut(exterior, holes),
        };
      });
      return { triangulated, color };
    });

    const vertices = $(() =>
      entries().flatMap(({ triangulated, color }) => {
        const _color = resolve(color);
        return triangulated().vertices.map(position => ({
          position,
          color: _color,
        }));
      }),
    );

    const indices = $(() => {
      let offset = 0;
      return entries().flatMap(({ triangulated }) => {
        const { vertices, indices } = triangulated();
        const base = offset;
        offset += vertices.length;
        return indices.map(_ => _ + base);
      });
    });

    return createLayer(
      context,
      fill({
        ...props,
        vertices,
        indices,
      }),
    );
  },
);
