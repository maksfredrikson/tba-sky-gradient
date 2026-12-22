'use strict';
/* A PNG writer and reader with no dependencies (Node's own zlib). RGBA, 8 bits per channel.
   The reader takes what a browser's canvas and this writer produce: 8 bits, grey, RGB or RGBA, not interlaced. */
const zlib = require('zlib'), fs = require('fs');

function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(body) >>> 0);
  return Buffer.concat([len, body, crc]);
}
function encode(width, height, rgba) {
  const stride = width * 4, raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, y * (stride + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  /* sRGB chunk: the colours are sRGB, rendering intent perceptual */
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('sRGB', Buffer.from([0])),
    chunk('IDAT', zlib.deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))]);
}
function write(file, width, height, rgba) { fs.writeFileSync(file, encode(width, height, rgba)); }

/* -> { width, height, data: Uint8Array of RGBA } */
function decode(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG');
  let o = 8, width = 0, height = 0, type = 0; const idat = [];
  while (o < buf.length) {
    const len = buf.readUInt32BE(o), name = buf.toString('ascii', o + 4, o + 8), body = buf.subarray(o + 8, o + 8 + len);
    if (name === 'IHDR') {
      width = body.readUInt32BE(0); height = body.readUInt32BE(4); type = body[9];
      if (body[8] !== 8 || body[12] !== 0 || ![0, 2, 4, 6].includes(type)) throw new Error('this reader takes 8-bit PNGs that are not interlaced or indexed');
    } else if (name === 'IDAT') idat.push(body);
    else if (name === 'IEND') break;
    o += 12 + len;
  }
  const n = [1, 0, 3, 0, 2, 0, 4][type], stride = width * n, raw = zlib.inflateSync(Buffer.concat(idat)), px = new Uint8Array(stride * height), data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const f = raw[y * (stride + 1)], at = y * (stride + 1) + 1, row = y * stride;
    for (let i = 0; i < stride; i++) {
      const a = i >= n ? px[row + i - n] : 0, b = y ? px[row - stride + i] : 0, c = i >= n && y ? px[row - stride + i - n] : 0;
      let v = raw[at + i];
      if (f === 1) v += a; else if (f === 2) v += b; else if (f === 3) v += (a + b) >> 1;
      else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      px[row + i] = v & 255;
    }
  }
  for (let i = 0, k = 0; i < width * height; i++, k += n) {
    const grey = n < 3;
    data[i * 4] = px[k]; data[i * 4 + 1] = grey ? px[k] : px[k + 1]; data[i * 4 + 2] = grey ? px[k] : px[k + 2]; data[i * 4 + 3] = n === 4 ? px[k + 3] : n === 2 ? px[k + 1] : 255;
  }
  return { width, height, data };
}
function read(file) { return decode(fs.readFileSync(file)); }

module.exports = { encode, write, decode, read };
