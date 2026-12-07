import { crc32, inflateSync } from "node:zlib";
import { getBase64DecodedByteLength } from "../../chat/shared/image-attachments";
import { SUBAGENT_AVATAR_BYTES, SUBAGENT_AVATAR_SIZE } from "../shared/subagent-avatar";

const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export function decodeSubagentAvatar(data: string): Buffer | null {
  if (data.length > Math.ceil(SUBAGENT_AVATAR_BYTES / 3) * 4) return null;
  const size = getBase64DecodedByteLength(data);
  if (!size || size > SUBAGENT_AVATAR_BYTES || size < 57) return null;
  const bytes = Buffer.from(data, "base64");
  if (!bytes.subarray(0, 8).equals(pngSignature) || bytes.readUInt32BE(8) !== 13 || bytes.toString("ascii", 12, 16) !== "IHDR") return null;

  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  const channels = bytes[25] === 6 ? 4 : bytes[25] === 2 ? 3 : 0;
  if (!width || width !== height || width > SUBAGENT_AVATAR_SIZE || !channels || bytes[24] !== 8 || bytes[26] || bytes[27] || bytes[28]) return null;

  const chunks: Buffer[] = [];
  const raster = [pngSignature];
  let complete = false;
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(offset);
    const end = offset + 8 + length;
    if (end + 4 > bytes.length || crc32(bytes.subarray(offset + 4, end)) !== bytes.readUInt32BE(end)) return null;
    const type = bytes.toString("ascii", offset + 4, offset + 8);
    if (type === "IHDR" && offset !== 8) return null;
    if (type === "IHDR" || type === "IDAT" || type === "IEND") raster.push(bytes.subarray(offset, end + 4));
    if (type === "IDAT") chunks.push(bytes.subarray(offset + 8, end));
    if (type === "IEND") {
      complete = length === 0 && end + 4 === bytes.length;
      break;
    }
    offset = end + 4;
  }
  if (!complete || !chunks.length) return null;

  // The browser normalizes uploads to a tiny RGB/RGBA PNG before sending.
  const row = width * channels + 1;
  try {
    const pixels = inflateSync(Buffer.concat(chunks), { maxOutputLength: row * height });
    if (pixels.length !== row * height) return null;
    for (let offset = 0; offset < pixels.length; offset += row) {
      if (pixels[offset] > 4) return null;
    }
    return Buffer.concat(raster);
  } catch {
    return null;
  }
}
