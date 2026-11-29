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

  let zoomTarget: Vec3 | undefined;
  const resetZoomTarget = debounce(() => {
    zoomTarget = undefined;
  }, 200);

  const recenter = async () => {
    const { width, height } = element.getBoundingClientRect();
    const result = await pick([width / 2, height / 2]);
    if (!result?.id) return;
    const { position } = result;

    const { center, distance, orientation, fieldOfView } = view();
    const [yaw, pitch] = orientation;
    const [x, y, z] = enuFromPosition(center, position);
    const fov = degreesToRadians(fieldOfView);
    const fieldScale = Math.tan(Math.PI / 8) / Math.tan(fov / 2);
    const zCam =
      z * Math.cos(pitch) -
      (x * Math.sin(yaw) + y * Math.cos(yaw)) * Math.sin(pitch);

    setView({
      orientation,
      center: position,
      distance: distance - zCam / fieldScale,
      fieldOfView,
    });
  };

  const pickZoomTarget = async (xy: Vec2) => {
    const result = await pick(xy);
    if (result?.id && zoomTarget) zoomTarget = result.position;
  };

  element.addEventListener(
    "pointerdown",
    () => {
      if (world.isDragging()) return;
      zoomTarget = undefined;
      void recenter();
    },
    { signal, capture: true },
  );

  element.addEventListener(
    "pointermove",
    ({ buttons, movementX, movementY }) => {
      if (world.isDragging()) return;
      zoomTarget = undefined;
      if (buttons === 0) return;
      const { center, distance, orientation, fieldOfView } = view();
      const [yaw, pitch, roll] = orientation;
      const [lon, lat, alt] = center;

      if (buttons === 1) {
        const { height } = element.getBoundingClientRect();
        if (height === 0) return;
        const metersPerPixel = (2 * distance * Math.tan(Math.PI / 8)) / height;

        const cos = Math.cos(-yaw);
        const sin = Math.sin(-yaw);
        const dx = cos * movementX - sin * movementY;
        const dy = sin * movementX + cos * movementY;

        const [movedLon, movedLat, movedAlt] = move(
          [lon, lat, alt],
          [-dx * metersPerPixel, dy * metersPerPixel, 0],
        );

        // Wrap longitude to [-180, 180] and clamp latitude to Mercator limits
        const wrappedLon = wrapDegDelta(movedLon);
        const newCenter = [wrappedLon, clampLat(movedLat), movedAlt] as const;

        setView({ center: newCenter, distance, orientation, fieldOfView });
      } else if (buttons === 2) {
        const newPitch = Math.max(
          -Math.PI / 2,
          Math.min(0, pitch + movementY * 0.01),
        );
        const newYaw = yaw - movementX * 0.01;
        setView({
          center,
          distance,
          orientation: [newYaw, newPitch, roll],
          fieldOfView,
        });
      }
    },
    { signal },
  );

  element.addEventListener(
    "wheel",
    event => {
      if (world.isDragging()) return;
      event.preventDefault();
      resetZoomTarget();

      const { clientX, clientY, deltaY } = event;
      const current = view();
      if (!zoomTarget) {
        const { left, top, width, height } = element.getBoundingClientRect();
        const x = clientX - left;
        const y = clientY - top;
        const { center } = current;
        const [, , centerAlt] = center;
        zoomTarget =
          pickFlat(x, y, centerAlt, current, [width, height]) ?? center;
        void pickZoomTarget([x, y]);
      }

      setView(zoomAt(current, zoomTarget, Math.exp(deltaY * 0.001)));
    },
    { passive: false, signal },
  );

  element.addEventListener("contextmenu", event => event.preventDefault(), {
    signal,
  });

  defer(() => abortController.abort());
};
