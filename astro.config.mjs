import { defineConfig } from 'astro/config';
import { loadEnv } from 'vite';
import { mkdir, readFile, writeFile } from 'node:fs/promises';

// Dev only: also serves /.netlify/functions/pax-booths from a JSON file. Serves /.netlify/functions/pax-schedule by running the real function against copies of the private
// iCal feeds (URLs from .env) cached in node_modules/.cache/pax-ics. Add ?refresh to the function URL to re-pull.
// Sample interview slots (Eastern, UTC-5) for today and the next three days, used while the real feed is empty.
const mockDesc = '<b>Booked by</b>\\nJordan Lee\\njordan@example.com\\n<br><b>Preferred Guest</b>\\nSam and Kristin\\n<br><b>Topic for Interview</b>\\nHow tabletop games help with anxiety.\\n<br><p>Book a 20-minute media interview at PAX Unplugged 2026.</p><p>Please include your outlet and topics of interest.<br><br>Sam is UNAVAILABLE: SUNDAY 12-2</p>';
const mockSlots = () => {
  const pad = (n) => String(n).padStart(2, '0');
  const events = [];
  for (let d = 0; d < 4; d++) {
    const day = new Date(Date.now() + d * 864e5);
    for (const [h, m] of [[10, 0], [10, 30], [11, 0], [14, 0], [14, 30]]) {
      const start = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), h + 5, m));
      const end = new Date(start.getTime() + 30 * 6e4);
      const f = (x) => `${x.getUTCFullYear()}${pad(x.getUTCMonth() + 1)}${pad(x.getUTCDate())}T${pad(x.getUTCHours())}${pad(x.getUTCMinutes())}00Z`;
      events.push(`BEGIN:VEVENT\nSUMMARY:Interview slot (mock)\nDTSTART:${f(start)}\nDTEND:${f(end)}\nURL:https://calendar.google.com/calendar/appointments/schedules/mock${d === 0 && h === 10 ? `\nDESCRIPTION:${mockDesc}` : ''}\nEND:VEVENT`);
    }
  }
  return `BEGIN:VCALENDAR\n${events.join('\n')}\nEND:VCALENDAR`;
};

const paxScheduleDev = () => ({
  name: 'pax-schedule-dev',
  hooks: {
    'astro:server:setup': ({ server }) => {
      const env = loadEnv('development', process.cwd(), '');
      const feeds = { team: env.PAX_ICS_URL, slots: env.PAX_SLOTS_ICS_URL };
      const dir = new URL('./node_modules/.cache/pax-ics/', import.meta.url);

      server.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url, 'http://x');
        const feed = url.pathname.match(/^\/__pax-ics\/(team|slots)$/)?.[1];

        if (feed) {
          const file = new URL(`${feed}.ics`, dir);
          let text = await readFile(file, 'utf8').catch(() => '');
          if (!text && feeds[feed]) {
            text = await (await fetch(feeds[feed])).text();
            await mkdir(dir, { recursive: true });
            await writeFile(file, text);
          }
          if (feed === 'slots' && !text.includes('BEGIN:VEVENT')) text = mockSlots();
          res.setHeader('Content-Type', 'text/calendar');
          return res.end(text);
        }

        if (url.pathname === '/.netlify/functions/pax-booths') {
          const file = new URL('./node_modules/.cache/pax-booths.json', import.meta.url);
          const data = JSON.parse(await readFile(file, 'utf8').catch(() => '{}'));
          const store = {
            list: async () => Object.keys(data),
            get: async (k) => data[k] ?? null,
            set: async (k, v) => { data[k] = v; await writeFile(file, JSON.stringify(data)); },
            delete: async (k) => { delete data[k]; await writeFile(file, JSON.stringify(data)); },
          };
          const chunks = [];
          for await (const c of req) chunks.push(c);
          const request = new Request(`http://${req.headers.host}${req.url}`, { method: req.method, body: req.method === 'GET' ? undefined : Buffer.concat(chunks) });
          const { handleBooths } = await server.ssrLoadModule('/src/lib/booths.ts');
          const out = await handleBooths(request, store);
          res.statusCode = out.status;
          res.setHeader('Content-Type', 'application/json');
          return res.end(await out.text());
        }

        if (url.pathname === '/.netlify/functions/pax-schedule') {
          if (url.searchParams.has('refresh')) {
            for (const k of Object.keys(feeds)) await writeFile(new URL(`${k}.ics`, dir), '').catch(() => {});
          }
          const base = `http://${req.headers.host}/__pax-ics`;
          if (feeds.team) process.env.PAX_ICS_URL = `${base}/team`;
          if (feeds.slots) process.env.PAX_SLOTS_ICS_URL = `${base}/slots`;
          const { default: handler } = await server.ssrLoadModule('/netlify/functions/pax-schedule.mjs');
          const out = await handler();
          res.statusCode = out.status;
          res.setHeader('Content-Type', 'application/json');
          return res.end(await out.text());
        }
        next();
      });
    },
  },
});

export default defineConfig({
  site: 'https://futurefullstories.com',
  integrations: [paxScheduleDev()],
});
