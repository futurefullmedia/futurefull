// Shared booth checklist for the /pax hub, stored in Netlify Blobs (one blob per booth).
import { getStore } from '@netlify/blobs';
import { handleBooths } from '../../src/lib/booths.ts';

export default async (req) => {
  const blobs = getStore({ name: 'pax-booths', consistency: 'strong' });
  return handleBooths(req, {
    list: async () => (await blobs.list()).blobs.map((b) => b.key),
    get: (key) => blobs.get(key, { type: 'json' }),
    set: (key, value) => blobs.setJSON(key, value),
    delete: (key) => blobs.delete(key),
  });
};
