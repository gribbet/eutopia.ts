export type LruOptions<K, V> = {
  maxSize: number;
  maxAge?: number;
  onEvict?: (key: K, value: V) => void;
};

export const createLru = <K, V>({
  maxSize,
  maxAge,
  onEvict,
}: LruOptions<K, V>) => {
  const mapping = new Map<K, { value: V; timestamp: number }>();

  const evict = (key: K) => {
    const entry = mapping.get(key);
    if (!entry) return;
    mapping.delete(key);
    onEvict?.(key, entry.value);
  };

  const isExpired = (timestamp: number) =>
    maxAge !== undefined && Date.now() - timestamp > maxAge;

  const touch = (key: K, entry: { value: V; timestamp: number }) => {
    entry.timestamp = Date.now();
    if (mapping.size <= 1) return;
    mapping.delete(key);
    mapping.set(key, entry);
  };

  const get = (key: K): V | undefined => {
    const entry = mapping.get(key);
    if (!entry) return undefined;

    if (isExpired(entry.timestamp)) {
      evict(key);
      return undefined;
    }

    touch(key, entry);
    return entry.value;
  };

  const set = (key: K, value: V) => {
    const existing = mapping.get(key);
    if (existing) {
      existing.value = value;
      touch(key, existing);
      return;
    }
    if (mapping.size >= maxSize) {
      const firstKey = mapping.keys().next().value;
      if (firstKey !== undefined) evict(firstKey);
    }
    mapping.set(key, { value, timestamp: Date.now() });
  };

  const _delete = (key: K) => mapping.delete(key);

  const clear = () => {
    keys().forEach(evict);
    mapping.clear();
  };

  const has = (key: K) => {
    const entry = mapping.get(key);
    if (entry && isExpired(entry.timestamp)) {
      evict(key);
      return false;
    }
    return !!entry;
  };

  const keys = () => mapping.keys();

  const entries = () =>
    mapping.entries().map(([key, { value }]) => [key, value] as const);

  return {
    get,
    set,
    delete: _delete,
    clear,
    has,
    keys,
    entries,
    get size() {
      return mapping.size;
    },
  };
};
