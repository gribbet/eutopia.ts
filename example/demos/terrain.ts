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
    name: "ZOROASTER TEMPLE",
    elevation: "2,171 m",
    position: [-112.04524, 36.11881, 2032],
  },
  {
    name: "BRAHMA TEMPLE",
    elevation: "2,302 m",
    position: [-112.0387, 36.13046, 2245],
  },
  {
    name: "COLORADO RIVER",
    elevation: "735 m",
    position: [-112.0892, 36.1009, 785],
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
      fontSize: 48,
      color: cyan,
      outline,
      minScale: 0,
      maxScale: 0.5,
    };
  });

  const layers = [
    line({ lines: stems }),
    text({ entries: labels, polygonOffset: -1000 }),
  ];

  return {
    name: "Terrain",
    view: {
      center: [-112.064, 36.116, 1500],
      distance: 10500,
      orientation: [0.45, -1.05, 0],
      fieldOfView: 45,
    },
    layers,
  };
};
