import { defer, effect, resolve, signal as createSignal } from "signaloits";
import type { MaybeSignal } from "signaloits";

import { pickFlat } from "./math";
import type { Vec2, View } from "./model";
import type { PickEvent, PickRegistry } from "./pick-registry";
import type { PickResult } from "./picker";

type Gesture = {
  targetId: number;
  start: Vec2;
  button: number;
  dragging: boolean;
  draggable: boolean;
  flatAltitude?: number;
};

export const createMouse = ({
  element,
  pickRegistry,
  pick,
  view,
}: {
  element: HTMLElement;
  pickRegistry: PickRegistry;
  pick: (xy: Vec2) => Promise<PickResult>;
  view: MaybeSignal<View>;
}) => {
  const [isDragging, setIsDragging] = createSignal(false);
  const abortController = new AbortController();
  const { signal } = abortController;

  let gesture: Gesture | undefined;
  let gestureScope = {};
  let pendingMove: Vec2 | undefined;
  let moveScope = {};

  effect(() => {
    element.style.cursor = pickRegistry.cursor() ?? "";
  });

  const updateHover = (picked: PickEvent) => {
    const { id } = picked;
    const current = pickRegistry.hoveredId();
    if (id === current) return;
    if (current) pickRegistry.onMouseLeave(picked, current);
    pickRegistry.setHoveredId(id);
    if (id) pickRegistry.onMouseEnter(picked, id);
  };

  const pointerPosition = ({ clientX, clientY }: PointerEvent): Vec2 => {
    const { left, top } = element.getBoundingClientRect();
    return [clientX - left, clientY - top];
  };

  const readPickEvent = async ([x, y]: Vec2): Promise<PickEvent> => ({
    ...(await pick([x, y])),
    x,
    y,
  });

  const drag = (current: Gesture, picked: PickEvent) => {
    const { targetId, flatAltitude } = current;
    if (!current.dragging) {
      if (!hasMoved(current, picked)) return;
      current.dragging = true;
      pickRegistry.onDragStart(picked, targetId);
    }
    pickRegistry.onDrag(picked, targetId);

    if (flatAltitude === undefined) return;
    const { x, y } = picked;
    const { width, height } = element.getBoundingClientRect();
    const position = pickFlat(x, y, flatAltitude, resolve(view), [
      width,
      height,
    ]);
    if (position) pickRegistry.onDragFlat({ ...picked, position }, targetId);
  };

  const cancelMove = () => {
    pendingMove = undefined;
    moveScope = {};
  };

  const endGesture = () => {
    const previous = gesture;
    gesture = undefined;
    gestureScope = {};
    cancelMove();
    setIsDragging(false);
    return previous;
  };

  const handleMove = async (xy: Vec2) => {
    const scope = moveScope;
    const picked = await readPickEvent(xy);
    if (scope !== moveScope) return;

    if (gesture?.draggable) {
      if (gesture.dragging) updateHover(picked);
      drag(gesture, picked);
      return;
    }
    updateHover(picked);
    if (picked.id) pickRegistry.onMouseMove(picked);
  };

  const update = () => {
    if (!pendingMove) return;
    const xy = pendingMove;
    pendingMove = undefined;
    void handleMove(xy);
  };

  const onPointerMove = (event: PointerEvent) => {
    if (!event.isPrimary) return;
    pendingMove = pointerPosition(event);
  };

  const onPointerDown = async (event: PointerEvent) => {
    const { isPrimary, pointerId, button } = event;
    if (!isPrimary) return;
    const start = pointerPosition(event);
    try {
      element.setPointerCapture(pointerId);
    } catch {
      // Ignore synthetic or inactive pointer events.
    }
    const scope = (gestureScope = {});
    setIsDragging(true);
    const picked = await readPickEvent(start);
    if (scope !== gestureScope) return;
    updateHover(picked);
    const { id, position } = picked;
    if (!id) {
      endGesture();
      return;
    }

    const hasFlatDrag = pickRegistry.hasHandler(id, "onDragFlat");
    const draggable =
      button === 0 &&
      (hasFlatDrag ||
        pickRegistry.hasHandler(id, "onDrag") ||
        pickRegistry.hasHandler(id, "onDragStart"));
    const [, , altitude] = position;
    gesture = {
      targetId: id,
      start,
      button,
      dragging: false,
      draggable,
      flatAltitude: hasFlatDrag ? altitude : undefined,
    };
    setIsDragging(draggable);
    pickRegistry.onMouseDown(picked);
  };

  const onPointerUp = async (event: PointerEvent, cancelled = false) => {
    if (!event.isPrimary) return;
    const picked = await readPickEvent(pointerPosition(event));
    if (signal.aborted) return;
    const ended = endGesture();
    if (!cancelled && picked.id) pickRegistry.onMouseUp(picked);
    if (!ended) return;

    const { targetId, dragging, draggable, button } = ended;
    if (dragging) pickRegistry.onDragEnd(picked, targetId);
    else if (!cancelled && !hasMoved(ended, picked) && picked.id === targetId) {
      if (button === 0) pickRegistry.onClick(picked, targetId);
      if (button === 2) pickRegistry.onRightClick(picked, targetId);
    }

    if (draggable) updateHover(picked);
  };

  const onPointerLeave = (event: PointerEvent) => {
    if (!event.isPrimary || gesture?.draggable) return;
    cancelMove();
    const [x, y] = pointerPosition(event);
    updateHover({ id: 0, position: [0, 0, 0], x, y });
  };

  element.addEventListener("pointerdown", _ => void onPointerDown(_), {
    signal,
  });
  element.addEventListener("pointermove", onPointerMove, { signal });
  element.addEventListener("pointerleave", onPointerLeave, { signal });
  element.addEventListener("pointerup", _ => void onPointerUp(_), { signal });
  element.addEventListener("pointercancel", _ => void onPointerUp(_, true), {
    signal,
  });
  element.addEventListener("contextmenu", _ => _.preventDefault(), { signal });

  defer(() => {
    abortController.abort();
    endGesture();
    pickRegistry.setHoveredId(0);
    element.style.cursor = "";
  });

  return { isDragging, update };
};

const hasMoved = ({ start: [startX, startY] }: Gesture, { x, y }: PickEvent) =>
  (x - startX) ** 2 + (y - startY) ** 2 > 3 ** 2;
