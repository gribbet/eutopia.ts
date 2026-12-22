import { createLru } from "../lru";

const lru = createLru<string, ImageData>({ maxSize: 2048 });

export const createTextImage = ({
  text,
  font,
  fontSize,
}: {
  text: string;
  font: string;
  fontSize: number;
}) => {
  if (!text) return undefined;

  const key = JSON.stringify([text, font, fontSize]);

  const cached = lru.get(key);
  if (cached) return cached;

  const result = renderTextImage({ text, font, fontSize });
  lru.set(key, result);
  return result;
};

let canvas: OffscreenCanvas | undefined;

const renderTextImage = ({
  text,
  font,
  fontSize,
}: {
  text: string;
  font: string;
  fontSize: number;
}) => {
  canvas ??= new OffscreenCanvas(0, 0);
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("No context");

  const fontString = `${fontSize}px ${font}`;
  context.font = fontString;
  const metrics = context.measureText(text);
  const padding = 1;
  const ascent = Math.ceil(metrics.actualBoundingBoxAscent);
  const descent = Math.ceil(metrics.actualBoundingBoxDescent);
  const width = Math.max(1, Math.ceil(metrics.width) + padding * 2);
  const height = Math.max(1, ascent + descent + padding * 2);
  const x = width / 2;
  const y = padding + ascent;

  if (width > canvas.width || height > canvas.height) {
    canvas.width = Math.max(canvas.width, width);
    canvas.height = Math.max(canvas.height, height);
    context.font = fontString;
    context.fillStyle = "white";
    context.textAlign = "center";
    context.textBaseline = "alphabetic";
  } else context.clearRect(0, 0, width, height);

  context.fillText(text, x, y);

  return context.getImageData(0, 0, width, height);
};
