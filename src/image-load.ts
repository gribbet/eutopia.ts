import type { ImageSource } from "./model";

type WorkerRequest = ["load", number, string] | ["cancel", number];
type WorkerResponse = { id: number; image?: ImageData };

let nextId = 0;
const pending = new Map<number, (image?: ImageData) => void>();

export const loadImage = async (
  source: ImageSource,
  signal?: AbortSignal,
): Promise<ImageData> => {
  signal?.throwIfAborted();
  if (typeof source !== "string") return source;

  const id = nextId++;
  const worker = getWorker();
  const { promise, resolve, reject } = Promise.withResolvers<ImageData>();
  pending.set(id, image => {
    if (image) resolve(image);
    else reject(new Error(`Failed to load image: ${source}`));
  });

  const onAbort = () => {
    pending.delete(id);
    worker.postMessage(["cancel", id] satisfies WorkerRequest);
    reject(abortError(signal));
  };
  signal?.addEventListener("abort", onAbort, { once: true });
  worker.postMessage(["load", id, source] satisfies WorkerRequest);

  try {
    return await promise;
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
};

const abortError = (signal?: AbortSignal) =>
  signal?.reason instanceof Error
    ? signal.reason
    : new DOMException("Aborted", "AbortError");

let worker: Worker | undefined;
const getWorker = () => {
  if (worker) return worker;
  worker = new Worker(
    URL.createObjectURL(
      new Blob([`(${workerMain.toString()})()`], { type: "text/javascript" }),
    ),
  );
  worker.addEventListener(
    "message",
    ({ data: { id, image } }: MessageEvent<WorkerResponse>) => {
      const complete = pending.get(id);
      if (!complete) return;
      pending.delete(id);
      complete(image);
    },
  );
  return worker;
};

const workerMain = () => {
  const controllers = new Map<number, AbortController>();

  const canvas = new OffscreenCanvas(1, 1);
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("No 2D context");

  const decode = (bitmap: ImageBitmap) => {
    try {
      const { width, height } = bitmap;
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      context.globalCompositeOperation = "copy";
      context.drawImage(bitmap, 0, 0);
      return context.getImageData(0, 0, width, height);
    } finally {
      bitmap.close();
    }
  };

  let active = 0;
  const queue: (() => void)[] = [];
  const acquire = async (run: () => Promise<void>) => {
    if (active >= 8) await new Promise<void>(_ => queue.push(_));
    else active++;
    try {
      await run();
    } finally {
      const next = queue.shift();
      if (next) next();
      else active--;
    }
  };

  const load = async (id: number, url: string, controller: AbortController) => {
    const { signal } = controller;
    try {
      await acquire(async () => {
        signal.throwIfAborted();
        const response = await fetch(url, { mode: "cors", signal });
        if (!response.ok) throw new Error();
        const blob = await response.blob();
        signal.throwIfAborted();
        const bitmap = await createImageBitmap(blob, {
          colorSpaceConversion: "none",
          premultiplyAlpha: "none",
        });
        if (signal.aborted) {
          bitmap.close();
          return;
        }
        const image = decode(bitmap);
        // @ts-expect-error Worker transfer-list overload is absent from the DOM types.
        postMessage({ id, image }, [image.data.buffer]);
      });
    } catch {
      if (!signal.aborted) postMessage({ id });
    } finally {
      controllers.delete(id);
    }
  };

  addEventListener("message", ({ data }: MessageEvent<WorkerRequest>) => {
    const [action, id] = data;
    if (action === "cancel") {
      controllers.get(id)?.abort();
      controllers.delete(id);
      return;
    }

    const [, , url] = data;
    const controller = new AbortController();
    controllers.set(id, controller);
    void load(id, url, controller);
  });
};
