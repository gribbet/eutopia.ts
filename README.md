# eutopia.ts

[Live demo](https://gribbet.github.io/eutopia.ts/)

A TypeScript WebGPU library for rendering interactive worlds.

![](example.png)

## Why eutopia.ts?

- **Native WebGPU**: Built directly on WebGPU with compute shaders for terrain LOD and elevation sampling.
- **Planetary precision**: Fixed-point horizontal coordinates give sub-2 cm resolution at the equator without `f32` jitter.
- **Reactive scene graph**: Compose layers declaratively with fine-grained signals via [Signaloits](https://github.com/gribbet/signaloits).
- **Minimal footprint**: Small, modular API with built-in view controls, picking, and transitions.

## Installation

```sh
npm install eutopia.ts signaloits
```

## Layers

| Layer        | Description                                                |
| ------------ | ---------------------------------------------------------- |
| `atmosphere` | Physically based sky and sun lighting                      |
| `terrain`    | GPU LOD terrain from imagery and elevation tile URLs       |
| `line`       | Geodesic/3D lines with world-space width and pixel clamps  |
| `fill`       | Indexed triangle meshes with per-vertex colors or textures |
| `polygon`    | Triangulated polygons with exterior rings and holes        |
| `billboard`  | Camera-facing quads/sprites                                |
| `text`       | Crisp screen-space labels                                  |
| `object`     | Instanced 3D meshes                                        |
| `container`  | Group and compose nested layers                            |

## Example

```ts
import {
  $,
  atmosphere,
  createControl,
  createDevice,
  createWorld,
  line,
  now,
  signal,
} from "eutopia.ts";
import type { Vec3, Vec4, View } from "eutopia.ts";

const element = document.createElement("canvas");
Object.assign(element.style, {
  width: "100vw",
  height: "100vh",
  display: "block",
});
document.body.appendChild(element);

const device = await createDevice();

const [view, setView] = signal<View>({
  center: [-98.5795, 39.8283, 0],
  distance: 15_000_000,
  orientation: [0, 0, 0],
  fieldOfView: 45,
});

const color: Vec4 = [0.2, 0.8, 1, 0.65];
const grid = (position: (t: number) => Vec3) => ({
  vertices: Array.from({ length: 100 }, (_, i) => position(i / 99)),
  color,
  width: 40_000,
  minWidthPixels: 1,
  maxWidthPixels: 5,
});
const lines = [
  ...Array.from({ length: 11 }, (_, i) =>
    grid(t => [-180 + 360 * t, -75 + i * 15, 10_000]),
  ),
  ...Array.from({ length: 24 }, (_, i) =>
    grid(t => [-180 + i * 15, -80 + 160 * t, 10_000]),
  ),
];

const time = $(() => new Date(performance.timeOrigin + now() * 10000));

const world = createWorld({
  element,
  device,
  view,
  layers: [atmosphere({ time }), line({ lines })],
});

createControl({ element, world, view, setView });
```
