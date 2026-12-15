import { createApp } from "./server";
import { Store } from "./store";

const port = Number(process.env.PORT ?? 3000);
const store = new Store(process.env.DATABASE_PATH ?? "slots.db");

// Give a brand new installation something to book.
if (store.listServices().length === 0) {
  store.createService({ name: "Consultation", minutes: 30, priceCents: 4000 });
  store.createService({ name: "Full session", minutes: 60, priceCents: 7500 });
}

createApp(store, { businessName: process.env.BUSINESS_NAME }).listen(port, () => {
  console.log(`slots is running at http://localhost:${port}`);
});
