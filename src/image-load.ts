export type TextureImage = {
  type: "image";
  data: Uint8ClampedArray<ArrayBuffer>;
  size: [width: number, height: number];
};

type WorkerRequest = ["load" | "cancel", string];
type WorkerResponse = { url: string; image?: TextureImage };

type ImageLoad = ReturnType<typeof createImageLoad>;
const loads = new Map<string, ImageLoad>();

export const loadImage = (url: string, signal?: AbortSignal) => {
  // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
  if (signal?.aborted) return Promise.reject(signal.reason);

  let load = loads.get(url);
  if (!load) {
    load = createImageLoad(url);
    loads.set(url, load);
  }

  load.acquire(signal);

  return load.promise;
};

const createImageLoad = (url: string) => {
  const worker = getWorker();
  const { promise, resolve, reject } = Promise.withResolvers<TextureImage>();
  const abortController = new AbortController();
  let isComplete = false;

  const complete = (image?: TextureImage) => {
    if (isComplete) return;
    isComplete = true;
    loads.delete(url);
    abortController.abort();
    if (image) resolve(image);
    else reject(new Error(`Failed to load image: ${url}`));
  };

  const cancel = (signal?: AbortSignal) => {
    isComplete = true;
    loads.delete(url);
    abortController.abort();
    reject(signal?.reason);
    worker.postMessage(["cancel", url] satisfies WorkerRequest);
  };

  worker.postMessage(["load", url] satisfies WorkerRequest);

  let count = 0;
  const acquire = (signal?: AbortSignal) => {
    count++;
    if (!signal) return;

    signal.addEventListener("abort", () => release(signal), {
      once: true,
      signal: abortController.signal,
    });
  };
  const release = (signal?: AbortSignal) => {
    count--;
    if (count === 0 && !isComplete) cancel(signal);
  };

  return { promise, acquire, complete };
};

let worker: Worker | undefined;
const getWorker = () => {
  if (worker) return worker;
  worker = new Worker(
    URL.createObjectURL(
      new Blob([`(${workerMain.toString()})()`], { type: "text/javascript" }),
    ),
  );
  worker.addEventListener("message", ({ data }: MessageEvent<WorkerResponse>) =>
    loads.get(data.url)?.complete(data.image),
  );
  return worker;
};

const workerMain = () => {
  const controllers = new Map<string, AbortController>();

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

  const load = async (url: string, controller: AbortController) => {
    const { signal } = controller;
    try {
      await acquire(async () => {
        signal.throwIfAborted();
        const response = await fetch(url, { mode: "cors", signal });
        if (!response.ok) throw new Error();
        const blob = await response.blob();
        signal.throwIfAborted();
        const bitmap = await createImageBitmap(blob);
        const image = extractPixels(bitmap, signal);
        // @ts-expect-error Worker transfer-list overload is absent from the DOM types.
        postMessage({ url, image }, [image.data.buffer]);
      });
    } catch {
      if (!signal.aborted) postMessage({ url });
    } finally {
      if (controllers.get(url) === controller) controllers.delete(url);
    }
  };

  addEventListener("message", ({ data }: MessageEvent<WorkerRequest>) => {
    const [action, url] = data;
    if (action === "cancel") {
      controllers.get(url)?.abort();
      controllers.delete(url);
      return;
    }

    const controller = new AbortController();
    controllers.set(url, controller);
    void load(url, controller);
  });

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
};
