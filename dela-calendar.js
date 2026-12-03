import ical from "node-ical";

const refreshInterval = 5 * 60_000;
const maxFeedBytes = 2 * 1024 * 1024;
const yandexHosts = new Set(["calendar.yandex.ru", "calendar.yandex.com"]);
let cached;
let pending;
let lastAttempt = 0;
let failed = false;

export function upcomingMeetings(feed, from = new Date()) {
  if (!/^BEGIN:VCALENDAR\s*$/im.test(feed)) throw new Error("Invalid iCalendar feed");

  const to = new Date(from.getTime() + 7 * 24 * 60 * 60_000);
  return Object.values(ical.sync.parseICS(feed))
    .filter((event) => event.type === "VEVENT" && event.start && event.status !== "CANCELLED")
    .flatMap((event) => ical.expandRecurringEvent(event, { from, to, expandOngoing: true }))
    .filter((instance) => instance.event?.status !== "CANCELLED")
    .sort((a, b) => a.start - b.start)
    .map((instance) => ({
      title: String(instance.summary?.val ?? instance.summary ?? "").trim() || "Встреча",
      start: instance.start.toISOString(),
      end: instance.end.toISOString(),
      allDayDate: instance.isFullDay
        ? new Intl.DateTimeFormat("en-CA", { timeZone: instance.start.tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(instance.start)
        : null,
    }));
}

async function downloadCalendar(value) {
  const url = new URL(value);
  if (url.protocol !== "https:" || !yandexHosts.has(url.hostname) || url.port || url.username || url.password) {
    throw new Error("Invalid Yandex Calendar URL");
  }

  const response = await fetch(url, { signal: AbortSignal.timeout(8000), redirect: "error" });
  if (!response.ok || !response.body) throw new Error("Calendar download failed");

  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > maxFeedBytes) throw new Error("Calendar feed too large");
    chunks.push(chunk);
  }
  return upcomingMeetings(Buffer.concat(chunks).toString("utf8"));
}

export async function getCalendar(refresh = false) {
  const url = process.env.DELA_YANDEX_CALENDAR_ICAL_URL?.trim();
  if (!url) return { status: "unconfigured", events: [] };

  if (!pending && Date.now() - lastAttempt >= (refresh ? 15_000 : refreshInterval)) {
    lastAttempt = Date.now();
    pending = downloadCalendar(url).then((events) => {
      cached = events;
      failed = false;
    }).catch(() => {
      failed = true;
    }).finally(() => {
      pending = undefined;
    });
  }
  await pending;

  const now = new Date().toISOString();
  return {
    status: failed ? (cached ? "stale" : "unavailable") : "ready",
    events: (cached ?? []).filter((event) => event.end > now || event.start >= now),
  };
}
