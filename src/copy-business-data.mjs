// Node 22's structuredClone turns a File into an unnamed Blob. Copy the
// immutable attachment bytes with their metadata at each snapshot boundary.
export function copyBusinessData(value) {
  if (value instanceof File) return new File([value], value.name, { type: value.type, lastModified: value.lastModified });
  if (value instanceof Blob) return value.slice(0, value.size, value.type);
  if (Array.isArray(value)) return value.map(copyBusinessData);
  if (value instanceof Map) return new Map([...value].map(([id, row]) => [id, copyBusinessData(row)]));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, copyBusinessData(item)]));
  }
  return value;
}
