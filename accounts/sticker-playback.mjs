const ascii = (bytes, offset, length) => String.fromCharCode(...bytes.subarray(offset, offset + length));
const colorTableSize = packed => packed & 0x80 ? 3 << ((packed & 7) + 1) : 0;

// Browser image decoders display frames of 10 ms or less for 100 ms.
const frameDuration = ms => ms <= 10 ? 100 : ms;

function gifOnce(bytes) {
  let offset = 13 + colorTableSize(bytes[10]);
  let delay = 0, duration = 0, frames = 0;
  while (offset < bytes.length) {
    const block = bytes[offset++];
    if (block === 0) continue;
    if (block === 0x21) {
      const extension = bytes[offset++];
      if (extension === 0xf9 && bytes[offset] === 4 && offset + 5 <= bytes.length) {
        delay = 10 * (bytes[offset + 2] + 256 * bytes[offset + 3]);
      }
      if (extension === 0x01) delay = 0; // A plain-text graphic consumes its own control extension.
      if (extension === 0xff && bytes[offset] === 11 && offset + 12 <= bytes.length) {
        const name = ascii(bytes, offset + 1, 11);
        // The GIF reader skips an unknown application block, leaving the default of one play.
        if (name === "NETSCAPE2.0" || name === "ANIMEXTS1.0") bytes[offset + 1] = 0x58;
      }
    } else if (block === 0x2c && offset + 9 <= bytes.length) {
      offset += 10 + colorTableSize(bytes[offset + 8]);
      frames++;
      duration += frameDuration(delay);
      delay = 0;
    } else break;
    while (offset < bytes.length) {
      const length = bytes[offset++];
      if (!length) break;
      offset += length;
    }
  }
  return frames > 1 ? duration : 0;
}

function pngOnce(bytes, view) {
  let animated = false, duration = 0, frames = 0;
  for (let chunk = 8; chunk + 12 <= bytes.length;) {
    const length = view.getUint32(chunk);
    const end = chunk + 8 + length;
    if (end + 4 > bytes.length) break;
    const type = ascii(bytes, chunk + 4, 4);
    if ((!animated && type === "IDAT") || type === "IEND") break;
    if (type === "acTL" && length === 8) {
      animated = true;
      view.setUint32(chunk + 12, 1);
      let crc = 0xffffffff;
      for (let i = chunk + 4; i < end; i++) {
        crc ^= bytes[i];
        for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
      }
      view.setUint32(end, crc ^ 0xffffffff);
    } else if (animated && type === "fcTL" && length === 26) {
      const numerator = view.getUint16(chunk + 28);
      const denominator = view.getUint16(chunk + 30) || 100;
      duration += frameDuration(1000 * numerator / denominator);
      frames++;
    }
    chunk = end + 4;
  }
  return frames > 1 ? Math.ceil(duration) : 0;
}

function webpOnce(bytes, view) {
  let duration = 0, frames = 0;
  for (let chunk = 12; chunk + 8 <= bytes.length;) {
    const length = view.getUint32(chunk + 4, true);
    const end = chunk + 8 + length;
    if (end > bytes.length) break;
    const type = ascii(bytes, chunk, 4);
    if (type === "ANIM" && length === 6) {
      view.setUint16(chunk + 12, 1, true);
    } else if (type === "ANMF" && length >= 16) {
      duration += frameDuration(view.getUint16(chunk + 20, true) + bytes[chunk + 22] * 65536);
      frames++;
    }
    chunk = end + (length & 1);
  }
  return frames > 1 ? duration : 0;
}

export function prepareStickerPlayback(bytes, mime) {
  let durationMs = 0;
  if (mime === "image/gif") durationMs = gifOnce(bytes);
  else if (mime === "image/png" || mime === "image/webp") {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    durationMs = mime === "image/png" ? pngOnce(bytes, view) : webpOnce(bytes, view);
  }
  return {bytes, durationMs};
}

export function playStickerOnce(bytes, mime) {
  return prepareStickerPlayback(bytes, mime).bytes;
}
