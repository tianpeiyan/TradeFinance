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

export function isBusinessAttachment(file) {
  if (file instanceof Blob) return true;
  if (!file || ![null, Object.prototype].includes(Object.getPrototypeOf(file))) return false;
  return typeof file.name === 'string' && Number.isSafeInteger(file.size) && file.size >= 0 &&
    (!Object.hasOwn(file, 'type') || typeof file.type === 'string') &&
    (!Object.hasOwn(file, 'lastModified') || (Number.isSafeInteger(file.lastModified) && file.lastModified >= 0)) &&
    Object.keys(file).every((key) => ['name', 'size', 'type', 'lastModified'].includes(key));
}
