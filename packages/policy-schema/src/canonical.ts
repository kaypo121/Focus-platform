/**
 * Deterministic JSON serialisation.
 *
 * Signatures are computed over this representation on the server and verified
 * over the same representation in the browser, so key order must not matter.
 * Anything that cannot be represented unambiguously throws, which makes a
 * malformed policy a hard failure rather than a silent signature mismatch.
 */
export function canonicalJson(value: unknown): string {
  return serialize(value, new Set());
}

function serialize(value: unknown, seen: Set<object>): string {
  if (value === null) return 'null';
  const type = typeof value;
  if (type === 'string') return JSON.stringify(value);
  if (type === 'boolean') return value ? 'true' : 'false';
  if (type === 'number') {
    if (!Number.isFinite(value as number)) throw new TypeError('Cannot canonicalise non-finite number');
    return JSON.stringify(value);
  }
  if (type === 'bigint') throw new TypeError('Cannot canonicalise bigint');
  if (type === 'undefined') throw new TypeError('Cannot canonicalise undefined');
  if (type === 'function') throw new TypeError('Cannot canonicalise function');

  const obj = value as Record<string, unknown> | unknown[];
  if (seen.has(obj as object)) throw new TypeError('Cannot canonicalise circular structure');
  seen.add(obj as object);
  try {
    if (Array.isArray(obj)) {
      return `[${obj.map((entry) => serialize(entry, seen)).join(',')}]`;
    }
    const record = obj as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .sort();
    const entries = keys.map((key) => `${JSON.stringify(key)}:${serialize(record[key], seen)}`);
    return `{${entries.join(',')}}`;
  } finally {
    seen.delete(obj as object);
  }
}
