import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { createApp } from "../src/server";
import { Store, type Booking, type Service } from "../src/store";

// The clock is pinned to Friday 13 March 2026, 10:00. The test script sets TZ=UTC.
const NOW = new Date(2026, 2, 13, 10, 0);
const FRIDAY = "2026-03-13";
const SATURDAY = "2026-03-14";
const SUNDAY = "2026-03-15";
const MONDAY = "2026-03-16";
const TUESDAY = "2026-03-17";

const store = new Store(":memory:");
const server = createApp(store, { businessName: "Acme Studio", now: () => NOW });
let base = "";
let hour: Service;
let half: Service;

type Problem = { error: string; fields?: Record<string, string> };
type Slots = { date: string; slots: string[] };
type View = Booking & { time: string; endTime: string };

async function call<T>(path: string, body?: unknown): Promise<{ status: number; data: T }> {
  const response = await fetch(base + path, body === undefined ? undefined : {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, data: (await response.json()) as T };
}

const slots = async (service: Service, date: string): Promise<string[]> =>
  (await call<Slots>(`/api/slots?serviceId=${service.id}&date=${date}`)).data.slots;

const book = (service: Service, date: string, time: string, name = "Ada") =>
  call<View & Problem>("/api/bookings", { serviceId: service.id, date, time, name, email: "ada@example.com" });

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, resolve));
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
  hour = (await call<Service>("/api/services", { name: "Full session", minutes: 60, priceCents: 7500 })).data;
  half = (await call<Service>("/api/services", { name: "Consultation", minutes: 30, priceCents: 0 })).data;
});

after(() => {
  server.close();
  store.close();
});

test("serves the page and basic info", async () => {
  const page = await fetch(base);
  assert.match(await page.text(), /<title>slots<\/title>/);
  const info = (await call<{ businessName: string; today: string; horizon: string }>("/api/info")).data;
  assert.deepEqual(info, { businessName: "Acme Studio", today: FRIDAY, horizon: "2026-06-11" });
});

test("a new database is open Monday to Friday, 09:00 to 17:00", async () => {
  const open = await slots(hour, MONDAY);
  assert.equal(open.length, 29);
  assert.equal(open[0], "09:00");
  assert.equal(open.at(-1), "16:00");
  assert.equal((await slots(half, MONDAY)).at(-1), "16:30");
  assert.deepEqual(await slots(hour, SUNDAY), []);
});

test("booking removes every start time that would overlap", async () => {
  const booked = await book(hour, MONDAY, "10:00");
  assert.equal(booked.status, 201);
  assert.equal(booked.data.time, "10:00");
  assert.equal(booked.data.endTime, "11:00");
  assert.equal(booked.data.serviceName, "Full session");
  const open = await slots(hour, MONDAY);
  assert.ok(open.includes("09:00"));
  assert.ok(open.includes("11:00"));
  for (const time of ["09:15", "09:45", "10:00", "10:30", "10:45"]) assert.ok(!open.includes(time), time);
  assert.ok((await slots(half, MONDAY)).includes("09:30"));
});

test("refuses a taken, overlapping or off-grid time", async () => {
  assert.equal((await book(hour, MONDAY, "10:00")).status, 409);
  assert.equal((await book(half, MONDAY, "10:30")).status, 409);
  assert.equal((await book(half, MONDAY, "12:07")).status, 409);
  assert.equal((await book(hour, MONDAY, "16:30")).status, 409);
  assert.equal((await book(hour, SUNDAY, "10:00")).status, 409);
});

test("two people racing for one slot: exactly one gets it", async () => {
  const results = await Promise.all(Array.from({ length: 8 }, (_, index) => book(hour, TUESDAY, "13:00", `Racer ${index}`)));
  const statuses = results.map((result) => result.status).sort();
  assert.deepEqual(statuses, [201, 409, 409, 409, 409, 409, 409, 409]);
  const day = (await call<View[]>(`/api/bookings?date=${TUESDAY}`)).data;
  assert.equal(day.filter((booking) => booking.time === "13:00").length, 1);
});

test("cancelling frees the time again", async () => {
  const booked = (await book(half, TUESDAY, "09:00")).data;
  assert.ok(!(await slots(half, TUESDAY)).includes("09:00"));
  const cancelled = await call<View>(`/api/bookings/${booked.id}/cancel`, {});
  assert.equal(cancelled.data.status, "cancelled");
  assert.ok((await slots(half, TUESDAY)).includes("09:00"));
  assert.equal((await call<Problem>(`/api/bookings/${booked.id}/cancel`, {})).status, 409);
  assert.equal((await call<Problem>("/api/bookings/9999/cancel", {})).status, 404);
});

test("today only offers times that are still ahead", async () => {
  const open = await slots(half, FRIDAY);
  assert.equal(open[0], "10:15");
  assert.equal((await book(half, FRIDAY, "09:30")).status, 409);
  assert.equal((await book(half, FRIDAY, "10:00")).status, 409);
  assert.deepEqual(await slots(half, "2026-03-12"), []);
  assert.equal((await book(half, "2026-03-12", "11:00")).status, 409);
});

test("bookings stop at the 90 day horizon", async () => {
  assert.deepEqual(await slots(half, "2026-06-12"), []);
  const far = await book(half, "2026-06-12", "10:00");
  assert.equal(far.status, 400);
  assert.equal(far.data.fields?.date, "must be within the next 90 days");
});

test("opening hours can be changed per weekday", async () => {
  assert.deepEqual(await slots(hour, SATURDAY), []);
  await call("/api/hours", { weekday: 6, open: "10:00", close: "12:00" });
  assert.deepEqual(await slots(hour, SATURDAY), ["10:00", "10:15", "10:30", "10:45", "11:00"]);
  const closed = await call<{ weekday: number }[]>("/api/hours", { weekday: 6, closed: true });
  assert.deepEqual(closed.data.map((entry) => entry.weekday), [1, 2, 3, 4, 5]);
  assert.deepEqual(await slots(hour, SATURDAY), []);
  const bad = await call<Problem>("/api/hours", { weekday: 9, open: "12:00", close: "11:00" });
  assert.equal(bad.status, 400);
  assert.deepEqual(Object.keys(bad.data.fields ?? {}).sort(), ["close", "weekday"]);
});

test("reports every invalid field at once", async () => {
  const result = await call<Problem>("/api/bookings", { serviceId: "x", date: "2026-02-30", time: "25:00", name: " ", email: "nope" });
  assert.equal(result.status, 400);
  assert.deepEqual(Object.keys(result.data.fields ?? {}).sort(), ["date", "email", "name", "serviceId", "time"]);
  const service = await call<Problem>("/api/services", { name: "", minutes: 7, priceCents: -1 });
  assert.deepEqual(Object.keys(service.data.fields ?? {}).sort(), ["minutes", "name", "priceCents"]);
  assert.equal((await call<Problem>("/api/slots?serviceId=1&date=tomorrow")).status, 400);
});

test("unknown services, routes and methods", async () => {
  assert.equal((await call<Problem>(`/api/slots?serviceId=999&date=${MONDAY}`)).status, 404);
  assert.equal((await call<Problem>("/api/bookings", { serviceId: 999, date: MONDAY, time: "09:00", name: "A", email: "a@b.co" })).status, 404);
  assert.equal((await call<Problem>("/api/nope")).status, 404);
  assert.equal((await call<Problem>("/api/info", {})).status, 405);
});
