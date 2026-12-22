import {
  $,
  fill,
  line,
  lngLatDistance,
  map,
  object,
  signal,
  text,
  vec4Transition,
} from "eutopia.ts";
import type {
  Mesh,
  Vertex as MeshVertex,
  PickEvent,
  Signal,
  Vec2,
  Vec3,
  Vec4,
} from "eutopia.ts";

import { coral, cyan, outline, palette, periwinkle, violet } from "../colors";
import type { Demo } from "./model";

export const createGlobeDemo = (time: Signal<Date>): Demo => {
  const itemCount = 100;
  const shapes = "■ ◆ ● ▰ ⬢".split(" ");
  const randomShape = () =>
    shapes[Math.floor(Math.random() * shapes.length)] ?? "■";
  const randomTextColor = () =>
    palette[Math.floor(Math.random() * palette.length)] ?? cyan;

  const [items, setItems] = signal(
    Array.from({ length: itemCount }, () => {
      const longitude = Math.random() * 360 - 180;
      const latitude = (Math.asin(Math.random() * 2 - 1) * 180) / Math.PI;
      return {
        id: Math.random().toString(),
        position: [longitude, latitude, 20000] as Vec3,
        shape: randomShape(),
        color: randomTextColor(),
        test: false,
      };
    }),
  );

  const appendItem = (position: Vec3) => {
    const id = Math.random().toString();
    setItems([
      ...items(),
      {
        id,
        position,
        shape: randomShape(),
        color: randomTextColor(),
        test: false,
      },
    ]);
    setTimeout(() => {
      setItems(items().filter(_ => _.id !== id));
    }, 50000);
  };

  const cubeMesh = createCubeMesh();
  const trailImage = new URL("../trail.png", import.meta.url).href;
  const trailCount = 10;
  const trailPointCount = 100;
  const trailSpeed = 0.00000012;
  const trailCycle = Math.PI * 1.2;

  const animatedTrails = Array.from({ length: trailCount }, (_, trailIndex) => {
    const seed = trailIndex * 10;
    const centerLongitude = seededRandom(seed + 1) * 360 - 180;
    const centerLatitude = seededRandom(seed + 2) * 60 - 30;
    const radiusLongitude = 20 + seededRandom(seed + 3) * 30;
    const radiusLatitude = 10 + seededRandom(seed + 4) * 17;
    const rotation = seededRandom(seed + 5) * Math.PI * 2;
    const baseAltitude = 180000 + seededRandom(seed + 6) * 240000;
    const altitudeVariation = 40000 + seededRandom(seed + 7) * 60000;
    let length = 0;
    let prev: Vec3 | undefined;
    const vertices = Array.from(
      { length: trailPointCount },
      (_, pointIndex) => {
        const t = pointIndex / (trailPointCount - 1);
        const angle = t * Math.PI * 2;
        const x = Math.cos(angle) * radiusLongitude;
        const y = Math.sin(angle) * radiusLatitude;
        const longitude =
          centerLongitude + x * Math.cos(rotation) - y * Math.sin(rotation);
        const latitude =
          centerLatitude + x * Math.sin(rotation) + y * Math.cos(rotation);
        const altitude =
          baseAltitude + Math.sin(angle + rotation) * altitudeVariation;
        const position: Vec3 = [longitude, latitude, altitude];
        if (prev) length += lngLatDistance(prev, position);
        prev = position;
        return position;
      },
    );
    return {
      vertices,
      width: 100000,
      maxWidthPixels: 10,
      image: trailImage,
      imageSize: length,
      imageOffset: $(
        () =>
          -(
            (time().getTime() * trailSpeed) / trailCycle +
            trailIndex / trailCount
          ),
      ),
    };
  });

  const textEntries = map(
    items,
    item => {
      const targetColor = $((): Vec4 => (item().test ? coral : item().color));
      const position = $(() => item().position);
      const color = vec4Transition(targetColor);
      const [dragging, setDragging] = signal(false);
      const cursor = $(() => (dragging() ? "grabbing" : "grab"));
      const updatePosition = (nextPosition: Vec3) => {
        const { id } = item();
        setItems(
          items().map(entry =>
            entry.id === id ? { ...entry, position: nextPosition } : entry,
          ),
        );
      };

      return {
        text: item().shape,
        position,
        size: 10000,
        font: "system-ui, sans-serif",
        fontSize: 48,
        color,
        outline,
        minScale: 0.5,
        maxScale: 1.0,
        cursor,
        onClick: () => {
          const { id, test } = item();
          setItems(
            items().map(entry =>
              entry.id === id ? { ...entry, test: !test } : entry,
            ),
          );
        },
        onDragStart: () => setDragging(true),
        onDrag: (event: PickEvent) => updatePosition(event.position),
        onDragEnd: () => setDragging(false),
      };
    },
    _ => _.id,
  );

  const cubeCount = 10;
  const cubeInstances = Array.from({ length: cubeCount }, (_, i) => {
    const longitude = ((i * 137.508) % 360) - 180;
    const latitude =
      (Math.asin(2 * ((i + 0.5) / cubeCount) - 1) * 180) / Math.PI;
    const [axisX, axisY, axisZ] = [
      Math.sin(i * 2.4),
      Math.cos(i * 1.7),
      Math.sin(i * 0.9 + 1),
    ];
    const axisLength = Math.hypot(axisX, axisY, axisZ);
    const orientation = $<Vec4>(() => {
      const angle = time().getTime() * 0.0000005 + i * 0.37;
      const halfAngle = angle / 2;
      const sine = Math.sin(halfAngle) / axisLength;
      return [axisX * sine, axisY * sine, axisZ * sine, Math.cos(halfAngle)];
    });
    return {
      position: [longitude, latitude, 100000] as Vec3,
      scale: 10000,
      minScalePixels: 12,
      maxScalePixels: 48,
      orientation,
      outline,
    };
  });

  const auroraSegments = 64;
  const auroraIndices = Array.from({ length: auroraSegments }, (_, i) => {
    const start = i * 2;
    return [start, start + 1, start + 2, start + 1, start + 3, start + 2];
  }).flat();
  const auroraVertices = $(() => {
    const phase = time().getTime() * 0.00000004;
    return Array.from({ length: auroraSegments + 1 }, (_, i) => {
      const t = i / auroraSegments;
      const longitude = -165 + t * 330;
      const wave =
        Math.sin(t * Math.PI * 2 + phase) * 8 +
        Math.sin(t * Math.PI * 6 - phase * 1.3) * 3;
      const centerLatitude = 65 + wave;
      const width = 3 + Math.sin(t * Math.PI) * 5;
      const opacity = Math.sin(t * Math.PI) * 0.55;
      const altitude = 280000 + Math.sin(t * Math.PI * 4 + phase) * 40000;
      return [
        {
          position: [longitude, centerLatitude - width, altitude] as Vec3,
          color: [0.15, 0.85, 1.0, opacity * 0.35] as Vec4,
        },
        {
          position: [longitude, centerLatitude + width, altitude] as Vec3,
          color: [0.7, 0.3, 1.0, opacity] as Vec4,
        },
      ];
    }).flat();
  });

  const layers = [
    text({ entries: textEntries, polygonOffset: -1000 }),
    line({ lines: animatedTrails }),
    object({
      mesh: cubeMesh,
      instances: cubeInstances,
    }),
    fill({
      vertices: auroraVertices,
      indices: auroraIndices,
      depthWrite: false,
      cullMode: "none",
    }),
  ];

  return {
    name: "Globe",
    view: {
      center: [-98.5, 39.8, 0],
      distance: 12000000,
      orientation: [0, 0, 0],
      fieldOfView: 45,
    },
    layers,
    onTerrainClick: ({ position }) => appendItem(position),
  };
};

