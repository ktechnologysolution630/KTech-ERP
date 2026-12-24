import fs from 'fs/promises';
import path from 'path';
import sharp, { type OverlayOptions } from 'sharp';

/**
 * Stamps the company mark on a photo before it leaves the company (Facebook Page posts), in the company's own
 * style: the logo small in the top-left corner, and the company name in see-through white, slanted and repeated
 * over the whole photo so no corner can be cropped off to remove it. Sized to the photo so it looks the same on
 * any camera. The photo is also turned upright (phone EXIF) and kept no wider than Facebook shows, as a JPEG.
 */

/** Longest side Facebook keeps for page photos; larger only slows the upload */
const MAX_SIDE = 2048;
/** The words repeated over the photo */
export const WATERMARK_TEXT = 'K Technology Solution';

/** Corner logo width as a share of the photo's width, and its gap to the edges */
const LOGO_SHARE = 0.085;
const LOGO_MARGIN_SHARE = 0.02;
/** How solid the corner logo is: 1 is fully solid */
const LOGO_OPACITY = 0.75;

/** Height of the repeated words as a share of the photo's width */
const TEXT_SHARE = 0.032;
/** Slant of the words, degrees (negative rises to the right) */
const TEXT_ANGLE = -25;
/** How solid the repeated words are: white, see-through */
export const TEXT_OPACITY = 0.45;
/** Gaps between repeats, as multiples of the slanted words' width and height */
const STEP_X = 1.45;
const STEP_Y = 1.15;

const FONT_FILE = path.join(process.cwd(), 'src', 'pdf', 'fonts', 'Sarabun-Regular.ttf');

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

/** Multiplies the alpha channel of an RGBA image by `opacity` */
async function fade(image: Buffer, opacity: number): Promise<{ input: Buffer; width: number; height: number }> {
  const { data, info } = await sharp(image).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  for (let i = 3; i < data.length; i += 4) data[i] = Math.round(data[i]! * opacity);
  const input = await sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } }).png().toBuffer();
  return { input, width: info.width, height: info.height };
}

/** The company name in white with a soft dark edge (so it shows on light walls too), slanted */
async function textTile(photoWidth: number) {
  const px = Math.max(12, Math.round(photoWidth * TEXT_SHARE));
  const words = await sharp({
    text: {
      text: `<span foreground="white">${WATERMARK_TEXT}</span>`,
      font: `Sarabun ${px}px`,
      fontfile: FONT_FILE,
      rgba: true,
      dpi: 72,
    },
  })
    .png()
    .toBuffer();
  const pad = Math.ceil(px * 0.15);
  // A blurred dark copy under the white words keeps them readable on white walls and sky
  const shadow = await sharp(words)
    .extend({ top: pad, bottom: pad, left: pad, right: pad, background: { r: 0, g: 0, b: 0, alpha: 0 } })
    .ensureAlpha()
    .linear([0, 0, 0, 0.35], [0, 0, 0, 0])
    .blur(Math.max(0.6, px / 14))
    .png()
    .toBuffer();
  const stacked = await sharp(shadow)
    .composite([{ input: words, left: pad, top: pad }])
    .png()
    .toBuffer();
  const slanted = await sharp(stacked).rotate(TEXT_ANGLE, { background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
  return fade(slanted, TEXT_OPACITY);
}

/** The part of an overlay at (x, y) that lands on the photo; sharp places overlays only fully inside the image */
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

/** Puts the watermark on `photo`, with `logo` (PNG/JPEG/WebP bytes) in the corner; throws when the photo is not an image */
export async function watermarkPhoto(photo: Uint8Array, logo: Uint8Array): Promise<WatermarkedPhoto> {
  const { data: upright, info } = await sharp(photo, { failOn: 'error' })
    .rotate()
    .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: 'inside', withoutEnlargement: true })
    .toBuffer({ resolveWithObject: true });
  const W = info.width;
  const H = info.height;

  // Repeated slanted words, every other row shifted half a step, starting off the edges so they reach every side
  const text = await textTile(W);
  const stepX = Math.max(1, Math.round(text.width * STEP_X));
  const stepY = Math.max(1, Math.round(text.height * STEP_Y));
  const pending: Promise<OverlayOptions | null>[] = [];
  for (let row = 0, y = -Math.round(text.height / 2); y < H; row++, y += stepY) {
    for (let x = -Math.round(text.width / 2) + (row % 2 ? Math.round(stepX / 2) : 0); x < W; x += stepX) {
      pending.push(cropTile(text.input, text.width, text.height, x, y, W, H));
    }
  }
  const overlays = (await Promise.all(pending)).filter((t): t is OverlayOptions => t !== null);

  // Corner logo on top, trimmed of its empty border
  const logoWidth = Math.min(Math.max(32, Math.round(W * LOGO_SHARE)), W, H);
  const margin = Math.round(Math.min(W, H) * LOGO_MARGIN_SHARE);
  const sized = await sharp(logo).ensureAlpha().trim().resize({ width: logoWidth, height: logoWidth, fit: 'inside' }).png().toBuffer();
  const mark = await fade(sized, LOGO_OPACITY);
  overlays.push({ input: mark.input, left: Math.min(margin, W - mark.width), top: Math.min(margin, H - mark.height) });

  const out = await sharp(upright)
    .composite(overlays)
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: 88, mozjpeg: true })
    .toBuffer();
  return { content: new Uint8Array(out), contentType: 'image/jpeg' };
}

/** The file name a watermarked photo goes out under: same name, .jpg */
export const watermarkedName = (name: string) => `${(name || 'photo').replace(/\.[^./\\]+$/, '')}.jpg`;
