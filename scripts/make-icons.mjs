/**
 * Writes the browser and home-screen icons (src/app/favicon.ico, icon.png,
 * apple-icon.png) from the Staffloom mark. The drawing is the one in
 * src/components/ui/StaffloomLogo.tsx: change both together.
 *
 *   node scripts/make-icons.mjs
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const app = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "app");

/** The mark on a white tile; `pad` is the margin around it, in the mark's own units (it is 64 wide). */
const svg = (pad, radius = 0) => {
  const size = 64 + pad * 2;
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="${-pad} ${-pad} ${size} ${size}">
  <defs><linearGradient id="t" gradientUnits="userSpaceOnUse" x1="0" y1="4" x2="0" y2="60"><stop offset="0" stop-color="#00b0ff"/><stop offset="1" stop-color="#1e50eb"/></linearGradient></defs>
  <rect x="${-pad}" y="${-pad}" width="${size}" height="${size}" rx="${radius}" fill="#fff"/>
  <path fill="none" stroke="url(#t)" stroke-width="11" stroke-linecap="round" d="M38 13H23a9.5 9.5 0 0 0 0 19H41a9.5 9.5 0 0 1 0 19H26"/>
  <circle cx="53" cy="13" r="6.5" fill="#0b2563"/><circle cx="11" cy="51" r="6.5" fill="#0b2563"/>
</svg>`);
};
const png = (source, size) => sharp(source).resize(size, size).png().toBuffer();

fs.writeFileSync(path.join(app, "icon.png"), await png(svg(10), 512));
fs.writeFileSync(path.join(app, "apple-icon.png"), await sharp(svg(12)).resize(180, 180).flatten({ background: "#fff" }).png().toBuffer());

// favicon.ico: a 6-byte header, one 16-byte entry per size, then the PNGs. Little margin, so it reads at 16px.
const sizes = [16, 32, 48];
const images = await Promise.all(sizes.map((size) => png(svg(0, 10), size)));
const head = Buffer.alloc(6 + 16 * sizes.length);
head.writeUInt16LE(1, 2);
head.writeUInt16LE(sizes.length, 4);
let offset = head.length;
images.forEach((image, i) => {
  const at = 6 + 16 * i;
  head.writeUInt8(sizes[i], at);
  head.writeUInt8(sizes[i], at + 1);
  head.writeUInt16LE(1, at + 4);
  head.writeUInt16LE(32, at + 6);
  head.writeUInt32LE(image.length, at + 8);
  head.writeUInt32LE(offset, at + 12);
  offset += image.length;
});
fs.writeFileSync(path.join(app, "favicon.ico"), Buffer.concat([head, ...images]));
console.log("Wrote favicon.ico, icon.png and apple-icon.png");
