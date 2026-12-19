import { limit } from "./common";

export type Data = ["load" | "cancel", string];

const acquire = limit(8);

const onMessage = async (event: MessageEvent) => {
  const [action, url] = event.data as Data;
  if (action !== "load") return;

  const abortController = new AbortController();
  const { signal } = abortController;
  addEventListener(
    "message",
    (event: MessageEvent) => {
      const [evAction, target] = event.data as Data;
      if (evAction === "cancel" && target === url) abortController.abort();
    },
    { signal },
  );
  await acquire(async () => {
    try {
      signal.throwIfAborted();
      const response = await fetch(url, { mode: "cors", signal });
      if (!response.ok) {
        postMessage({ url });
        return;
      }
      const blob = await response.blob();
      signal.throwIfAborted();
      const bitmap = await createImageBitmap(blob);
      const image = extractPixels(bitmap, signal);
      // @ts-expect-error Worker transfer-list overload is absent from the DOM types.
      postMessage({ url, image }, [image.data.buffer]);
    } catch {
      if (signal.aborted) return;
      postMessage({ url, image: undefined });
    } finally {
      abortController.abort();
    }
  });
};

addEventListener("message", event => void onMessage(event));

const canvas = new OffscreenCanvas(1, 1);
const context = canvas.getContext("2d", { willReadFrequently: true });

const extractPixels = (bitmap: ImageBitmap, signal: AbortSignal) => {
  const { width, height } = bitmap;
  try {
    signal.throwIfAborted();
    if (!context) throw new Error("No 2D context");
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    context.clearRect(0, 0, width, height);
    context.drawImage(bitmap, 0, 0);
    const { data } = context.getImageData(0, 0, width, height);
    return {
      type: "image" as const,
      data,
      size: [width, height] as [number, number],
    };
  } finally {
    bitmap.close();
  }
};
