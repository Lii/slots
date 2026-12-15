import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { ConflictError, NotFoundError, type Booking, type Store } from "./store";
import { addDays, formatTime, isDate, localMoment, parseTime, type Moment } from "./time";

const PAGE = new URL("../public/index.html", import.meta.url);
const MAX_BODY = 16 * 1024;
const HORIZON_DAYS = 90;
const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export interface AppOptions {
  businessName?: string;
  // Injected so tests can pin what "today" and "now" mean.
  now?: () => Date;
}

type Body = Record<string, unknown>;
type Fields = Record<string, string>;

class HttpError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

class ValidationError extends Error {
  constructor(public readonly fields: Fields) {
    super("validation failed");
  }
}

function send(res: ServerResponse, status: number, type: string, body: string | Buffer): void {
  res.writeHead(status, { "content-type": `${type}; charset=utf-8`, "x-content-type-options": "nosniff" });
  res.end(body);
}

function json(res: ServerResponse, status: number, body: unknown): void {
  send(res, status, "application/json", JSON.stringify(body));
}

async function readJson(req: IncomingMessage): Promise<Body> {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > MAX_BODY) throw new HttpError(413, "request body is too large");
  }
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    throw new HttpError(400, "body must be valid JSON");
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw new HttpError(400, "body must be a JSON object");
  return body as Body;
}

// Each reader records a problem in `fields` and returns a harmless placeholder,
// so one response can list everything that is wrong.
function text(value: unknown, field: string, max: number, fields: Fields): string {
  if (typeof value !== "string" || value.trim() === "") {
    fields[field] = "is required";
    return "";
  }
  if (value.trim().length > max) {
    fields[field] = `must be at most ${max} characters`;
    return "";
  }
  return value.trim();
}

function whole(value: unknown, field: string, min: number, max: number, fields: Fields): number {
  const parsed = typeof value === "string" && /^\d{1,9}$/.test(value) ? Number(value) : value;
  if (typeof parsed !== "number" || !Number.isInteger(parsed) || parsed < min || parsed > max) {
    fields[field] = `must be a whole number from ${min} to ${max}`;
    return min;
  }
  return parsed;
}

function clock(value: unknown, field: string, fields: Fields): number {
  const minutes = typeof value === "string" ? parseTime(value) : null;
  if (minutes === null) fields[field] = "must be a time like 09:30";
  return minutes ?? 0;
}

function day(value: unknown, field: string, fields: Fields): string {
  if (typeof value !== "string" || !isDate(value)) {
    fields[field] = "must be a date like 2026-01-31";
    return "";
  }
  return value;
}

function check(fields: Fields): void {
  if (Object.keys(fields).length > 0) throw new ValidationError(fields);
}

function view(booking: Booking): Booking & { time: string; endTime: string } {
  return { ...booking, time: formatTime(booking.start), endTime: formatTime(booking.end) };
}

// Build the HTTP server around a store. The caller decides when to listen.
export function createApp(store: Store, options: AppOptions = {}): Server {
  const businessName = options.businessName ?? "Your Business";
  const moment = (): Moment => localMoment(options.now?.() ?? new Date());

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");
    const { pathname } = url;
    const method = req.method ?? "GET";
    const expect = (...allowed: string[]): void => {
      if (!allowed.includes(method)) throw new HttpError(405, "method not allowed");
    };
    const now = moment();
    const horizon = addDays(now.date, HORIZON_DAYS);
    const fields: Fields = {};

    if (pathname === "/") {
      expect("GET");
      return send(res, 200, "text/html", await readFile(PAGE));
    }

    if (pathname === "/api/info") {
      expect("GET");
      return json(res, 200, { businessName, today: now.date, horizon });
    }

    if (pathname === "/api/services") {
      expect("GET", "POST");
      if (method === "GET") return json(res, 200, store.listServices());
      const body = await readJson(req);
      const service = {
        name: text(body.name, "name", 80, fields),
        minutes: whole(body.minutes, "minutes", 5, 480, fields),
        priceCents: whole(body.priceCents, "priceCents", 0, 10_000_000, fields),
      };
      if (!("minutes" in fields) && service.minutes % 5 !== 0) fields.minutes = "must be a multiple of 5";
      check(fields);
      return json(res, 201, store.createService(service));
    }

    if (pathname === "/api/hours") {
      expect("GET", "POST");
      if (method === "POST") {
        const body = await readJson(req);
        const weekdayIndex = whole(body.weekday, "weekday", 0, 6, fields);
        if (body.closed === true) {
          check(fields);
          store.setHours(weekdayIndex, null);
        } else {
          const open = clock(body.open, "open", fields);
          const close = clock(body.close, "close", fields);
          if (!("open" in fields) && !("close" in fields) && close <= open) fields.close = "must be after opening time";
          check(fields);
          store.setHours(weekdayIndex, { open, close });
        }
      }
      const hours = store.listHours().map((entry) => ({
        weekday: entry.weekday,
        open: formatTime(entry.open),
        close: formatTime(entry.close),
      }));
      return json(res, 200, hours);
    }

    if (pathname === "/api/slots") {
      expect("GET");
      const serviceId = whole(url.searchParams.get("serviceId"), "serviceId", 1, Number.MAX_SAFE_INTEGER, fields);
      const date = day(url.searchParams.get("date"), "date", fields);
      check(fields);
      const slots = date > horizon ? [] : store.slots(serviceId, date, now);
      return json(res, 200, { date, slots: slots.map(formatTime) });
    }

    if (pathname === "/api/bookings") {
      expect("GET", "POST");
      if (method === "GET") {
        const date = day(url.searchParams.get("date"), "date", fields);
        check(fields);
        return json(res, 200, store.listBookings(date).map(view));
      }
      const body = await readJson(req);
      const booking = {
        serviceId: whole(body.serviceId, "serviceId", 1, Number.MAX_SAFE_INTEGER, fields),
        date: day(body.date, "date", fields),
        start: clock(body.time, "time", fields),
        name: text(body.name, "name", 120, fields),
        email: text(body.email, "email", 200, fields),
      };
      if (!("email" in fields) && !EMAIL.test(booking.email)) fields.email = "must be an email address";
      if (!("date" in fields) && booking.date > horizon) fields.date = `must be within the next ${HORIZON_DAYS} days`;
      check(fields);
      return json(res, 201, view(store.book(booking, now)));
    }

    const cancel = /^\/api\/bookings\/(\d{1,15})\/cancel$/.exec(pathname);
    if (cancel) {
      expect("POST");
      return json(res, 200, view(store.cancel(Number(cancel[1]))));
    }

    throw new HttpError(404, "not found");
  }

  return createServer((req, res) => {
    route(req, res).catch((error: unknown) => {
      if (error instanceof ValidationError) return json(res, 400, { error: error.message, fields: error.fields });
      if (error instanceof HttpError) return json(res, error.status, { error: error.message });
      if (error instanceof NotFoundError) return json(res, 404, { error: error.message });
      if (error instanceof ConflictError) return json(res, 409, { error: error.message });
      console.error(error);
      json(res, 500, { error: "internal server error" });
    });
  });
}
