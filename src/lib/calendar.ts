// Reads the public "Futurefull Public" Google Calendar at build time.
// Convention: location = venue (IRL) or platform/link (URL); the event's URL field = RSVP/watch link.

const ICS_URL =
  'https://calendar.google.com/calendar/ical/c_9d63b2492883784bf5876fcf42579d329451daa53a06314fabb8a7e1f59031d1%40group.calendar.google.com/public/basic.ics';

export type Described = { fields: { label: string; value: string }[]; about: string };

const plain = (s: string) =>
  s.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&').trim();

// Google booking descriptions: "<b>Label</b>" lines each followed by their value lines up to a blank line
// (the booker's answers), then the schedule's own text. Input has <br> and </p> already turned into newlines.
export function describe(raw: string): Described {
  const fields: Described['fields'] = [];
  const about: string[] = [];
  let cur: Described['fields'][number] | null = null;
  for (const line of raw.split('\n')) {
    const label = line.match(/^\s*<b>(.+?)<\/b>\s*$/i)?.[1];
    const text = plain(line);
    if (label) { cur = { label: plain(label), value: '' }; fields.push(cur); }
    else if (!text) cur = null;
    else if (cur) cur.value += (cur.value ? '\n' : '') + text;
    else about.push(text);
  }
  return { fields: fields.filter((f) => f.value), about: about.join('\n') };
}

export type CalEvent = {
  title: string;
  start: Date;
  end: Date;
  venue: string;
  address: string; // the full LOCATION, lines joined with commas
  allDay: boolean; // date-only DTSTART; the ICS end date is exclusive, so the last day is end - 1
  kind: 'irl' | 'url';
  lfg: boolean; // title tagged [LFG]: the artist-development track (Looking For Group)
  url: string;
  blurb: string;
  desc: Described; // description split into bold-labelled fields and free text (used by the private PAX schedule)
  cta: string; // button label from a "CTA: …" line in the description; empty = default (RSVP / Join)
};

const unescapeText = (v: string) =>
  v.replace(/\\n/gi, '\n').replace(/\\,/g, ',').replace(/\\;/g, ';').replace(/\\\\/g, '\\');

// Offset (ms) of `tz` from UTC at the given instant.
const tzOffset = (at: number, tz: string) => {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' })
      .formatToParts(new Date(at)).map((x) => [x.type, +x.value]),
  );
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(at / 1000) * 1000;
};

// 20261026T220000Z (UTC), 20261026T170000 with TZID=America/New_York (or no zone: the calendar's own, Eastern),
// or 20261026 (all-day) -> Date
const parseDate = (v: string, tzid = 'America/New_York') => {
  const m = v.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?/);
  if (!m) return new Date(NaN);
  const [, y, mo, d, h = '12', mi = '00', s = '00', z] = m;
  const utc = Date.UTC(+y, +mo - 1, +d, +h, +mi, +s);
  if (z || m[4] === undefined) return new Date(utc);
  try {
    // Two passes so times near a daylight-saving change land on the right offset.
    const guess = utc - tzOffset(utc, tzid);
    return new Date(utc - tzOffset(guess, tzid));
  } catch {
    return new Date(utc);
  }
};

// Empty, a link, or a platform name = URL; anything else (a venue or address) = IRL.
const isURL = (loc: string) => !loc || /^https?:|online|virtual|zoom|twitch|youtube|discord|stream/i.test(loc);

export async function getEvents(): Promise<CalEvent[]> {
  let raw: string;
  try {
    const res = await fetch(ICS_URL);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    raw = await res.text();
  } catch (err) {
    console.warn('[calendar] fetch failed, rendering with no events:', err);
    return [];
  }
  return parseEvents(raw);
}

