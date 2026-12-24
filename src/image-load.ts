import type { ImageSource } from "./model";

type WorkerRequest = ["load", number, string] | ["cancel", number];
type WorkerResponse = { id: number; image?: ImageBitmap };

let nextId = 0;
const pending = new Map<number, (image?: ImageBitmap) => void>();

export const loadImage = async (
  source: ImageSource,
  signal?: AbortSignal,
): Promise<ImageBitmap> => {
  signal?.throwIfAborted();
  if (typeof source === "string") return fetchImage(source, signal);
  const bitmap = await createImageBitmap(source, {
    colorSpaceConversion: "none",
    premultiplyAlpha: "none",
  });
  if (signal?.aborted) {
    bitmap.close();
    signal.throwIfAborted();
  }
  return bitmap;
};

export const fetchImage = async (
  url: string,
  signal?: AbortSignal,
): Promise<ImageBitmap> => {
  signal?.throwIfAborted();

  const id = nextId++;
  const worker = getWorker();
  const { promise, resolve, reject } = Promise.withResolvers<ImageBitmap>();
  pending.set(id, image => {
    if (image) resolve(image);
    else reject(new Error(`Failed to load image: ${url}`));
  });

  const onAbort = () => {
    pending.delete(id);
    worker.postMessage(["cancel", id] satisfies WorkerRequest);
    reject(abortError(signal));
  };
  const resolvedUrl = new URL(url, location.href).href;
  signal?.addEventListener("abort", onAbort, { once: true });
  worker.postMessage(["load", id, resolvedUrl] satisfies WorkerRequest);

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
  const url = URL.createObjectURL(
    new Blob([`(${workerMain.toString()})()`], { type: "text/javascript" }),
  );
  worker = new Worker(url);
  worker.addEventListener("message", () => URL.revokeObjectURL(url), {
    once: true,
  });
  worker.addEventListener(
    "message",
    ({ data: { id, image } }: MessageEvent<WorkerResponse>) => {
      const complete = pending.get(id);
      if (!complete) {
        image?.close();
        return;
      }
      pending.delete(id);
      complete(image);
    },
  );
  return worker;
};

const workerMain = () => {
  const controllers = new Map<number, AbortController>();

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
        // @ts-expect-error Worker transfer-list overload is absent from the DOM types.
        postMessage({ id, image: bitmap }, [bitmap]);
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
