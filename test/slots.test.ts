import assert from "node:assert/strict";
import { test } from "node:test";
import { availableSlots, overlaps } from "../src/slots";
import { addDays, formatTime, isDate, localMoment, parseTime, weekday } from "../src/time";

const day = { open: 540, close: 720, step: 30, taken: [] };
const times = (slots: number[]): string[] => slots.map(formatTime);

test("overlaps treats intervals as half-open", () => {
  assert.equal(overlaps({ start: 540, end: 600 }, { start: 600, end: 660 }), false);
  assert.equal(overlaps({ start: 540, end: 601 }, { start: 600, end: 660 }), true);
  assert.equal(overlaps({ start: 600, end: 660 }, { start: 610, end: 620 }), true);
});

test("offers every start where the appointment fits before closing", () => {
  assert.deepEqual(times(availableSlots({ ...day, duration: 60 })), ["09:00", "09:30", "10:00", "10:30", "11:00"]);
  assert.deepEqual(times(availableSlots({ ...day, duration: 180 })), ["09:00"]);
  assert.deepEqual(availableSlots({ ...day, duration: 181 }), []);
});

test("skips starts that would touch an existing appointment", () => {
  const taken = [{ start: 600, end: 660 }];
  assert.deepEqual(times(availableSlots({ ...day, duration: 60, taken })), ["09:00", "11:00"]);
  assert.deepEqual(times(availableSlots({ ...day, duration: 30, taken })), ["09:00", "09:30", "11:00", "11:30"]);
});

test("a fully booked day offers nothing", () => {
  const taken = [{ start: 540, end: 720 }];
  assert.deepEqual(availableSlots({ ...day, duration: 30, taken }), []);
});

test("earliest hides times that have already passed", () => {
  assert.deepEqual(times(availableSlots({ ...day, duration: 60, earliest: 601 })), ["10:30", "11:00"]);
  assert.deepEqual(availableSlots({ ...day, duration: 60, earliest: 2000 }), []);
});

test("rejects a zero duration or step", () => {
  assert.throws(() => availableSlots({ ...day, duration: 0 }), RangeError);
  assert.throws(() => availableSlots({ ...day, duration: 30, step: 0 }), RangeError);
});

test("parseTime and formatTime round trip", () => {
  assert.equal(parseTime("09:30"), 570);
  assert.equal(parseTime("23:59"), 1439);
  assert.equal(formatTime(570), "09:30");
  assert.equal(formatTime(0), "00:00");
  for (const bad of ["9:30", "24:00", "12:60", "noon", ""]) assert.equal(parseTime(bad), null, bad);
});

test("dates", () => {
  assert.equal(isDate("2026-03-16"), true);
  assert.equal(isDate("2026-02-30"), false);
  assert.equal(isDate("16/03/2026"), false);
  assert.equal(weekday("2026-03-16"), 1);
  assert.equal(weekday("2026-03-15"), 0);
  assert.equal(addDays("2026-02-27", 3), "2026-03-02");
  assert.deepEqual(localMoment(new Date(2026, 2, 13, 10, 5)), { date: "2026-03-13", minutes: 605 });
});
