import ical from "node-ical";

const refreshInterval = 5 * 60_000;
const maxFeedBytes = 2 * 1024 * 1024;
const yandexHosts = new Set(["calendar.yandex.ru", "calendar.yandex.com", "calendar.360.yandex.ru"]);
let cached;
let pending;
let lastAttempt = 0;
let failure;
const moscowDay = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Moscow", year: "numeric", month: "2-digit", day: "2-digit" });

function startOfMoscowDay(date) {
  return new Date(`${moscowDay.format(date)}T00:00:00+03:00`);
}

export function upcomingMeetings(feed, from = new Date()) {
  feed = feed.replace(/^\uFEFF/, "");
  if (!/^BEGIN:VCALENDAR\s*$/im.test(feed)) throw new Error("Invalid iCalendar feed");

  const dayStart = startOfMoscowDay(from);
  const to = new Date(from.getTime() + 7 * 24 * 60 * 60_000);
  return Object.values(ical.sync.parseICS(feed))
    .filter((event) => event.type === "VEVENT" && event.start && event.status !== "CANCELLED")
    .flatMap((event) => ical.expandRecurringEvent(event, { from: dayStart, to, expandOngoing: true }))
    .filter((instance) => instance.event?.status !== "CANCELLED")
    .sort((a, b) => a.start - b.start)
    .map((instance) => {
      const allDay = instance.isFullDay
        ? new Intl.DateTimeFormat("en-CA", { timeZone: instance.start.tz, year: "numeric", month: "2-digit", day: "2-digit" })
        : null;
      return {
        title: String(instance.summary?.val ?? instance.summary ?? "").trim() || "Встреча",
        start: instance.start.toISOString(),
        end: instance.end.toISOString(),
        allDayDate: allDay?.format(instance.start) ?? null,
        allDayEndDate: allDay?.format(instance.end) ?? null,
      };
    });
}

class CalendarError extends Error {}

async function fetchCalendar(url) {
  const signal = AbortSignal.timeout(15000);
  for (let hop = 0; hop < 4; hop += 1) {
    if (url.protocol !== "https:" || !yandexHosts.has(url.hostname) || url.port || url.username || url.password) {
      throw new CalendarError("К-АДРЕС");
    }
    const response = await fetch(url, { signal, redirect: "manual" });
    if (response.ok && response.body) return response;
    const location = response.headers.get("location");
    await response.body?.cancel();
    if (![301, 302, 303, 307, 308].includes(response.status) || !location) {
      throw new CalendarError(`К-HTTP-${response.status}`);
    }
    url = new URL(location, url);
  }
  throw new CalendarError("К-ПЕРЕНАПРАВЛЕНИЕ");
}

async function downloadCalendar(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new CalendarError("К-АДРЕС");
  }
  const response = await fetchCalendar(url);
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > maxFeedBytes) throw new CalendarError("К-РАЗМЕР");
    chunks.push(chunk);
  }
  try {
    return upcomingMeetings(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new CalendarError("К-ФОРМАТ");
  }
}

export async function getCalendar(refresh = false) {
  const url = process.env.DELA_YANDEX_CALENDAR_ICAL_URL?.trim();
  if (!url) return { status: "unconfigured", events: [] };

  if (!pending && Date.now() - lastAttempt >= (refresh ? 15_000 : refreshInterval)) {
    lastAttempt = Date.now();
    pending = downloadCalendar(url).then((events) => {
      cached = events;
      failure = undefined;
    }).catch((error) => {
      failure = error instanceof CalendarError ? error.message
        : error.name === "TimeoutError" ? "К-ТАЙМАУТ" : "К-СЕТЬ";
      console.warn("Yandex Calendar sync:", failure);
    }).finally(() => {
      pending = undefined;
    });
  }
  await pending;

  const dayStart = startOfMoscowDay(new Date()).toISOString();
  return {
    status: failure ? (cached ? "stale" : "unavailable") : "ready",
    diagnostic: failure,
    events: (cached ?? []).filter((event) => event.end > dayStart || event.start >= dayStart),
  };
}
