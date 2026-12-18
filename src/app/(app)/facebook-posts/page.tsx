import { getDb } from '@/db/client';
import { requireUser } from '@/server/auth/current-user';
import { canManageFacebookPosts, isFacebookConfigured, listFacebookPosts, MAX_PHOTOS_PER_POST } from '@/server/services/facebook-posts';
import { FacebookPostsClient } from './facebook-posts-client';

export default async function FacebookPostsPage() {
  const actor = await requireUser();
  if (!canManageFacebookPosts(actor)) {
    return <div className="p-8 text-sm text-slate-600">หน้านี้สำหรับผู้ดูแลระบบหรือเจ้าของบริษัทเท่านั้น</div>;
  }
  const db = await getDb();
  const posts = await listFacebookPosts(db, actor);
  return <FacebookPostsClient posts={posts} configured={isFacebookConfigured()} maxPhotos={MAX_PHOTOS_PER_POST} />;
}
