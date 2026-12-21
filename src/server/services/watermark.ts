import fs from 'fs/promises';
import path from 'path';
import sharp, { type OverlayOptions } from 'sharp';

/**
 * Stamps the company mark on a photo before it leaves the company (Facebook Page posts), in two layers:
 * - the company logo, semi-transparent, in the top-left corner;
 * - the words "K Technology Solution" in white serif type, tilted, repeated in staggered rows over the whole
 *   photo, faint enough that the photo still reads clearly but so no crop can take the mark off.
 * Everything is sized to the photo so it looks the same on any camera.
 * The photo is also turned upright (phone EXIF) and kept no wider than Facebook shows, as a JPEG.
 */

/** Longest side Facebook keeps for page photos; larger only slows the upload */
const MAX_SIDE = 2048;

/** The logo's width as a share of the photo's shorter side */
const LOGO_SHARE = 0.13;
/** Gap between the logo and the photo's top and left edges, as a share of the shorter side */
const LOGO_MARGIN = 0.025;
/** How solid the corner logo is: 1 is fully solid */
export const LOGO_OPACITY = 0.45;

export const WATERMARK_TEXT = 'K Technology Solution';
/** Width of one line of text, before tilting, as a share of the photo's longer side */
const TEXT_SHARE = 0.34;
/** Tilt of the text, in degrees; negative rises to the right */
const TEXT_ANGLE = -25;
/** How solid the white text is, and the soft dark edge under it that keeps it readable on white walls */
export const TEXT_OPACITY = 0.42;
const SHADOW_OPACITY = 0.18;
/** Distance between repeats, as multiples of the text width (across) and the text height (down) */
const STEP_ACROSS = 1.45;
const STEP_DOWN = 4.3;

export interface WatermarkedPhoto {
  content: Uint8Array;
  contentType: 'image/jpeg';
}

let shippedLogo: Promise<Buffer> | null = null;

/** The logo shipped with the app (public/logo.png) */
export function defaultLogo(): Promise<Buffer> {
  shippedLogo ??= fs.readFile(path.join(process.cwd(), 'public', 'logo.png')).catch((err) => {
    shippedLogo = null;
    throw err;
  });
  return shippedLogo;
}

/** The serif font shipped with the app, so the text looks the same on a server with no fonts installed */
const FONT_FILE = path.join(process.cwd(), 'src', 'server', 'fonts', 'LiberationSerif-Regular.ttf');

/** Puts the corner `logo` (PNG/JPEG/WebP bytes) and the repeated company name on `photo`; throws when the photo is not an image */
export async function watermarkPhoto(photo: Uint8Array, logo: Uint8Array): Promise<WatermarkedPhoto> {
  const base = sharp(photo, { failOn: 'error' })
    .rotate()
    .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: 'inside', withoutEnlargement: true });
  const { data: upright, info } = await base.toBuffer({ resolveWithObject: true });
  const W = info.width;
  const H = info.height;
  const short = Math.min(W, H);
  const long = Math.max(W, H);

  // Text first, so the logo sits on top of it
  const { tile, width: tw, height: th, lineHeight } = await textTile(Math.max(80, Math.round(long * TEXT_SHARE)));
  const stepX = Math.round((tw / Math.cos((TEXT_ANGLE * Math.PI) / 180)) * STEP_ACROSS * 0.75);
  const stepY = Math.round(lineHeight * STEP_DOWN);
  const tiles: Promise<OverlayOptions | null>[] = [];
  // Rows run from above the photo to below it, each shifted half a step from the last, so the pattern reaches every edge
  for (let row = 0, cy = -stepY; cy < H + stepY; row++, cy += stepY) {
    for (let cx = -stepX + (row % 2 ? Math.round(stepX / 2) : 0); cx < W + stepX; cx += stepX) {
      tiles.push(cropTile(tile, tw, th, cx - Math.round(tw / 2), cy - Math.round(th / 2), W, H));
    }
  }
  const placed = (await Promise.all(tiles)).filter((t): t is OverlayOptions => t !== null);

  const logoWidth = Math.min(Math.max(40, Math.round(short * LOGO_SHARE)), short);
  const margin = Math.round(short * LOGO_MARGIN);
  const corner = await fade(
    await sharp(logo).ensureAlpha().trim().resize({ width: logoWidth, height: logoWidth, fit: 'inside' }).png().toBuffer(),
    LOGO_OPACITY,
  );
  placed.push({ input: corner, left: Math.min(margin, W - 1), top: Math.min(margin, H - 1) });

  const out = await sharp(upright)
    .composite(placed)
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: 88, mozjpeg: true })
    .toBuffer();
  return { content: new Uint8Array(out), contentType: 'image/jpeg' };
}

