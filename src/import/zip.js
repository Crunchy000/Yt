// Read selected files out of a .zip or .tgz in the browser, without a library.
// Google Takeout archives can be gigabytes when videos are included, so the
// zip reader only touches the central directory and the entries it is asked
// for, through Blob.slice().

const SIG_EOCD = 0x06054b50;
const SIG_EOCD64 = 0x06064b50;
const SIG_EOCD64_LOCATOR = 0x07064b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;

async function bytes(blob, start, end) {
  return new Uint8Array(await blob.slice(start, end).arrayBuffer());
}

function u16(b, o) {
  return b[o] | (b[o + 1] << 8);
}
function u32(b, o) {
  return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
}
function u64(b, o) {
  return u32(b, o) + u32(b, o + 4) * 2 ** 32;
}

function decodeName(raw, utf8) {
  if (utf8) return new TextDecoder('utf-8').decode(raw);
  // Pre-UTF-8 zips use code page 437; Takeout always sets the UTF-8 flag, but tolerate others.
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(raw);
  } catch {
    return Array.from(raw, (c) => String.fromCharCode(c)).join('');
  }
}

/** True when the first bytes are a zip signature. */
export async function isZip(blob) {
  const head = await bytes(blob, 0, 4);
  return head.length === 4 && u32(head, 0) === SIG_LOCAL;
}

/** True when the first bytes are a gzip signature (.tgz, .tar.gz). */
export async function isGzip(blob) {
  const head = await bytes(blob, 0, 2);
  return head[0] === 0x1f && head[1] === 0x8b;
}

/**
 * List the entries of a zip.
 * @returns {Promise<{name: string, method: number, compressedSize: number, size: number, offset: number}[]>}
 */
export async function listZip(blob) {
  const tailSize = Math.min(blob.size, 65557 + 20);
  const tailStart = blob.size - tailSize;
  const tail = await bytes(blob, tailStart, blob.size);
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (u32(tail, i) === SIG_EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('This is not a readable zip file.');
  let count = u16(tail, eocd + 10);
  let cdSize = u32(tail, eocd + 12);
  let cdOffset = u32(tail, eocd + 16);

  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    const loc = eocd - 20;
    if (loc < 0 || u32(tail, loc) !== SIG_EOCD64_LOCATOR) throw new Error('This zip uses an unsupported format.');
    const recOffset = u64(tail, loc + 8);
    const rec = await bytes(blob, recOffset, recOffset + 56);
    if (u32(rec, 0) !== SIG_EOCD64) throw new Error('This zip uses an unsupported format.');
    count = u64(rec, 32);
    cdSize = u64(rec, 40);
    cdOffset = u64(rec, 48);
  }

  const cd = await bytes(blob, cdOffset, cdOffset + cdSize);
  const entries = [];
  let p = 0;
  for (let n = 0; n < count && p + 46 <= cd.length; n++) {
    if (u32(cd, p) !== SIG_CENTRAL) break;
    const flags = u16(cd, p + 8);
    const method = u16(cd, p + 10);
    let compressedSize = u32(cd, p + 20);
    let size = u32(cd, p + 24);
    const nameLen = u16(cd, p + 28);
    const extraLen = u16(cd, p + 30);
    const commentLen = u16(cd, p + 32);
    let offset = u32(cd, p + 42);
    const name = decodeName(cd.subarray(p + 46, p + 46 + nameLen), (flags & 0x800) !== 0);
    // Zip64 sizes and offsets live in extra field 0x0001, in this order, only where the 32-bit field is saturated.
    let e = p + 46 + nameLen;
    const extraEnd = e + extraLen;
    while (e + 4 <= extraEnd) {
      const id = u16(cd, e);
      const len = u16(cd, e + 2);
      if (id === 0x0001) {
        let q = e + 4;
        if (size === 0xffffffff) {
          size = u64(cd, q);
          q += 8;
        }
        if (compressedSize === 0xffffffff) {
          compressedSize = u64(cd, q);
          q += 8;
        }
        if (offset === 0xffffffff) offset = u64(cd, q);
      }
      e += 4 + len;
    }
    if (!name.endsWith('/')) entries.push({ name, method, compressedSize, size, offset });
    p = extraEnd + commentLen;
  }
  return entries;
}

async function inflateRaw(data) {
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Extract one entry as bytes. */
export async function readZipEntry(blob, entry) {
  const head = await bytes(blob, entry.offset, entry.offset + 30);
  if (u32(head, 0) !== SIG_LOCAL) throw new Error(`Damaged zip entry: ${entry.name}`);
  const start = entry.offset + 30 + u16(head, 26) + u16(head, 28);
  const data = await bytes(blob, start, start + entry.compressedSize);
  if (entry.method === 0) return data;
  if (entry.method === 8) return inflateRaw(data);
  throw new Error(`Unsupported compression in ${entry.name}`);
}

/**
 * Read the files of a .tgz whose names pass the filter. A tar has no index,
 * so the whole archive is streamed once; unwanted file contents are skipped.
 * @returns {Promise<{name: string, data: Uint8Array}[]>}
 */
export async function readTarGz(blob, wanted) {
  const reader = blob.stream().pipeThrough(new DecompressionStream('gzip')).getReader();
  const out = [];
  let buf = new Uint8Array(0);
  let pending = null; // { name, size, keep, chunks, got }
  let skip = 0;
  let longName = null;
  const text = (b, o, len) => {
    let end = o;
    while (end < o + len && b[end] !== 0) end++;
    return new TextDecoder().decode(b.subarray(o, end));
  };
  for (;;) {
    const { value, done } = await reader.read();
    if (value) {
      const merged = new Uint8Array(buf.length + value.length);
      merged.set(buf);
      merged.set(value, buf.length);
      buf = merged;
    }
    let p = 0;
    for (;;) {
      if (skip > 0) {
        const n = Math.min(skip, buf.length - p);
        if (pending) {
          pending.chunks.push(buf.slice(p, p + Math.min(n, pending.size - pending.got)));
          pending.got += Math.min(n, pending.size - pending.got);
        }
        p += n;
        skip -= n;
        if (skip > 0) break;
        if (pending) {
          const data = new Uint8Array(pending.size);
          let o = 0;
          for (const c of pending.chunks) {
            data.set(c, o);
            o += c.length;
          }
          if (pending.isLongName) longName = text(data, 0, data.length);
          else out.push({ name: pending.name, data });
          pending = null;
        }
        continue;
      }
      if (buf.length - p < 512) break;
      const header = buf.subarray(p, p + 512);
      if (header.every((x) => x === 0)) {
        p += 512;
        continue;
      }
      const prefix = text(header, 345, 155);
      const base = text(header, 0, 100);
      const name = longName || (prefix ? `${prefix}/${base}` : base);
      longName = null;
      const size = parseInt(text(header, 124, 12).trim() || '0', 8) || 0;
      const type = String.fromCharCode(header[156] || 48);
      p += 512;
      skip = Math.ceil(size / 512) * 512;
      if (type === 'L') pending = { name, size, chunks: [], got: 0, isLongName: true };
      else if ((type === '0' || type === '\0') && wanted(name)) pending = { name, size, chunks: [], got: 0 };
      if (skip === 0 && pending) {
        out.push({ name: pending.name, data: new Uint8Array(0) });
        pending = null;
      }
    }
    buf = buf.slice(p);
    if (done) break;
  }
  return out;
}
