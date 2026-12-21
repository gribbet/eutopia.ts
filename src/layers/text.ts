import { $, map, resolve } from "signaloits";
import type { Properties } from "signaloits";

import { createLayer, createLayerType } from "../common";
import type { Vec3, Vec4 } from "../model";
import type { PickHandlers } from "../pick-registry";
import { billboard } from "./billboard";
import type { CommonLayerProps } from "./common";
import { createTextImage } from "./text-image";

export type TextEntry = PickHandlers & {
  text: string;
  position: Vec3;
  size: number;
  font: string;
  fontSize: number;
  color?: Vec4;
  minScale: number;
  maxScale: number;
};

export type TextProps = CommonLayerProps & {
  entries: readonly Properties<TextEntry>[];
};

export const text = createLayerType<TextProps>(
  (context, { entries, ...props }) => {
    const { devicePixelRatio } = context;
    const billboards = map(entries, entry => {
      const { text, font, fontSize, minScale, maxScale, ...rest } =
        resolve(entry);
      const image = $(() =>
        createTextImage({
          text: resolve(text),
          font: resolve(font),
          fontSize: resolve(fontSize) * devicePixelRatio,
        }),
      );

      return {
        ...rest,
        image,
        minScale: $(() => resolve(minScale) / devicePixelRatio),
        maxScale: $(() => resolve(maxScale) / devicePixelRatio),
      };
    });

    return createLayer(context, billboard({ billboards, ...props }));
  },
);
