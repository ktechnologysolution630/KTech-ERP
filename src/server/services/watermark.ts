import fs from 'fs/promises';
import path from 'path';
import sharp, { type OverlayOptions } from 'sharp';

/**
 * Stamps the company logo on a photo before it leaves the company (Facebook Page posts): the logo repeated in a
 * staggered pattern over the whole photo, faint, so the photo still reads clearly but no corner can be cropped
 * off to remove it. Sized to the photo so it looks the same on any camera.
 * The photo is also turned upright (phone EXIF) and kept no wider than Facebook shows, as a JPEG.
 */

/** Longest side Facebook keeps for page photos; larger only slows the upload */
const MAX_SIDE = 2048;
/** Each logo's width as a share of the photo's shorter side */
const LOGO_SHARE = 0.16;
/** Distance between logo centres, as a multiple of the logo width */
const SPACING = 2.2;
/** How solid each logo is: 1 is fully solid; low so it sits faintly behind the photo */
export const WATERMARK_OPACITY = 0.12;

export interface WatermarkedPhoto {
  content: Uint8Array;
  contentType: 'image/jpeg';
}

let shippedLogo: Promise<Buffer> | null = null;

/** The logo shipped with the app (public/logo.png), trimmed of its empty border */
export function defaultLogo(): Promise<Buffer> {
  shippedLogo ??= fs.readFile(path.join(process.cwd(), 'public', 'logo.png')).catch((err) => {
    shippedLogo = null;
    throw err;
  });
  return shippedLogo;
}

/** Puts `logo` (PNG/JPEG/WebP bytes) on `photo`; throws when the photo is not an image */
export async function watermarkPhoto(photo: Uint8Array, logo: Uint8Array): Promise<WatermarkedPhoto> {
  const base = sharp(photo, { failOn: 'error' })
    .rotate()
    .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: 'inside', withoutEnlargement: true });
  const { data: upright, info } = await base.toBuffer({ resolveWithObject: true });

  const short = Math.min(info.width, info.height);
  const logoWidth = Math.min(Math.max(48, Math.round(short * LOGO_SHARE)), short);

  // Trim the logo's empty border, size it, then fade it by scaling its alpha channel
  const sized = await sharp(logo).ensureAlpha().trim().resize({ width: logoWidth, height: logoWidth, fit: 'inside' }).png().toBuffer();
  const { data: raw, info: li } = await sharp(sized).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  for (let i = 3; i < raw.length; i += 4) raw[i] = Math.round(raw[i]! * WATERMARK_OPACITY);
  const faded = await sharp(raw, { raw: { width: li.width, height: li.height, channels: 4 } }).png().toBuffer();

  // Staggered grid: every other row shifted half a step, starting off the edges so the pattern runs to every side
  const stepX = Math.round(li.width * SPACING);
  const stepY = Math.round(li.height * SPACING * 0.75);
  const tiles: Promise<OverlayOptions | null>[] = [];
  for (let row = 0, y = -Math.round(li.height / 2); y < info.height; row++, y += stepY) {
    for (let x = -Math.round(li.width / 2) + (row % 2 ? Math.round(stepX / 2) : 0); x < info.width; x += stepX) {
      tiles.push(cropTile(faded, li.width, li.height, x, y, info.width, info.height));
    }
  }
  const placed = (await Promise.all(tiles)).filter((t): t is OverlayOptions => t !== null);

  const out = await sharp(upright)
    .composite(placed)
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: 88, mozjpeg: true })
    .toBuffer();
  return { content: new Uint8Array(out), contentType: 'image/jpeg' };
}

/** The part of a logo at (x, y) that lands on the photo; sharp places overlays only fully inside the image */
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
