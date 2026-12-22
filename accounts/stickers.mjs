import {prepareStickerPlayback} from "./sticker-playback.mjs";

const maxBytes = 10000000;
const packBytes = 30000000;
const chunkBytes = 1250000;
const packItems = 20;
const maxSide = 1024;
const details = "id, name, mime, bytes";
const error = (status, message) => Response.json({error:message}, {status});

function jpegInfo(bytes, size) {
  let offset = 2;
  while (bytes[offset] === 0xff) {
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (marker === 0xda || marker === 0xd9 || offset + 2 > bytes.length) break;
    const length = size.getUint16(offset);
    if (length < 2 || offset + length > bytes.length) break;
    const frame = marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);
    if (frame && length >= 8) return ["image/jpeg", size.getUint16(offset + 5), size.getUint16(offset + 3)];
    offset += length;
  }
  return null;
}

function imageInfo(bytes) {
  if (bytes.length < 24) return null;
  const size = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (start, count) => String.fromCharCode(...bytes.subarray(start, start + count));
  const png = [137, 80, 78, 71, 13, 10, 26, 10];
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return jpegInfo(bytes, size);
  if (png.every((byte,i) => bytes[i] === byte) && tag(12, 4) === "IHDR") {
    return ["image/png", size.getUint32(16), size.getUint32(20)];
  }
  if (tag(0, 6) === "GIF87a" || tag(0, 6) === "GIF89a") {
    return ["image/gif", size.getUint16(6, true), size.getUint16(8, true)];
  }
  if (bytes.length < 30 || tag(0, 4) !== "RIFF" || tag(8, 4) !== "WEBP") return null;
  const chunk = tag(12, 4);
  if (chunk === "VP8X") {
    const side = i => 1 + bytes[i] + bytes[i + 1] * 256 + bytes[i + 2] * 65536;
    return ["image/webp", side(24), side(27)];
  }
  if (chunk === "VP8L" && bytes[20] === 0x2f) {
    const axes = size.getUint32(21, true);
    return ["image/webp", (axes & 16383) + 1, ((axes >>> 14) & 16383) + 1];
  }
  if (chunk === "VP8 " && bytes[23] === 0x9d && bytes[24] === 1 && bytes[25] === 0x2a) {
    return ["image/webp", size.getUint16(26, true) & 16383, size.getUint16(28, true) & 16383];
  }
  return null;
}

async function readImage(request) {
  if (!request.body || Number(request.headers.get("Content-Length")) > maxBytes) return null;
  const reader = request.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    for (;;) {
      const {value, done} = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maxBytes) {
        await reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally {reader.releaseLock();}
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {bytes.set(chunk, offset); offset += chunk.length;}
  return bytes;
}

async function saveSticker(request, db, owner) {
  const bytes = await readImage(request);
  if (!bytes) return error(413, "Размер файла должен быть до 10 МБ.");
  const info = imageInfo(bytes);
  if (!info) return error(415, "Выбери JPG, PNG, WebP или GIF.");
  const [mime, width, height] = info;
  if (width < 1 || height < 1 || width > maxSide || height > maxSide) {
    return error(400, "Размер изображения должен быть не больше 1024 × 1024.");
  }
  const name = (new URL(request.url).searchParams.get("name") || "").trim().replace(/\s+/g, " ").slice(0, 32) || "Стикер";
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)).toBase64();
  const same = db.prepare(`SELECT ${details} FROM account_stickers WHERE owner_id = ? AND digest = ?`).bind(owner, digest);
  const existing = await same.first();
  if (existing) return Response.json({sticker:existing});
  const id = crypto.randomUUID();
  const inline = bytes.length <= chunkBytes;
  const metadata = db.prepare(`INSERT INTO account_stickers (id, owner_id, name, mime, bytes, digest, image, created_at)
    SELECT ?, ?, ?, ?, ?, ?, ?, ? FROM (
      SELECT count(*) AS items, coalesce(sum(bytes), 0) AS used FROM account_stickers WHERE owner_id = ?
    ) WHERE items < ? AND used + ? <= ?
    ON CONFLICT(owner_id, digest) DO NOTHING`).bind(id, owner, name, mime, bytes.length, digest, inline ? bytes.toBase64() : "", Date.now(),
    owner, packItems, bytes.length, packBytes);
  let inserted;
  if (inline) inserted = await metadata.run();
  else {
    const writes = [metadata];
    for (let offset = 0; offset < bytes.length; offset += chunkBytes) {
      writes.push(db.prepare(`INSERT INTO sticker_chunks (sticker_id, part, data)
        SELECT id, ?, ? FROM account_stickers WHERE id = ?`)
        .bind(offset / chunkBytes, bytes.subarray(offset, offset + chunkBytes).toBase64(), id));
    }
    [inserted] = await db.batch(writes);
  }
  if (inserted.meta.changes) return Response.json({sticker:{id, name, mime, bytes:bytes.length}}, {status:201});
  const duplicate = await same.first();
  return duplicate ? Response.json({sticker:duplicate}) : error(409, `Личный набор вмещает до ${packItems} стикеров и 30 МБ.`);
}

export async function stickerLibrary(request, db, owner, id) {
  if (!id && request.method === "GET") {
    const {results} = await db.prepare(`SELECT ${details} FROM account_stickers WHERE owner_id = ? ORDER BY created_at DESC, id`)
      .bind(owner).all();
    return Response.json({stickers:results});
  }
  if (!id && request.method === "POST") return saveSticker(request, db, owner);
  if (id && request.method === "DELETE") {
    await db.prepare("DELETE FROM account_stickers WHERE id = ? AND owner_id = ?").bind(id, owner).run();
    return Response.json({ok:true});
  }
  return error(404, "Стикер не найден.");
}

export async function stickerImage(db, id, once = false) {
  const sticker = await db.prepare("SELECT mime, bytes, image FROM account_stickers WHERE id = ?").bind(id).first();
  if (!sticker) return error(404, "Стикер не найден.");
  const headers = {"Content-Type":sticker.mime, "Content-Length":String(sticker.bytes),
    "Cache-Control":"public, max-age=300", "X-Content-Type-Options":"nosniff"};
  if (once) {
    headers["Access-Control-Expose-Headers"] = "X-Sticker-Duration-Ms";
    headers["X-Sticker-Duration-Ms"] = "0";
  }
  const response = bytes => {
    if (once) headers["X-Sticker-Duration-Ms"] = String(prepareStickerPlayback(bytes, sticker.mime).durationMs);
    return new Response(bytes, {headers});
  };
  if (sticker.image) return response(Uint8Array.fromBase64(sticker.image));
  const {results} = await db.prepare("SELECT data FROM sticker_chunks WHERE sticker_id = ? ORDER BY part").bind(id).all();
  if (!results.length) return error(404, "Стикер не найден.");
  if (once && sticker.mime !== "image/jpeg") {
    const bytes = new Uint8Array(sticker.bytes);
    let offset = 0;
    for (const {data} of results) {
      const chunk = Uint8Array.fromBase64(data);
      bytes.set(chunk, offset);
      offset += chunk.length;
    }
    return response(bytes);
  }
  let part = 0;
  const image = new ReadableStream({pull(controller) {
    controller.enqueue(Uint8Array.fromBase64(results[part++].data));
    if (part === results.length) controller.close();
  }});
  return new Response(image, {headers});
}