// Parses ICS text into events that haven't ended by `since`, sorted by start.
export function parseEvents(raw: string, since = new Date()): CalEvent[] {
  const unfolded = raw.replace(/\r\n/g, '\n').replace(/\n[ \t]/g, '');
  const events: CalEvent[] = [];

  for (const block of unfolded.split('BEGIN:VEVENT').slice(1)) {
    const f: Record<string, string> = {};
    for (const line of block.split('\n')) {
      const m = line.match(/^([A-Z-]+)((?:;[^:]*)?):(.*)$/);
      if (m && ['SUMMARY', 'DTSTART', 'DTEND', 'LOCATION', 'URL', 'DESCRIPTION'].includes(m[1])) {
        f[m[1]] = unescapeText(m[3]);
        const tzid = m[2].match(/;TZID=([^;:]+)/i)?.[1];
        if (tzid) f[`${m[1]}_TZ`] = tzid;
      }
    }
    if (!f.DTSTART) continue;
    const start = parseDate(f.DTSTART, f.DTSTART_TZ);
    const end = f.DTEND ? parseDate(f.DTEND, f.DTEND_TZ ?? f.DTSTART_TZ) : start;
    if (end < since) continue;

    // A line like "CTA: Sign up" sets the button label and is kept out of the public blurb.
    const ctaLine = /^[ \t]*CTA:[ \t]*(.+?)[ \t]*$/im;
    // Descriptions saved as HTML use <br> / </p> for line breaks, so turn those into newlines first.
    const raw = (f.DESCRIPTION ?? '').replace(/<br\s*\/?>|<\/(?:p|div|li)>/gi, '\n');
    const cta = raw.match(ctaLine)?.[1]?.replace(/<[^>]*>/g, '').trim() ?? '';
    const description = raw.replace(new RegExp(ctaLine.source, 'gim'), '');
    const location = f.LOCATION ?? '';
    events.push({
      title: (f.SUMMARY ?? '').replace(/^\[\w+\]\s*/, ''),
      cta,
      desc: describe(description),
      allDay: /^\d{8}$/.test(f.DTSTART),
      lfg: /^\[lfg\]/i.test(f.SUMMARY ?? ''),
      start,
      end,
      venue: location.split('\n')[0],
      address: location.split('\n').map((l) => l.trim()).filter(Boolean).join(', '),
      kind: isURL(location) ? 'url' : 'irl',
      url: f.URL || description.match(/https?:\/\/\S+/)?.[0] || '',
      // Google appointment schedules append "----( Video Call )----", the booking link, and "---===---".
      blurb: description
        .replace(/<[^>]*>/g, ' ')
        .replace(/-{2,}\s*\([^)]*\)\s*-{2,}/g, ' ')
        .replace(/[-=]{3,}/g, ' ')
        .replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim(),
    });
  }

  return events.sort((a, b) => a.start.getTime() - b.start.getTime());
}

const tz = 'America/New_York';
export const fmt = {
  month: (d: Date) => d.toLocaleString('en-US', { month: 'short', timeZone: tz }),
  day: (d: Date) => d.toLocaleString('en-US', { day: 'numeric', timeZone: tz }),
  time: (d: Date) => d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: tz }),
  short: (d: Date) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: tz }),
};

// Date block and time line for an event, showing ranges: "4–6" / "DEC–JAN", "7:00 AM – 5:00 PM".
// All-day events have an exclusive end date in the ICS, so the last day is end - 1.
export const eventSpan = (e: CalEvent) => {
  const last = e.allDay ? new Date(e.end.getTime() - 864e5) : e.end;
  const sameMonth = fmt.month(e.start) === fmt.month(last);
  const sameDay = sameMonth && fmt.day(e.start) === fmt.day(last);
  const single = sameDay || last < e.start;
  return {
    month: sameMonth ? fmt.month(e.start) : `${fmt.month(e.start)}–${fmt.month(last)}`,
    day: single ? fmt.day(e.start) : `${fmt.day(e.start)}–${fmt.day(last)}`,
    range: !single,
    time: e.allDay ? 'All day' : e.end > e.start ? `${fmt.time(e.start)} – ${fmt.time(e.end)}` : fmt.time(e.start),
  };
};

// Google Maps directions by transit to an IRL event's location. Empty for URL events, no location, or "TBD".
export const transitUrl = (e: CalEvent) =>
  e.kind === 'irl' && e.address && !/^(tbd|tba)\b/i.test(e.address)
    ? `https://www.google.com/maps/dir/?api=1&travelmode=transit&destination=${encodeURIComponent(e.address)}`
    : '';
