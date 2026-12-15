import { DatabaseSync } from "node:sqlite";
import { availableSlots, type Interval } from "./slots";
import { weekday, type Moment } from "./time";

export interface Service {
  id: number;
  name: string;
  minutes: number;
  priceCents: number;
}

export interface Hours {
  weekday: number;
  open: number;
  close: number;
}

export interface NewBooking {
  serviceId: number;
  date: string;
  start: number;
  name: string;
  email: string;
}

export interface Booking extends NewBooking {
  id: number;
  serviceName: string;
  end: number;
  status: "booked" | "cancelled";
}

export class NotFoundError extends Error {}
export class ConflictError extends Error {}

// Start times are offered every quarter of an hour.
export const STEP = 15;

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS services (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    minutes INTEGER NOT NULL CHECK (minutes BETWEEN 5 AND 480),
    price_cents INTEGER NOT NULL CHECK (price_cents >= 0)
  );
  CREATE TABLE IF NOT EXISTS hours (
    weekday INTEGER PRIMARY KEY CHECK (weekday BETWEEN 0 AND 6),
    open_min INTEGER NOT NULL CHECK (open_min >= 0),
    close_min INTEGER NOT NULL CHECK (close_min <= 1440),
    CHECK (close_min > open_min)
  );
  CREATE TABLE IF NOT EXISTS bookings (
    id INTEGER PRIMARY KEY,
    service_id INTEGER NOT NULL REFERENCES services (id),
    date TEXT NOT NULL,
    start_min INTEGER NOT NULL,
    end_min INTEGER NOT NULL CHECK (end_min > start_min),
    name TEXT NOT NULL,
    email TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'booked' CHECK (status IN ('booked', 'cancelled'))
  );
  CREATE INDEX IF NOT EXISTS bookings_by_day ON bookings (date, status);
  CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY);
`;

const SERVICE_COLUMNS = "id, name, minutes, price_cents AS priceCents";
const BOOKING_QUERY = `
  SELECT b.id, b.service_id AS serviceId, s.name AS serviceName, b.date, b.start_min AS start,
         b.end_min AS "end", b.name, b.email, b.status
  FROM bookings b JOIN services s ON s.id = b.service_id
`;

// All database access.
export class Store {
  private readonly db: DatabaseSync;

  constructor(path: string) {
    this.db = new DatabaseSync(path);
    this.db.exec("PRAGMA foreign_keys = ON");
    this.db.exec(SCHEMA);
    // A new database opens Monday to Friday, 09:00 to 17:00. This runs once,
    // so closing a day later is not undone by a restart.
    const fresh = this.db.prepare("INSERT OR IGNORE INTO meta (key) VALUES ('hours-seeded')").run().changes === 1;
    if (fresh) for (let day = 1; day <= 5; day++) this.setHours(day, { open: 540, close: 1020 });
  }

  createService(input: Omit<Service, "id">): Service {
    return this.db
      .prepare(`INSERT INTO services (name, minutes, price_cents) VALUES (?, ?, ?) RETURNING ${SERVICE_COLUMNS}`)
      .get(input.name, input.minutes, input.priceCents) as unknown as Service;
  }

  listServices(): Service[] {
    return this.db.prepare(`SELECT ${SERVICE_COLUMNS} FROM services ORDER BY id`).all() as unknown as Service[];
  }

  getService(id: number): Service {
    const service = this.db.prepare(`SELECT ${SERVICE_COLUMNS} FROM services WHERE id = ?`).get(id);
    if (!service) throw new NotFoundError("service not found");
    return service as unknown as Service;
  }

  listHours(): Hours[] {
    return this.db
      .prepare("SELECT weekday, open_min AS open, close_min AS close FROM hours ORDER BY weekday")
      .all() as unknown as Hours[];
  }

  // Pass null to close the business on that weekday.
  setHours(day: number, hours: { open: number; close: number } | null): void {
    if (hours === null) {
      this.db.prepare("DELETE FROM hours WHERE weekday = ?").run(day);
      return;
    }
    this.db
      .prepare(
        "INSERT INTO hours (weekday, open_min, close_min) VALUES (?, ?, ?) ON CONFLICT (weekday) DO UPDATE SET open_min = excluded.open_min, close_min = excluded.close_min",
      )
      .run(day, hours.open, hours.close);
  }

  // Free start times for a service on a date, as seen at the given moment.
  slots(serviceId: number, date: string, now: Moment): number[] {
    const service = this.getService(serviceId);
    if (date < now.date) return [];
    const hours = this.db
      .prepare("SELECT open_min AS open, close_min AS close FROM hours WHERE weekday = ?")
      .get(weekday(date)) as { open: number; close: number } | undefined;
    if (!hours) return [];
    const taken = this.db
      .prepare("SELECT start_min AS start, end_min AS \"end\" FROM bookings WHERE date = ? AND status = 'booked'")
      .all(date) as unknown as Interval[];
    return availableSlots({
      open: hours.open,
      close: hours.close,
      duration: service.minutes,
      step: STEP,
      taken,
      earliest: date === now.date ? now.minutes + 1 : 0,
    });
  }

  // The availability check and the insert share one write transaction, so two
  // requests for the same time cannot both succeed, even from separate processes.
  book(input: NewBooking, now: Moment): Booking {
    let id: number;
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const service = this.getService(input.serviceId);
      if (!this.slots(input.serviceId, input.date, now).includes(input.start)) {
        throw new ConflictError("that time is not available");
      }
      const row = this.db
        .prepare(
          "INSERT INTO bookings (service_id, date, start_min, end_min, name, email) VALUES (?, ?, ?, ?, ?, ?) RETURNING id",
        )
        .get(input.serviceId, input.date, input.start, input.start + service.minutes, input.name, input.email) as {
        id: number;
      };
      id = row.id;
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    return this.getBooking(id);
  }

  getBooking(id: number): Booking {
    const booking = this.db.prepare(`${BOOKING_QUERY} WHERE b.id = ?`).get(id);
    if (!booking) throw new NotFoundError("booking not found");
    return booking as unknown as Booking;
  }

  listBookings(date: string): Booking[] {
    return this.db
      .prepare(`${BOOKING_QUERY} WHERE b.date = ? ORDER BY b.start_min, b.id`)
      .all(date) as unknown as Booking[];
  }

  cancel(id: number): Booking {
    const booking = this.getBooking(id);
    if (booking.status === "cancelled") throw new ConflictError("booking is already cancelled");
    this.db.prepare("UPDATE bookings SET status = 'cancelled' WHERE id = ?").run(id);
    return this.getBooking(id);
  }

  close(): void {
    this.db.close();
  }
}
