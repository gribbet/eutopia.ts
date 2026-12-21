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
    if (!result?.id) return;
    const { position } = result;

    const current = view();
    const { center, distance, orientation, fieldOfView } = current;
    const [yaw, pitch] = orientation;
    const [x, y, z] = enuFromPosition(center, position);
    const fieldScale =
      Math.tan(Math.PI / 8) / Math.tan(degreesToRadians(fieldOfView) / 2);
    const zCam =
      z * Math.cos(pitch) -
      (x * Math.sin(yaw) + y * Math.cos(yaw)) * Math.sin(pitch);

    setView({
      ...current,
      center: position,
      distance: distance - zCam / fieldScale,
    });
  };

  const pickZoomTarget = async (xy: Vec2) => {
    const result = await pick(xy);
    if (result?.id && zoomTarget) zoomTarget = result.position;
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

    const current: Vec2 = [clientX, clientY];
    pointers.set(pointerId, current);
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
      if (other)
        setView(
          pinch(
            view(),
            previous,
            current,
            other,
            element.getBoundingClientRect(),
          ),
        );
    }
  };

  const onPointerUp = ({ pointerId }: PointerEvent) => {
    pointers.delete(pointerId);
    zoomTarget = undefined;
  };

  const onWheel = (event: WheelEvent) => {
    if (world.isDragging()) return;
    event.preventDefault();
    resetZoomTarget();

    const { clientX, clientY, deltaY } = event;
    const current = view();
    if (!zoomTarget) {
      const rect = element.getBoundingClientRect();
      zoomTarget = flatTarget(current, [clientX, clientY], rect);
      void pickZoomTarget([clientX - rect.left, clientY - rect.top]);
    }

    setView(zoomAt(current, zoomTarget, Math.exp(deltaY * 0.001)));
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
  element.addEventListener("gesturestart", preventDefault, {
    passive: false,
    signal,
  });
  element.addEventListener("gesturechange", preventDefault, {
    passive: false,
    signal,
  });
  element.addEventListener("contextmenu", preventDefault, { signal });

  defer(() => {
    abortController.abort();
    element.style.touchAction = "";
  });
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
  rect: DOMRect,
): View => {
  const mid: Vec2 = [(currX + otherX) / 2, (currY + otherY) / 2];
  const prevDist = Math.hypot(prevX - otherX, prevY - otherY);
  const currDist = Math.hypot(currX - otherX, currY - otherY);
  const next =
    prevDist > 1 && currDist > 1
      ? zoomAt(current, flatTarget(current, mid, rect), prevDist / currDist)
      : current;

  const deltaAngle = wrapRadDelta(
    Math.atan2(currY - otherY, currX - otherX) -
      Math.atan2(prevY - otherY, prevX - otherX),
  );
  const deltaPitch = ((currY - prevY) / 2) * 0.01;
  const [yaw, pitch, roll] = next.orientation;
  return {
    ...next,
    orientation: [yaw + deltaAngle, clampPitch(pitch + deltaPitch), roll],
  };
};

const clampPitch = (pitch: number) =>
  Math.max(-Math.PI / 2, Math.min(0, pitch));

const flatTarget = (
  view: View,
  [clientX, clientY]: Vec2,
  { left, top, width, height }: DOMRect,
): Vec3 => {
  const [, , altitude] = view.center;
  return (
    pickFlat(clientX - left, clientY - top, altitude, view, [width, height]) ??
    view.center
  );
};

const otherPointer = (pointers: Map<number, Vec2>, excludeId: number) => {
  for (const [id, position] of pointers) if (id !== excludeId) return position;
};