/** The company name, `width` px wide, white with a soft dark edge, faded and tilted, on a transparent tile */
async function textTile(width: number) {
  // Draw large and sharp, then shrink to the size wanted
  const { data: glyphs, info } = await sharp({
    text: { text: `<span foreground="white">${WATERMARK_TEXT}</span>`, font: 'Liberation Serif 64', fontfile: FONT_FILE, rgba: true, dpi: 144 },
  })
    .resize({ width })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const pad = Math.max(2, Math.round(info.height * 0.15));
  const w = info.width + pad * 2;
  const h = info.height + pad * 2;

  // The edge: the glyphs' shape in black, blurred a little
  const shape = Buffer.alloc(info.width * info.height * 4);
  for (let i = 3; i < glyphs.length; i += 4) shape[i] = glyphs[i]!;
  const shadow = await sharp(shape, { raw: { width: info.width, height: info.height, channels: 4 } })
    .extend({ top: pad, bottom: pad, left: pad, right: pad, background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .blur(Math.max(0.6, info.height * 0.04))
    .raw()
    .toBuffer();
  const text = await sharp(glyphs, { raw: { width: info.width, height: info.height, channels: 4 } })
    .extend({ top: pad, bottom: pad, left: pad, right: pad, background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .raw()
    .toBuffer();

  // Blend white text over its edge by hand, each with its own strength
  const out = Buffer.alloc(w * h * 4);
  for (let i = 0; i < out.length; i += 4) {
    const a1 = (text[i + 3]! / 255) * TEXT_OPACITY;
    const a0 = (shadow[i + 3]! / 255) * SHADOW_OPACITY;
    const a = a1 + a0 * (1 - a1);
    if (a <= 0) continue;
    const v = Math.round((255 * a1) / a);
    out[i] = v;
    out[i + 1] = v;
    out[i + 2] = v;
    out[i + 3] = Math.round(a * 255);
  }
  const { data: tilted, info: ti } = await sharp(out, { raw: { width: w, height: h, channels: 4 } })
    .rotate(TEXT_ANGLE, { background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .png()
    .toBuffer({ resolveWithObject: true });
  return { tile: tilted, width: ti.width, height: ti.height, lineHeight: h };
}

/** `image` (PNG bytes) with its alpha channel scaled by `opacity` */
async function fade(image: Buffer, opacity: number): Promise<Buffer> {
  const { data, info } = await sharp(image).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  for (let i = 3; i < data.length; i += 4) data[i] = Math.round(data[i]! * opacity);
  return sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } }).png().toBuffer();
}

/** The part of a tile at (x, y) that lands on the photo; sharp places overlays only fully inside the image */
async function cropTile(tile: Buffer, w: number, h: number, x: number, y: number, W: number, H: number): Promise<OverlayOptions | null> {
  const left = Math.max(0, x);
  const top = Math.max(0, y);
  const right = Math.min(W, x + w);
  const bottom = Math.min(H, y + h);
  if (right - left < 1 || bottom - top < 1) return null;
  if (left === x && top === y && right === x + w && bottom === y + h) return { input: tile, left, top };
  const part = await sharp(tile)
    .extract({ left: left - x, top: top - y, width: right - left, height: bottom - top })
    .png()
    .toBuffer();
  return { input: part, left, top };
}

/** The file name a watermarked photo goes out under: same name, .jpg */
export const watermarkedName = (name: string) => `${(name || 'photo').replace(/\.[^./\\]+$/, '')}.jpg`;
