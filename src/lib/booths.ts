// Shared booth checklist for the /pax hub. One record per booth (keyed by its id) so edits to different booths
// never overwrite each other. The store is a thin interface: Netlify Blobs in production, a JSON file in dev.

export type Booth = { id: string; name: string; booth: string; done: boolean; t: number };
export type Store = {
  list(): Promise<string[]>;
  get(key: string): Promise<Booth | null>;
  set(key: string, value: Booth): Promise<void>;
  delete(key: string): Promise<void>;
};

const MAX_BOOTHS = 300;
const clean = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const validId = (v: unknown): v is string => typeof v === 'string' && /^[a-z0-9]{6,40}$/.test(v);

const readAll = async (store: Store) => {
  const items = await Promise.all((await store.list()).map((k) => store.get(k)));
  return items.filter((b): b is Booth => !!b);
};

export async function handleBooths(req: Request, store: Store): Promise<Response> {
  const headers = { 'Cache-Control': 'no-store' };
  const fail = (error: string, status: number) => Response.json({ error }, { status, headers });
  try {
    if (req.method === 'POST') {
      const op = await req.json();
      if (op.op === 'add') {
        const b = op.booth ?? {};
        const name = clean(b.name, 100);
        if (!validId(b.id) || !name) return fail('invalid booth', 400);
        if ((await store.list()).length >= MAX_BOOTHS) return fail('list is full', 409);
        await store.set(b.id, { id: b.id, name, booth: clean(b.booth, 20), done: !!b.done, t: Number(b.t) || Date.now() });
      } else if (op.op === 'set') {
        if (!validId(op.id)) return fail('invalid id', 400);
        const existing = await store.get(op.id);
        if (existing) await store.set(op.id, { ...existing, done: !!op.done });
      } else if (op.op === 'remove') {
        if (!validId(op.id)) return fail('invalid id', 400);
        await store.delete(op.id);
      } else if (op.op === 'clearDone') {
        await Promise.all((await readAll(store)).filter((b) => b.done).map((b) => store.delete(b.id)));
      } else {
        return fail('unknown op', 400);
      }
    } else if (req.method !== 'GET') {
      return fail('method not allowed', 405);
    }
    return Response.json({ booths: await readAll(store) }, { headers });
  } catch (err) {
    if (err instanceof SyntaxError) return fail('invalid json', 400);
    console.error('[pax-booths]', err);
    return fail('server error', 500);
  }
}
