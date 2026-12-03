const ascii = (bytes, offset, length) => String.fromCharCode(...bytes.subarray(offset, offset + length));
const colorTableSize = packed => packed & 0x80 ? 3 << ((packed & 7) + 1) : 0;

function gifOnce(bytes) {
  let offset = 13 + colorTableSize(bytes[10]);
  while (offset < bytes.length) {
    const block = bytes[offset++];
    if (block === 0x21) {
      const extension = bytes[offset++];
      if (extension === 0xff && bytes[offset] === 11 && offset + 12 <= bytes.length) {
        const name = ascii(bytes, offset + 1, 11);
        // The GIF reader skips an unknown application block, leaving the default of one play.
        if (name === "NETSCAPE2.0" || name === "ANIMEXTS1.0") bytes[offset + 1] = 0x58;
      }
    } else if (block === 0x2c && offset + 9 <= bytes.length) {
      offset += 10 + colorTableSize(bytes[offset + 8]);
    } else return;
    while (offset < bytes.length) {
      const length = bytes[offset++];
      if (!length) break;
      offset += length;
    }
  }
}

function pngOnce(bytes, view) {
  for (let chunk = 8; chunk + 12 <= bytes.length;) {
    const length = view.getUint32(chunk);
    const end = chunk + 8 + length;
    if (end + 4 > bytes.length) return;
    const type = ascii(bytes, chunk + 4, 4);
    if (type === "IDAT" || type === "IEND") return;
    if (type === "acTL" && length === 8) {
      view.setUint32(chunk + 12, 1);
      let crc = 0xffffffff;
      for (let i = chunk + 4; i < end; i++) {
        crc ^= bytes[i];
        for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
      }
      view.setUint32(end, crc ^ 0xffffffff);
      return;
    }
    chunk = end + 4;
  }
}

function webpOnce(bytes, view) {
  for (let chunk = 12; chunk + 8 <= bytes.length;) {
    const length = view.getUint32(chunk + 4, true);
    const end = chunk + 8 + length;
    if (end > bytes.length) return;
    if (ascii(bytes, chunk, 4) === "ANIM" && length === 6) {
      view.setUint16(chunk + 12, 1, true);
      return;
    }
    chunk = end + (length & 1);
  }
}

export function playStickerOnce(bytes, mime) {
  if (mime === "image/gif") gifOnce(bytes);
  if (mime === "image/png" || mime === "image/webp") {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (mime === "image/png") pngOnce(bytes, view);
    else webpOnce(bytes, view);
  }
  return bytes;
}
