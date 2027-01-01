import { defer } from "signaloits";
import type { Signal } from "signaloits";

import { createLatest, debounce } from "./common";
import {
  clampLat,
  degreesToRadians,
  enuFromPosition,
  move,
  pickFlat,
  wrapDegDelta,
  wrapRadDelta,
  zoomAt,
} from "./math";
import type { Vec2, Vec3, View } from "./model";
import type { World } from "./world";

const minDistance = 0.01;

export const createControl = ({
  element,
  world,
  view,
  setView,
}: {
  element: HTMLElement;
  world: World;
  view: Signal<View>;
  setView: (_: View) => void;
}) => {
  const abortController = new AbortController();
  const { signal } = abortController;
  const pick = createLatest(world.pick);
  const pointers = new Map<number, Vec2>();
  element.style.touchAction = "none";

  let zoomTarget: Vec3 | undefined;
  const resetZoomTarget = debounce(() => {
    zoomTarget = undefined;
  }, 200);

  const recenter = async () => {
    const { width, height } = element.getBoundingClientRect();
    const result = await pick([width / 2, height / 2]);
    if (result?.id) setView(recenterAt(view(), result.position));
  };

  const pickZoomTarget = async (xy: Vec2) => {
    const result = await pick(xy);
    if (result?.id && zoomTarget) zoomTarget = result.position;
  };

  const getZoomTarget = (current: View, [clientX, clientY]: Vec2): Vec3 => {
    if (!zoomTarget) {
      const { left, top, width, height } = element.getBoundingClientRect();
      const x = clientX - left;
      const y = clientY - top;
      const [, , altitude] = current.center;
      zoomTarget =
        pickFlat(x, y, altitude, current, [width, height]) ?? current.center;
      void pickZoomTarget([x, y]);
    }
    return zoomTarget;
  };

  const onPointerDown = ({ pointerId, clientX, clientY }: PointerEvent) => {
    pointers.set(pointerId, [clientX, clientY]);
    if (world.isDragging()) return;
    zoomTarget = undefined;
    if (pointers.size === 1) void recenter();
  };

  const onPointerMove = ({
    pointerId,
    pointerType,
    buttons,
    clientX,
    clientY,
  }: PointerEvent) => {
    const previous = pointers.get(pointerId);
    if (!previous) return;
    if (pointerType === "mouse" && buttons === 0) {
      pointers.delete(pointerId);
      return;
    }

    const position: Vec2 = [clientX, clientY];
    pointers.set(pointerId, position);
    if (world.isDragging()) return;

    if (pointers.size === 1) {
      zoomTarget = undefined;
      const [prevX, prevY] = previous;
      const delta: Vec2 = [clientX - prevX, clientY - prevY];
      if (pointerType === "touch" || buttons === 1)
        setView(pan(view(), delta, element.getBoundingClientRect().height));
      else if (buttons === 2) setView(orbit(view(), delta));
    } else if (pointers.size === 2) {
      const other = otherPointer(pointers, pointerId);
      if (!other) return;
      const current = view();
      const target = getZoomTarget(current, midpoint(position, other));
      setView(pinch(current, previous, position, other, target));
    }
  };

  const onPointerUp = ({ pointerId }: PointerEvent) => {
    pointers.delete(pointerId);
    zoomTarget = undefined;
    if (pointers.size === 1 && !world.isDragging()) void recenter();
  };

  const onWheel = (event: WheelEvent) => {
    if (world.isDragging()) return;
    event.preventDefault();
    resetZoomTarget();

    const { clientX, clientY, deltaY } = event;
    const current = view();
    const target = getZoomTarget(current, [clientX, clientY]);
    const factor = clampZoomFactor(current.distance, Math.exp(deltaY * 0.001));
    setView(zoomAt(current, target, factor));
  };

  const preventDefault = (_: Event) => _.preventDefault();

  element.addEventListener("pointerdown", onPointerDown, {
    signal,
    capture: true,
  });
  element.addEventListener("pointermove", onPointerMove, { signal });
  element.addEventListener("pointerup", onPointerUp, { signal });
  element.addEventListener("pointercancel", onPointerUp, { signal });
  element.addEventListener("wheel", onWheel, { passive: false, signal });
  ["gesturestart", "gesturechange"].forEach(_ =>
    element.addEventListener(_, preventDefault, { passive: false, signal }),
  );

  defer(() => {
    abortController.abort();
    element.style.touchAction = "";
  });
};

const recenterAt = (current: View, position: Vec3): View => {
  const { center, distance, orientation, fieldOfView } = current;
  const [yaw, pitch] = orientation;
  const [x, y, z] = enuFromPosition(center, position);
  const fieldScale =
    Math.tan(Math.PI / 8) / Math.tan(degreesToRadians(fieldOfView) / 2);
  const zCam =
    z * Math.cos(pitch) +
    (y * Math.cos(yaw) - x * Math.sin(yaw)) * Math.sin(pitch);

  return {
    ...current,
    center: position,
    distance: Math.max(minDistance, distance - zCam / fieldScale),
  };
};

const pan = (current: View, [deltaX, deltaY]: Vec2, height: number): View => {
  if (height === 0) return current;
  const { center, distance, orientation } = current;
  const [yaw] = orientation;
  const metersPerPixel = (2 * distance * Math.tan(Math.PI / 8)) / height;
  const cos = Math.cos(-yaw);
  const sin = Math.sin(-yaw);
  const dx = cos * deltaX - sin * deltaY;
  const dy = sin * deltaX + cos * deltaY;
  const [longitude, latitude, altitude] = move(center, [
    -dx * metersPerPixel,
    dy * metersPerPixel,
    0,
  ]);

  return {
    ...current,
    center: [wrapDegDelta(longitude), clampLat(latitude), altitude],
  };
};

const orbit = (current: View, [deltaX, deltaY]: Vec2): View => {
  const [yaw, pitch, roll] = current.orientation;
  return {
    ...current,
    orientation: [yaw - deltaX * 0.01, clampPitch(pitch + deltaY * 0.01), roll],
  };
};

const pinch = (
  current: View,
  [prevX, prevY]: Vec2,
  [currX, currY]: Vec2,
  [otherX, otherY]: Vec2,
  target: Vec3,
): View => {
  const prevDx = prevX - otherX;
  const prevDy = prevY - otherY;
  const currDx = currX - otherX;
  const currDy = currY - otherY;
  const prevDist = Math.hypot(prevDx, prevDy);
  const currDist = Math.hypot(currDx, currDy);
  const next =
    prevDist > 1 && currDist > 1
      ? zoomAt(
          current,
          target,
          clampZoomFactor(current.distance, prevDist / currDist),
        )
      : current;

  const deltaAngle = wrapRadDelta(
    Math.atan2(currDy, currDx) - Math.atan2(prevDy, prevDx),
  );
  const deltaPitch = ((currY - prevY) / 2) * 0.01;
  const [yaw, pitch, roll] = next.orientation;
  return {
    ...next,
    orientation: [yaw + deltaAngle, clampPitch(pitch + deltaPitch), roll],
  };
};

const clampZoomFactor = (distance: number, factor: number) =>
  Math.max(minDistance / Math.max(distance, minDistance), factor);

const clampPitch = (pitch: number) =>
  Math.max(-Math.PI / 2, Math.min(0, pitch));

const midpoint = ([ax, ay]: Vec2, [bx, by]: Vec2): Vec2 => [
  (ax + bx) / 2,
  (ay + by) / 2,
];

const otherPointer = (pointers: Map<number, Vec2>, excludeId: number) => {
  for (const [id, position] of pointers) if (id !== excludeId) return position;
};