const seededRandom = (seed: number) => {
  const random = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
  return random - Math.floor(random);
};

const createCubeMesh = (): Mesh => {
  const faces: {
    corners: [number, number, number][];
    normal: [number, number, number];
    color: Vec4;
  }[] = [
    {
      corners: [
        [1, -1, 1],
        [1, -1, -1],
        [1, 1, -1],
        [1, 1, 1],
      ],
      normal: [1, 0, 0],
      color: cyan,
    },
    {
      corners: [
        [-1, -1, -1],
        [-1, -1, 1],
        [-1, 1, 1],
        [-1, 1, -1],
      ],
      normal: [-1, 0, 0],
      color: [0.25, 0.55, 0.9, 1],
    },
    {
      corners: [
        [-1, 1, 1],
        [1, 1, 1],
        [1, 1, -1],
        [-1, 1, -1],
      ],
      normal: [0, 1, 0],
      color: violet,
    },
    {
      corners: [
        [-1, -1, -1],
        [1, -1, -1],
        [1, -1, 1],
        [-1, -1, 1],
      ],
      normal: [0, -1, 0],
      color: [0.52, 0.38, 0.85, 1],
    },
    {
      corners: [
        [-1, -1, 1],
        [1, -1, 1],
        [1, 1, 1],
        [-1, 1, 1],
      ],
      normal: [0, 0, 1],
      color: periwinkle,
    },
    {
      corners: [
        [1, -1, -1],
        [-1, -1, -1],
        [-1, 1, -1],
        [1, 1, -1],
      ],
      normal: [0, 0, -1],
      color: [0.55, 0.9, 1.0, 1],
    },
  ];

  const vertices: MeshVertex[] = [];
  const indices: Vec3[] = [];
  const faceUvs: Vec2[] = [
    [0, 1],
    [1, 1],
    [1, 0],
    [0, 0],
  ];

  faces.forEach((face, i) => {
    face.corners.forEach((corner, i) => {
      vertices.push({
        position: corner,
        color: face.color,
        uv: faceUvs[i],
        normal: face.normal,
      });
    });
    const base = i * 4;
    indices.push([base, base + 1, base + 2], [base, base + 2, base + 3]);
  });

  return { vertices, indices };
};
