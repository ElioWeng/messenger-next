import { ensureSeed } from '@/scripts/seed';
import { json, requireUser } from '@/lib/http';


// POST /api/seed — (re)run the local demo seeder. Local dev only.
// Route A: requires login; unauthenticated calls get 401. Seeding itself
// is also gated by SEED_DEMO=true in scripts/seed.ts.
export async function POST() {
  const u = await requireUser();
  if (u instanceof Response) return u;
  await ensureSeed();
  return json({ ok: true });
}
