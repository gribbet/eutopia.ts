import { $, defer, resolve, signal } from "signaloits";
import type { Properties } from "signaloits";

import type { Vec3, Vec4 } from "./model";

export type PickEvent = {
  id: number;
  position: Vec3;
  x: number;
  y: number;
};

export type PickHandlers = {
  pickable?: boolean;
  outline?: Vec4;
  cursor?: string;
  onMouseDown?: (event: PickEvent) => void;
  onMouseEnter?: (event: PickEvent) => void;
  onMouseLeave?: (event: PickEvent) => void;
  onMouseMove?: (event: PickEvent) => void;
  onMouseUp?: (event: PickEvent) => void;
  onClick?: (event: PickEvent) => void;
  onRightClick?: (event: PickEvent) => void;
  onDragStart?: (event: PickEvent) => void;
  onDrag?: (event: PickEvent) => void;
  onDragEnd?: (event: PickEvent) => void;
  onDragFlat?: (event: PickEvent) => void;
};

export type PickEventType = Exclude<
  keyof PickHandlers,
  "pickable" | "outline" | "cursor"
>;

export type PickRegistry = ReturnType<typeof createPickRegistry>;

export const createPickRegistry = () => {
  let nextId = 1;
  const handlers = new Map<number, Properties<PickHandlers>>();
  const [hoveredId, setHoveredId] = signal(0);
  const [draggingId, setDraggingId] = signal(0);

  const dispatchOne = (
    type: PickEventType,
    event: PickEvent,
    targetId = event.id,
  ) => {
    const callback = resolve(handlers.get(targetId)?.[type]);
    if (type === "onDragStart") setDraggingId(targetId);
    else if (type === "onDragEnd") setDraggingId(0);
    if (!callback) return;
    callback(targetId === event.id ? event : { ...event, id: targetId });
  };

  const createDispatch =
    <K extends PickEventType>(type: K) =>
    (event: PickEvent, targetId?: number) =>
      dispatchOne(type, event, targetId);

  type PickDispatch = {
    [K in PickEventType]: (event: PickEvent, targetId?: number) => void;
  };
  const dispatch: PickDispatch = {
    onMouseDown: createDispatch("onMouseDown"),
    onMouseEnter: createDispatch("onMouseEnter"),
    onMouseLeave: createDispatch("onMouseLeave"),
    onMouseMove: createDispatch("onMouseMove"),
    onMouseUp: createDispatch("onMouseUp"),
    onClick: createDispatch("onClick"),
    onRightClick: createDispatch("onRightClick"),
    onDragStart: createDispatch("onDragStart"),
    onDrag: createDispatch("onDrag"),
    onDragEnd: createDispatch("onDragEnd"),
    onDragFlat: createDispatch("onDragFlat"),
  };

  const eventTypes = Object.keys(dispatch) as PickEventType[];

  const isPickable = (entry: Properties<PickHandlers>) =>
    resolve(entry.pickable) ??
    (resolve(entry.cursor) !== undefined ||
      eventTypes.some(_ => resolve(entry[_]) !== undefined));

  const allocate = (entry: Properties<PickHandlers>) => {
    if (nextId > 0xfffffffe) throw new Error("Pick ID space exhausted");
    const id = nextId++;
    handlers.set(id, entry);
    defer(() => {
      handlers.delete(id);
      setHoveredId(hovered => (hovered === id ? 0 : hovered));
    });
    return $(() => (isPickable(entry) && draggingId() !== id ? id : 0));
  };

  const hasHandler = (id: number, type: PickEventType) =>
    resolve(handlers.get(id)?.[type]) !== undefined;

  const cursor = $(() =>
    resolve(handlers.get(draggingId() || hoveredId())?.cursor),
  );

  return {
    allocate,
    hasHandler,
    hoveredId,
    setHoveredId,
    cursor,
    ...dispatch,
  };
};
