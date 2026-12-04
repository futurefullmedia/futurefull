// Schedule for the /pax hub, from two private Google Calendars. Their secret iCal addresses (Calendar settings >
// Integrate calendar > Secret address in iCal format) live in env vars so the links never reach the browser:
//   PAX_ICS_URL        internal team calendar   -> kind "team"
//   PAX_SLOTS_ICS_URL  interview slots calendar -> kind "slots"
import { parseEvents } from '../../src/lib/calendar.ts';

const sources = [
  { kind: 'team', env: 'PAX_ICS_URL' },
  { kind: 'slots', env: 'PAX_SLOTS_ICS_URL' },
];

export default async () => {
  // Keep events that ended since the start of today (Eastern), so the current day stays complete.
  const todayET = new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });
  const since = new Date(`${todayET}T00:00:00-05:00`);

  const configured = sources.filter((s) => process.env[s.env]);
  if (!configured.length) return Response.json({ error: 'No calendar URLs are set' }, { status: 500 });

  const errors = [];
  const batches = await Promise.all(
    configured.map(async ({ kind, env }) => {
      try {
        const res = await fetch(process.env[env]);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return parseEvents(await res.text(), since).map((e) => ({
          ...e,
          // Booked appointments land on the team calendar with the booker's answers in the description.
          kind: kind === 'slots' || e.desc.fields.some((f) => /^booked by$/i.test(f.label)) ? 'slots' : kind,
        }));
      } catch (err) {
        console.error(`[pax-schedule] ${env} failed:`, err);
        errors.push(kind);
        return [];
      }
    }),
  );

  const events = batches
    .flat()
    .filter((e) => !e.allDay)
    .filter((e, i, all) => all.findIndex((o) => o.kind === e.kind && o.title === e.title && +o.start === +e.start) === i)
    .sort((a, b) => a.start - b.start)
    .slice(0, 100)
    .map(({ title, start, end, address, url, kind, desc }) => ({ title, start, end, address, url, kind, desc: kind === 'slots' ? desc : undefined }));

  return Response.json({ events, errors }, { headers: { 'Cache-Control': 'private, max-age=60' } });
};
