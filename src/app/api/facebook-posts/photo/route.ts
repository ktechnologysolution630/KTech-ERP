import { NextResponse, type NextRequest } from 'next/server';
import { getDb } from '@/db/client';
import { DomainError } from '@/domain/errors';
import { getCurrentUser } from '@/server/auth/current-user';
import { watermarkedPostPhoto } from '@/server/services/facebook-posts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** One photo of a Facebook post with the company watermark, as a download for posting by hand */
export async function GET(req: NextRequest) {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  const post = req.nextUrl.searchParams.get('post') ?? '';
  const id = req.nextUrl.searchParams.get('id') ?? '';
  if (!UUID.test(post) || !UUID.test(id)) return NextResponse.json({ error: 'Invalid photo' }, { status: 400 });
  try {
    const photo = await watermarkedPostPhoto(await getDb(), user, post, id);
    const download = req.nextUrl.searchParams.get('download') === '1';
    return new NextResponse(new Uint8Array(photo.content), {
      headers: {
        'Content-Type': photo.contentType,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, max-age=600',
        ...(download ? { 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(photo.name)}` } : {}),
      },
    });
  } catch (err) {
    if (err instanceof DomainError) return NextResponse.json({ error: err.message }, { status: err.status });
    console.error('Facebook watermarked photo failed', err);
    return NextResponse.json({ error: 'ใส่ลายน้ำรูปนี้ไม่สำเร็จ' }, { status: 500 });
  }
}
