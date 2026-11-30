import fs from 'fs/promises';
import path from 'path';
import { NextResponse } from 'next/server';
import { getCurrentUser } from '@/server/auth/current-user';
import { parseGuide, type GuideTopic } from '@/domain/usage-assistant';

/**
 * The user manual split into topics, for the "ถามวิธีใช้งาน" chat. The browser searches them
 * itself, so typing a question needs no further requests and no AI service.
 */

let cached: { mtimeMs: number; topics: GuideTopic[] } | null = null;

async function loadTopics(): Promise<GuideTopic[]> {
  const file = path.join(process.cwd(), 'docs', 'ktec-usage-guide.html');
  const stat = await fs.stat(file);
  if (!cached || cached.mtimeMs !== stat.mtimeMs) {
    cached = { mtimeMs: stat.mtimeMs, topics: parseGuide(await fs.readFile(file, 'utf8')) };
  }
  return cached.topics;
}

export async function GET() {
  const user = await getCurrentUser();
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  try {
    return NextResponse.json({ topics: await loadTopics() }, { headers: { 'Cache-Control': 'private, max-age=600' } });
  } catch {
    return NextResponse.json({ error: 'ยังเปิดคู่มือไม่ได้ กรุณาลองใหม่อีกครั้ง' }, { status: 500 });
  }
}
