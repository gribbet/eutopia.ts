import { line, text } from "eutopia.ts";
import type { Vec3 } from "eutopia.ts";

import { cyan, outline } from "../colors";
import type { Demo } from "./model";

type Landmark = {
  readonly name: string;
  readonly elevation: string;
  readonly position: Vec3;
};

const landmarks: readonly Landmark[] = [
  {
    name: "GRAND TETON",
    elevation: "4,199 m",
    position: [-110.8024, 43.74118, 4198],
  },
  {
    name: "MIDDLE TETON",
    elevation: "3,903 m",
    position: [-110.81124, 43.72989, 3903],
  },
  {
    name: "JENNY LAKE",
    elevation: "2,067 m",
    position: [-110.73, 43.758, 2069],
  },
];

export const createTerrainDemo = (): Demo => {
  const stems = landmarks.map(({ position }) => {
    const [lon, lat, elev] = position;
    return {
      vertices: [[lon, lat, elev] as Vec3, [lon, lat, elev + 320] as Vec3],
      width: 14,
      minWidthPixels: 1.5,
      maxWidthPixels: 3,
      color: cyan,
      outline,
    };
  });

  const labels = landmarks.map(({ name, elevation, position }) => {
    const [lon, lat, elev] = position;
    return {
      text: `${name} · ${elevation}`,
      position: [lon, lat, elev + 560] as Vec3,
      size: 240,
      font: "system-ui, sans-serif",
      fontSize: 24,
      color: cyan,
      outline,
      minScale: 0,
      maxScale: 1,
    };
  });

  const layers = [
    line({ lines: stems }),
    text({ entries: labels, polygonOffset: -1000 }),
  ];

  return {
    name: "Terrain",
    view: {
      center: [-110.7697, 43.7458, 3035],
      distance: 9057,
      orientation: [0.855, -1.571, 0],
      fieldOfView: 45,
    },
    layers,
  };
};
