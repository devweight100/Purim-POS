/**
 * A ZIP file of already compressed files (JPEG), stored as they are: many edited photos in one download.
 * Names are UTF-8 (Thai); repeated names get " (2)", " (3)".
 */
export function makeZip(files: { name: string; data: Uint8Array }[], when = new Date()): Uint8Array<ArrayBuffer> {
  const enc = new TextEncoder();
  const time = (when.getHours() << 11) | (when.getMinutes() << 5) | (when.getSeconds() >> 1);
  const date = ((when.getFullYear() - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate();
  const parts: Uint8Array[] = [];
  const directory: Uint8Array[] = [];
  let offset = 0;
  uniqueNames(files.map((f) => f.name)).forEach((name, i) => {
    const { data } = files[i];
    const n = enc.encode(name);
    // fields shared by the local header and the directory entry
    const common = new DataView(new ArrayBuffer(26));
    [20, 0x0800, 0, time, date].forEach((v, k) => common.setUint16(k * 2, v, true)); // version, UTF-8 names, stored
    common.setUint32(10, crc32(data), true);
    common.setUint32(14, data.length, true);
    common.setUint32(18, data.length, true);
    common.setUint16(22, n.length, true);
    const shared = new Uint8Array(common.buffer);

    parts.push(Uint8Array.of(0x50, 0x4b, 3, 4), shared, n, data);
    const tail = new DataView(new ArrayBuffer(14)); // comment length, disk, attributes, offset
    tail.setUint32(10, offset, true);
    directory.push(Uint8Array.of(0x50, 0x4b, 1, 2, 20, 0), shared, new Uint8Array(tail.buffer), n);
    offset += 30 + n.length + data.length;
  });
  const dirSize = directory.reduce((s, p) => s + p.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, dirSize, true);
  end.setUint32(16, offset, true);
  const out = new Uint8Array(offset + dirSize + 22);
  let at = 0;
  for (const p of [...parts, ...directory, new Uint8Array(end.buffer)]) { out.set(p, at); at += p.length; }
  return out;
}

/** File names without characters Windows refuses, each used once. */
export function uniqueNames(names: string[]): string[] {
  const used = new Set<string>();
  return names.map((raw) => {
    const clean = raw.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').trim() || 'photo.jpg';
    const dot = clean.lastIndexOf('.') > 0 ? clean.lastIndexOf('.') : clean.length;
    let name = clean;
    for (let k = 2; used.has(name.toLowerCase()); k++) name = `${clean.slice(0, dot)} (${k})${clean.slice(dot)}`;
    used.add(name.toLowerCase());
    return name;
  });
}

let table: Uint32Array | null = null;
function crc32(data: Uint8Array): number {
  table ??= Uint32Array.from({ length: 256 }, (_, i) => {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) crc = table[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
