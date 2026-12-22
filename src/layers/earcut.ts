import type { Vec3 } from "../model";

export const earcut = (
  vertices: readonly Vec3[],
  holes: readonly (readonly Vec3[])[] = [],
): number[] => {
  let ring = toRing(vertices);
  if (area(ring) < 0) ring.reverse();

  let offset = vertices.length;
  holes
    .map(hole => {
      const holeRing = toRing(hole, offset);
      offset += hole.length;
      return holeRing;
    })
    .filter(_ => _.length > 0)
    .toSorted((a, b) => maxX(b) - maxX(a))
    .forEach(holeRing => {
      if (area(holeRing) > 0) holeRing.reverse();
      ring = bridgeHole(ring, holeRing);
    });

  const out: number[] = [];
  let guard = ring.length * ring.length;

  while (ring.length > 3 && guard--) {
    const ear = findEar(ring);
    if (ear < 0) break;
    const prev = ring[(ear + ring.length - 1) % ring.length];
    const curr = ring[ear];
    const next = ring[(ear + 1) % ring.length];
    if (prev && curr && next) out.push(prev.index, curr.index, next.index);
    ring.splice(ear, 1);
  }

  if (ring.length === 3) out.push(...ring.map(_ => _.index));
  return out;
};

type RingVertex = {
  readonly index: number;
  readonly x: number;
  readonly y: number;
};

const toRing = (points: readonly Vec3[], offset = 0): RingVertex[] =>
  points.map(([x, y], i) => ({ index: offset + i, x, y }));

const maxX = (ring: readonly RingVertex[]) => Math.max(...ring.map(_ => _.x));

const area = (ring: readonly RingVertex[]) =>
  ring.reduce((sum, a, i) => {
    const b = ring[(i + 1) % ring.length];
    return b ? sum + a.x * b.y - b.x * a.y : sum;
  }, 0);

const cross = (a: RingVertex, b: RingVertex, c: RingVertex) =>
  (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);

const inside = (a: RingVertex, b: RingVertex, c: RingVertex, p: RingVertex) =>
  cross(a, b, p) >= 0 && cross(b, c, p) >= 0 && cross(c, a, p) >= 0;

const findBridgeIndex = (
  outer: readonly RingVertex[],
  { x: hx, y: hy }: RingVertex,
) => {
  let bridgeIndex = -1;
  let minX = Infinity;

  outer.forEach((a, i) => {
    const nextIndex = (i + 1) % outer.length;
    const b = outer[nextIndex];
    if (!b) return;
    if ((a.y <= hy && hy <= b.y) || (b.y <= hy && hy <= a.y)) {
      const ix =
        a.y === b.y
          ? Math.max(a.x, b.x)
          : a.x + ((hy - a.y) * (b.x - a.x)) / (b.y - a.y);
      if (ix >= hx && ix < minX) {
        minX = ix;
        bridgeIndex = a.x > b.x ? i : nextIndex;
      }
    }
  });

  if (bridgeIndex >= 0) return bridgeIndex;

  let nearest = 0;
  let minDist = Infinity;
  outer.forEach(({ x, y }, i) => {
    const dist = (x - hx) ** 2 + (y - hy) ** 2;
    if (dist < minDist) {
      minDist = dist;
      nearest = i;
    }
  });
  return nearest;
};

const bridgeHole = (
  outer: readonly RingVertex[],
  hole: readonly RingVertex[],
): RingVertex[] => {
  const [first] = hole;
  if (!first || outer.length === 0) return [...outer];

  let holeIndex = 0;
  let holeVertex = first;
  hole.forEach((vertex, i) => {
    if (vertex.x > holeVertex.x) {
      holeIndex = i;
      holeVertex = vertex;
    }
  });

  const bridgeIndex = findBridgeIndex(outer, holeVertex);
  const bridgeVertex = outer[bridgeIndex];
  if (!bridgeVertex) return [...outer];

  return [
    ...outer.slice(0, bridgeIndex + 1),
    ...hole.slice(holeIndex),
    ...hole.slice(0, holeIndex),
    holeVertex,
    bridgeVertex,
    ...outer.slice(bridgeIndex + 1),
  ];
};

const findEar = (ring: readonly RingVertex[]) =>
  ring.findIndex((curr, i) => {
    const prev = ring[(i + ring.length - 1) % ring.length];
    const next = ring[(i + 1) % ring.length];
    if (!prev || !next || cross(prev, curr, next) <= 0) return false;
    return !ring.some(
      q =>
        q !== prev && q !== curr && q !== next && inside(prev, curr, next, q),
    );
  });
