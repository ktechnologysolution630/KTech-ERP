import fs from 'fs/promises';
import path from 'path';
import sharp from 'sharp';

/**
 * Stamps the company logo on a photo before it leaves the company (Facebook Page posts): bottom-right corner,
 * a little see-through so the photo still shows, sized to the photo so it reads the same on any camera.
 * The photo is also turned upright (phone EXIF) and kept no wider than Facebook shows, as a JPEG.
 */

/** Longest side Facebook keeps for page photos; larger only slows the upload */
const MAX_SIDE = 2048;
/** Logo width as a share of the photo's shorter side */
const LOGO_SHARE = 0.2;
/** Gap to the photo's edge as a share of the shorter side */
const MARGIN_SHARE = 0.03;
/** How solid the logo is: 1 is fully solid */
export const WATERMARK_OPACITY = 0.7;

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
  const margin = Math.max(8, Math.round(short * MARGIN_SHARE));

  // Trim the logo's empty border, size it, then fade it by scaling its alpha channel
  const sized = await sharp(logo).ensureAlpha().trim().resize({ width: logoWidth, height: logoWidth, fit: 'inside' }).png().toBuffer();
  const { data: raw, info: li } = await sharp(sized).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  for (let i = 3; i < raw.length; i += 4) raw[i] = Math.round(raw[i]! * WATERMARK_OPACITY);
  const faded = await sharp(raw, { raw: { width: li.width, height: li.height, channels: 4 } }).png().toBuffer();

  const left = Math.max(0, info.width - li.width - margin);
  const top = Math.max(0, info.height - li.height - margin);
  const out = await sharp(upright)
    .composite([{ input: faded, left, top }])
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: 88, mozjpeg: true })
    .toBuffer();
  return { content: new Uint8Array(out), contentType: 'image/jpeg' };
}

/** The file name a watermarked photo goes out under: same name, .jpg */
export const watermarkedName = (name: string) => `${(name || 'photo').replace(/\.[^./\\]+$/, '')}.jpg`;
