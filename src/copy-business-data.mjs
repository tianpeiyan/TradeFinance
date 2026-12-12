// File reads are asynchronous. Keep a shared identity for each immutable Blob
// and its snapshots, then use the exact archive bytes across a reload.
const contents = new WeakMap();

function content(file) {
  if (!contents.has(file)) contents.set(file, {});
  return contents.get(file);
}

export async function attachmentBytes(file) {
  const entry = content(file);
  if (entry.bytes !== undefined) return entry.bytes;
  const data = new Uint8Array(await file.arrayBuffer());
  const chunks = [];
  for (let start = 0; start < data.length; start += 8192) {
    chunks.push(String.fromCharCode(...data.subarray(start, start + 8192)));
  }
  entry.bytes = btoa(chunks.join(''));
  return entry.bytes;
}

export function decodeAttachment({ name, type, lastModified, bytes }) {
  const decoded = atob(bytes);
  if (btoa(decoded) !== bytes) throw new Error('附件编码不完整');
  const buffer = Uint8Array.from(decoded, (character) => character.charCodeAt(0));
  const file = name === null ? new Blob([buffer], { type }) : new File([buffer], name, { type, lastModified });
  contents.set(file, { bytes });
  return file;
}

export function sameAttachments(original, proposed) {
  return original.length === proposed.length && original.every((file, i) => {
    const other = proposed[i];
    if (['name', 'type', 'size', 'lastModified'].some((key) => file[key] !== other[key])) return false;
    if (!(file instanceof Blob)) return !(other instanceof Blob);
    if (!(other instanceof Blob)) return false;
    const first = content(file), second = content(other);
    return first === second || (first.bytes !== undefined && first.bytes === second.bytes);
  });
}

// Node 22's structuredClone turns a File into an unnamed Blob. Copy the
// immutable attachment bytes with their metadata at each snapshot boundary.
export function copyBusinessData(value) {
  if (value instanceof Blob) {
    const copy = value instanceof File ? new File([value], value.name, { type: value.type, lastModified: value.lastModified })
      : value.slice(0, value.size, value.type);
    contents.set(copy, content(value));
    return copy;
  }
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
