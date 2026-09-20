"use strict";
// Draws the app icons: a green "W" on the app's dark background. No image library — a PNG
// is a few chunks and zlib, and the mark is one polyline, so this stays dependency-free
// and the icons can be regenerated (node tools/make-icons.js) rather than kept as binaries
// nobody can reproduce.
var fs = require("fs");
var path = require("path");
var zlib = require("zlib");

var BG = [15, 18, 17];      // --bg
var FG = [52, 199, 123];    // --accent

function crc32(buf) {
  var table = crc32.t || (crc32.t = (function () {
    var t = [];
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })());
  var crc = 0xffffffff;
  for (var i = 0; i < buf.length; i++) crc = table[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  var len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  var body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  var crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function png(size, pixel) {
  var raw = Buffer.alloc((size * 3 + 1) * size);
  for (var y = 0; y < size; y++) {
    raw[y * (size * 3 + 1)] = 0;
    for (var x = 0; x < size; x++) {
      var p = pixel(x, y);
      var o = y * (size * 3 + 1) + 1 + x * 3;
      raw[o] = p[0]; raw[o + 1] = p[1]; raw[o + 2] = p[2];
    }
  }
  var ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 2; // 8-bit RGB
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))
  ]);
}

function distToSegment(px, py, ax, ay, bx, by) {
  var dx = bx - ax, dy = by - ay;
  var t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  var cx = ax + t * dx, cy = ay + t * dy;
  return Math.sqrt((px - cx) * (px - cx) + (py - cy) * (py - cy));
}

// scale < 1 pulls the mark towards the centre: a maskable icon may be cropped to a circle,
// so its content has to sit inside the middle 80%.
function icon(size, scale) {
  var W = [[0.2, 0.3], [0.35, 0.7], [0.5, 0.42], [0.65, 0.7], [0.8, 0.3]].map(function (p) {
    return [(0.5 + (p[0] - 0.5) * scale) * size, (0.5 + (p[1] - 0.5) * scale) * size];
  });
  var half = 0.045 * scale * size;
  return png(size, function (x, y) {
    var d = Infinity;
    for (var i = 0; i < W.length - 1; i++) {
      d = Math.min(d, distToSegment(x + 0.5, y + 0.5, W[i][0], W[i][1], W[i + 1][0], W[i + 1][1]));
    }
    var a = Math.max(0, Math.min(1, half - d + 0.5));
    return [0, 1, 2].map(function (k) { return Math.round(BG[k] + (FG[k] - BG[k]) * a); });
  });
}

var out = path.join(__dirname, "..", "icons");
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, "icon-192.png"), icon(192, 1));
fs.writeFileSync(path.join(out, "icon-512.png"), icon(512, 1));
fs.writeFileSync(path.join(out, "icon-maskable-512.png"), icon(512, 0.8));
fs.writeFileSync(path.join(out, "apple-touch-icon.png"), icon(180, 1));
console.log("icons written to " + out);
