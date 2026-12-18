import { $, signal } from "signaloits";
import type { Signal } from "signaloits";

const shaderCache = new Map<string, Signal<string | undefined>>();

export const loadShader = (url: URL): Signal<string | undefined> => {
  const cachedShader = shaderCache.get(url.href);
  if (cachedShader) return cachedShader;

  const [code, setCode] = signal<string | undefined>(undefined);
  shaderCache.set(url.href, code);

  const load = async () => {
    try {
      const response = await fetch(url);
      if (!response.ok)
        throw new Error(
          `Failed to load shader "${url}": ${response.status} ${response.statusText}`,
        );
      setCode(await response.text());
    } catch (error) {
      shaderCache.delete(url.href);
      throw error;
    }
  };
  void load();

  return code;
};

export const loadShaders = (...urls: URL[]): Signal<string | undefined> => {
  const shaders = urls.map(loadShader);
  return $(() => {
    const codes = shaders.map(shader => shader());
    if (codes.some(code => code === undefined)) return undefined;
    return codes.join("\n");
  });
};
