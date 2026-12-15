# slots

[![CI](https://github.com/Lii/slots/actions/workflows/ci.yml/badge.svg)](https://github.com/Lii/slots/actions/workflows/ci.yml)

Appointment booking for small businesses. Customers pick a service, a day and a free time; the business sets its services and opening hours and sees each day's bookings.

It is a web page, a JSON API and a SQLite database in about 800 lines of TypeScript, with no runtime dependencies.

## What it does

- **Live availability.** Only times where the whole appointment fits inside opening hours and clashes with nothing are offered.
- **No double bookings.** Two people going for the same time cannot both get it, even when their requests arrive together.
- **Services of different lengths.** A 30 minute consultation and a 60 minute session share one calendar correctly.
- **Opening hours per weekday.** Open, close or change any day.
- **Sensible limits.** No booking in the past, none more than 90 days ahead, and today only shows times still to come.
- **Cancellation.** Cancelling a booking puts the time straight back on offer.

## Run it

Requires Node.js 22.13 or newer (it uses the built-in `node:sqlite` module).

```sh
npm install
TZ=America/Los_Angeles BUSINESS_NAME="Acme Studio" npm start
```

Then open http://localhost:3000. A new database starts with two example services and Monday to Friday, 09:00 to 17:00.

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | Port to listen on |
| `DATABASE_PATH` | `slots.db` | Where the SQLite file lives |
| `BUSINESS_NAME` | `Your Business` | Shown on the booking page |
| `TZ` | system zone | The business's time zone, which decides what "today" and "now" mean |

## API

| Method | Path | Result |
| --- | --- | --- |
| `GET` | `/api/info` | Business name, today's date and the last bookable date |
| `GET` `POST` | `/api/services` | List or add services |
| `GET` `POST` | `/api/hours` | List opening hours, or set or close a weekday |
| `GET` | `/api/slots?serviceId=1&date=2026-03-16` | Free start times for that service and day |
| `GET` | `/api/bookings?date=2026-03-16` | Bookings on a day |
| `POST` | `/api/bookings` | Book a time: `201`, or `409` if it is no longer free |
| `POST` | `/api/bookings/:id/cancel` | Cancel a booking |

```sh
curl -X POST localhost:3000/api/bookings -H 'content-type: application/json' \
  -d '{"serviceId": 1, "date": "2026-03-16", "time": "10:00", "name": "Ada", "email": "ada@example.com"}'
```

## Design notes

- **The availability rule is a pure function.** `availableSlots` in `src/slots.ts` takes opening hours, a duration and the day's existing appointments and returns start times. It touches no database and no clock, so its edge cases are covered by fast unit tests.
- **Intervals are half-open.** An appointment that ends at 10:00 does not clash with one that starts at 10:00. The overlap test is the standard `a.start < b.end && b.start < a.end`.
- **Booking re-checks inside a write transaction.** The page shows free times, but the server never trusts that. `book` opens `BEGIN IMMEDIATE`, recomputes availability and inserts only if the time is still free. A test fires eight simultaneous requests at one slot and expects exactly one `201` and seven `409`s.
- **One rule decides both what is shown and what is accepted.** `book` calls the same `slots` function the page uses, so there is no second copy of the rules to drift out of step: closed days, past times, off-grid times and overlaps are all refused the same way.
- **Times are plain values.** Dates are `YYYY-MM-DD` strings and times are minutes since midnight, in the business's local time. They compare and sort correctly as they are, and there is no time zone arithmetic in the booking logic. The one place the wall clock is read is `localMoment`.
- **Time is injected.** `createApp(store, { now })` takes a clock, so the tests for "today" and the 90 day limit run against a fixed Friday morning.
- **The page never builds HTML from data.** Names and services are placed with DOM methods and `textContent`.

## Layout

```
src/slots.ts      the availability rule
src/time.ts       date and time helpers
src/store.ts      schema and all SQLite access
src/server.ts     routing and validation
src/main.ts       entry point
public/index.html the booking page
test/             unit tests for the rules, end-to-end tests over HTTP
```

## Development

```sh
npm run typecheck
npm test
```

## Limits

There is no login, so the bookings list and the hours and services endpoints are open to anyone who can reach the server: run it behind your own access control. It models one calendar (one person or one room), sends no confirmation emails, and assumes the business and its customers share a time zone.
