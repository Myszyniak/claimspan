import { Transform } from 'node:stream';

/** ZIP CRC32; no dependency on a transitive package and no whole-file buffering. */
const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  let value = n;
  for (let bit = 0; bit < 8; bit++) value = (value & 1) ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});
export function crc32(data: Uint8Array, previous = 0): number {
  let crc = (previous ^ 0xffffffff) >>> 0;
  for (const byte of data) crc = CRC_TABLE[(crc ^ byte) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
export function checkedZipStream(expectedSize: number, expectedCRC: number, maximum: number, signal?: AbortSignal): Transform {
  let bytes = 0, crc = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      bytes += chunk.length;
      if (signal?.aborted) return callback(new Error('Archive operation cancelled.'));
      if (bytes > maximum || bytes > expectedSize) return callback(new Error('Archive inflated-size limit exceeded.'));
      crc = crc32(chunk, crc); callback(null, chunk);
    },
    flush(callback) {
      if (bytes !== expectedSize || crc !== (expectedCRC >>> 0)) return callback(new Error('Archive entry integrity check failed (size/CRC).'));
      callback();
    }
  });
}
