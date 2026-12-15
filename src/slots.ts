// The availability rules, as pure functions with no database or clock.

export interface Interval {
  start: number;
  end: number;
}

export interface SlotQuery {
  // Opening and closing time, in minutes since midnight.
  open: number;
  close: number;
  // Length of the appointment being booked.
  duration: number;
  // Gap between offered start times.
  step: number;
  // Appointments already on the day.
  taken: readonly Interval[];
  // Start times before this minute are not offered (used for "today").
  earliest?: number;
}

// Half-open intervals: one that ends at 10:00 does not clash with one that starts at 10:00.
export function overlaps(a: Interval, b: Interval): boolean {
  return a.start < b.end && b.start < a.end;
}

// Every start time where the whole appointment fits inside opening hours
// and touches no existing appointment.
export function availableSlots(query: SlotQuery): number[] {
  const { open, close, duration, step, taken, earliest = 0 } = query;
  if (duration <= 0 || step <= 0) throw new RangeError("duration and step must be positive");
  const slots: number[] = [];
  for (let start = open; start + duration <= close; start += step) {
    if (start < earliest) continue;
    const candidate = { start, end: start + duration };
    if (!taken.some((interval) => overlaps(candidate, interval))) slots.push(start);
  }
  return slots;
}
