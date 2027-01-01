import { line, move, text } from "eutopia.ts";
import type { Line, Vec3, Vec4 } from "eutopia.ts";

import { outline, violet, white } from "../colors";
import type { Demo } from "./model";

const origin: Vec3 = [-87.5346, 17.316, 0];
const marks = [0.001, 0.01, 0.1, 1, 10, 100, 1000];

export const createPrecisionDemo = (): Demo => {
  const lines: Line[] = [
    {
      vertices: createLogSpiral(origin, 0.0005, 1000, 18, 2160),
      width: 0,
      minWidthPixels: 2,
      maxWidthPixels: 2,
      color: violet,
      outline,
    },
    {
      vertices: [origin, move(origin, [1000, 0, 0])],
      width: 0,
      minWidthPixels: 1.5,
      maxWidthPixels: 1.5,
      color: white,
      outline,
    },
    ...createAxisTick(origin, 0, 0.0006, white),
    ...marks.flatMap(radius =>
      createAxisTick(origin, radius, radius * 0.14, white),
    ),
  ];

  const scaleLabels = marks.map(radius => ({
    text: formatDistance(radius),
    position: move(origin, [radius, radius * 0.32, 0]),
    size: radius * 0.16,
    font: "system-ui, sans-serif",
    fontSize: 16,
    color: white,
    outline,
    minScale: 0,
    maxScale: 1,
  }));

  const layers = [
    line({ lines, polygonOffset: -1000 }),
    text({ entries: scaleLabels, polygonOffset: -2000 }),
  ];

  return {
    name: "Precision",
    view: {
      center: origin,
      distance: 350,
      orientation: [0.25, -0.35, 0],
      fieldOfView: 45,
    },
    layers,
  };
};

const formatDistance = (meters: number) => {
  if (meters >= 1000) return `${meters / 1000} km`;
  if (meters >= 1) return `${meters} m`;
  if (meters >= 0.01) return `${Math.round(meters * 100)} cm`;
  return `${Math.round(meters * 1000)} mm`;
};

const createLogSpiral = (
  center: Vec3,
  minRadius: number,
  maxRadius: number,
  turns: number,
  segments: number,
): Vec3[] => {
  const ratio = maxRadius / minRadius;
  return Array.from({ length: segments + 1 }, (_, i) => {
    const t = i / segments;
    const angle = t * turns * Math.PI * 2;
    const radius = minRadius * ratio ** t;
    return move(center, [
      Math.cos(angle) * radius,
      Math.sin(angle) * radius,
      0,
    ]);
  });
};

const createAxisTick = (
  center: Vec3,
  x: number,
  halfLength: number,
  color: Vec4,
): Line[] => [
  {
    vertices: [
      move(center, [x, -halfLength, 0]),
      move(center, [x, halfLength, 0]),
    ],
    width: 0,
    minWidthPixels: 1.5,
    maxWidthPixels: 1.5,
    color,
    outline,
  },
];
