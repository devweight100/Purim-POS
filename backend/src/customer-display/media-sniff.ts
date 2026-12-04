export interface SniffedMedia {
  kind: 'IMAGE' | 'VIDEO';
  mime: string;
  ext: string;
}

/** Identify an uploaded ad file by its first bytes only; the client's file name and MIME type are never trusted. */
export function sniffMedia(buf: Buffer): SniffedMedia | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return { kind: 'IMAGE', mime: 'image/jpeg', ext: 'jpg' };
  }
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return { kind: 'IMAGE', mime: 'image/png', ext: 'png' };
  }
  if (buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') {
    return { kind: 'IMAGE', mime: 'image/webp', ext: 'webp' };
  }
  if (buf.length >= 12 && buf.toString('latin1', 4, 8) === 'ftyp') {
    return { kind: 'VIDEO', mime: 'video/mp4', ext: 'mp4' };
  }
  return null;
}
