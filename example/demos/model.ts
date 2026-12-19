import type { LayerDescriptor, PickEvent, View } from "eutopia.ts";

export type Demo = {
  readonly name: string;
  readonly view: View;
  readonly layers: readonly LayerDescriptor[];
  readonly onTerrainClick?: (event: PickEvent) => void;
};
