export interface CalendarEvent {
  uid: string;
  start: number;
  end: number;
  title: string;
  text: string;
  place: string;
}

const stamp = (t: number) => new Date(t).toISOString().replace(/[-:]|\.\d+/g, '');
const escape = (t: string) => t.replace(/[\\;,]/g, '\\$&').replace(/\n/g, '\\n');

/** RFC 5545: satır en çok 75 bayt; uzun satır, boşlukla başlayan satırda sürer. */
function fold(line: string): string {
  const enc = new TextEncoder();
  const out: string[] = [];
  let cur = '';
  let n = 0;
  for (const ch of line) {
    const b = enc.encode(ch).length;
    if (n + b > 75) {
      out.push(cur);
      cur = ' ';
      n = 1;
    }
    cur += ch;
    n += b;
  }
  return [...out, cur].join('\r\n');
}

/** Her olaydan 10 dakika önce uyaran iCalendar dosyası. */
export function calendar(events: CalendarEvent[], now: number): string {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Uydu Izleyici//TR',
    'CALSCALE:GREGORIAN',
    ...events.flatMap((e) => [
      'BEGIN:VEVENT',
      `UID:${e.uid}`,
      `DTSTAMP:${stamp(now)}`,
      `DTSTART:${stamp(e.start)}`,
      `DTEND:${stamp(Math.max(e.end, e.start + 1000))}`,
      `SUMMARY:${escape(e.title)}`,
      `DESCRIPTION:${escape(e.text)}`,
      `LOCATION:${escape(e.place)}`,
      'BEGIN:VALARM',
      'ACTION:DISPLAY',
      `DESCRIPTION:${escape(e.title)}`,
      'TRIGGER:-PT10M',
      'END:VALARM',
      'END:VEVENT',
    ]),
    'END:VCALENDAR',
  ].map(fold).join('\r\n') + '\r\n';
}
