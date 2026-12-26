import "dotenv/config";
import { DepotStore } from "../src/db/store.js";
import { checkAllInvariants } from "../src/domain/invariants.js";
import { DEPOT_CAP_KW } from "../src/config.js";

const url = process.env.DATABASE_URL?.trim();
if (!url) {
  console.error("Missing DATABASE_URL");
  process.exit(1);
}

const store = new DepotStore(url, 4);
try {
  console.log("Connecting to Neon Postgres and migrating schema...");
  await store.init();
  const bays = await store.getBays();
  console.log(`Connected! Bays: ${bays.length}`);

  for (const mode of ["baseline", "v2-atomic-tx"] as const) {
    let overloads = 0;
    let valid = 0;
    let rejections = 0;
    const peaks: number[] = [];

    for (let i = 1; i <= 10; i++) {
      await store.seedRace90();
      await store.warmup(2);
      const [a, b] = await Promise.all([
        store.reserveCharger({ bay_id: 2, vehicle_id: "EV-A", start_min: 600, end_min: 660, kw: 50 }, mode),
        store.reserveCharger({ bay_id: 3, vehicle_id: "EV-B", start_min: 600, end_min: 660, kw: 50 }, mode),
      ]);
      if (!a.ok) rejections++;
      if (!b.ok) rejections++;
      const rows = await store.listReservations();
      const rep = checkAllInvariants(rows, bays, DEPOT_CAP_KW);
      peaks.push(rep.peak_kw);
      if (rep.ok) valid++;
      else overloads++;
    }
    console.log(JSON.stringify({ mode, trials: 10, overloads, valid, rejections, peaks }));
  }

  // Test 3: Verify a valid single booking still succeeds after 90 kW seed
  await store.seedRace90();
  const validRes = await store.reserveCharger(
    { bay_id: 2, vehicle_id: "EV-VALID", start_min: 600, end_min: 660, kw: 50 },
    "v2-atomic-tx"
  );
  console.log(JSON.stringify({ validBookingTest: validRes.ok, outcome: validRes.outcome, peakAfter: validRes.ok ? validRes.peak_kw_after : null }));
} finally {
  await store.close();
}
