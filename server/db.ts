// Bike Wala — database layer (standalone deploy).
//
// Speedy Bites deploy/server/db.ts ka pattern:
// Production: Neon Postgres via DATABASE_URL (drizzle-orm/node-postgres).
// Local testing: embedded PGlite (PG_LITE=1 ya DATABASE_URL=pglite:<dir>).
// SQLite fallback jaan-boojh kar nahi rakha — do dialects = drift ka khatra.
//
// Pehli baar khulte hi bw_settings ke defaults seed hote hain
// (commission 10%, base fare Rs 50, Rs 15/km, min Rs 60, cash limit
// Rs 5000, service area Lahore 30 km radius).

import { drizzle as drizzlePg, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { drizzle as drizzlePglite, type PgliteDatabase } from "drizzle-orm/pglite";
import { sql } from "drizzle-orm";
import { Pool } from "pg";
import { PGlite } from "@electric-sql/pglite";
import * as schema from "./schema";

export type AppDb = NodePgDatabase<typeof schema> | PgliteDatabase<typeof schema>;

export type DbKind = "postgres" | "pglite";

export interface DbHandle {
  db: AppDb;
  kind: DbKind;
  close: () => Promise<void>;
}

// Postgres prepared statements allow only ONE command each, so the
// migration is a list of single statements, executed in order.
const MIGRATION_STATEMENTS: string[] = [
  `DO $$ BEGIN
    CREATE TYPE bw_driver_status AS ENUM ('pending', 'approved', 'rejected', 'suspended');
  EXCEPTION WHEN duplicate_object THEN null;
  END $$`,
  `DO $$ BEGIN
    CREATE TYPE bw_ride_status AS ENUM ('requested', 'accepted', 'arriving', 'on_trip', 'completed', 'cancelled');
  EXCEPTION WHEN duplicate_object THEN null;
  END $$`,
  `DO $$ BEGIN
    CREATE TYPE bw_payment_method AS ENUM ('cash', 'online');
  EXCEPTION WHEN duplicate_object THEN null;
  END $$`,
  `DO $$ BEGIN
    CREATE TYPE bw_offer_status AS ENUM ('pending', 'accepted', 'declined');
  EXCEPTION WHEN duplicate_object THEN null;
  END $$`,
  `DO $$ BEGIN
    CREATE TYPE bw_settlement_method AS ENUM ('jazzcash', 'easypaisa', 'sadapay');
  EXCEPTION WHEN duplicate_object THEN null;
  END $$`,
  `DO $$ BEGIN
    CREATE TYPE bw_settlement_status AS ENUM ('pending', 'confirmed');
  EXCEPTION WHEN duplicate_object THEN null;
  END $$`,
  `CREATE TABLE IF NOT EXISTS bw_drivers (
    id SERIAL PRIMARY KEY,
    name TEXT NOT NULL,
    phone TEXT NOT NULL UNIQUE,
    bike_number TEXT NOT NULL DEFAULT '',
    bike_model TEXT NOT NULL DEFAULT '',
    cnic TEXT NOT NULL DEFAULT '',
    status bw_driver_status NOT NULL DEFAULT 'pending',
    rating REAL NOT NULL DEFAULT 5,
    rides_completed INTEGER NOT NULL DEFAULT 0,
    cash_balance INTEGER NOT NULL DEFAULT 0,
    online INTEGER NOT NULL DEFAULT 0,
    lat DOUBLE PRECISION,
    lng DOUBLE PRECISION,
    last_seen TIMESTAMP,
    created_at TIMESTAMP NOT NULL DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS bw_rides (
    id SERIAL PRIMARY KEY,
    passenger_phone TEXT NOT NULL,
    passenger_name TEXT NOT NULL DEFAULT '',
    pickup_lat DOUBLE PRECISION NOT NULL,
    pickup_lng DOUBLE PRECISION NOT NULL,
    pickup_label TEXT NOT NULL DEFAULT '',
    drop_lat DOUBLE PRECISION NOT NULL,
    drop_lng DOUBLE PRECISION NOT NULL,
    drop_label TEXT NOT NULL DEFAULT '',
    distance_km REAL NOT NULL DEFAULT 0,
    suggested_fare INTEGER NOT NULL DEFAULT 0,
    offered_fare INTEGER NOT NULL DEFAULT 0,
    final_fare INTEGER,
    payment_method bw_payment_method NOT NULL DEFAULT 'cash',
    status bw_ride_status NOT NULL DEFAULT 'requested',
    driver_id INTEGER,
    created_at TIMESTAMP NOT NULL DEFAULT NOW(),
    accepted_at TIMESTAMP,
    completed_at TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS bw_offers (
    id SERIAL PRIMARY KEY,
    ride_id INTEGER NOT NULL,
    driver_id INTEGER NOT NULL,
    fare INTEGER NOT NULL,
    status bw_offer_status NOT NULL DEFAULT 'pending',
    created_at TIMESTAMP NOT NULL DEFAULT NOW()
  )`,
  `CREATE TABLE IF NOT EXISTS bw_settlements (
    id SERIAL PRIMARY KEY,
    driver_id INTEGER NOT NULL,
    amount INTEGER NOT NULL,
    method bw_settlement_method NOT NULL,
    status bw_settlement_status NOT NULL DEFAULT 'pending',
    created_at TIMESTAMP NOT NULL DEFAULT NOW(),
    confirmed_at TIMESTAMP
  )`,
  `CREATE TABLE IF NOT EXISTS bw_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS bw_rides_passenger_phone_idx ON bw_rides (passenger_phone)`,
  `CREATE INDEX IF NOT EXISTS bw_rides_status_idx ON bw_rides (status)`,
  `CREATE INDEX IF NOT EXISTS bw_rides_driver_id_idx ON bw_rides (driver_id)`,
  `CREATE INDEX IF NOT EXISTS bw_offers_ride_id_idx ON bw_offers (ride_id)`,
  `CREATE INDEX IF NOT EXISTS bw_settlements_driver_id_idx ON bw_settlements (driver_id)`,
  `CREATE INDEX IF NOT EXISTS bw_drivers_status_idx ON bw_drivers (status)`,
];

const DEFAULT_SETTINGS: [string, string][] = [
  ["commissionPercent", "10"],
  ["fareBaseRs", "50"],
  ["farePerKmRs", "15"],
  ["fareMinRs", "60"],
  ["cashLimitRs", "5000"],
  [
    "serviceArea",
    JSON.stringify({
      name: "Lahore",
      centerLat: 31.5204,
      centerLng: 74.3587,
      radiusKm: 30,
    }),
  ],
];

async function migrate(db: AppDb): Promise<void> {
  for (const stmt of MIGRATION_STATEMENTS) {
    await db.execute(sql.raw(stmt));
  }
  // Settings seed — sirf pehli baar (ON CONFLICT DO NOTHING: Owner ki
  // badli hui values kabhi overwrite nahi hoti).
  for (const [key, value] of DEFAULT_SETTINGS) {
    await db
      .insert(schema.settings)
      .values({ key, value })
      .onConflictDoNothing();
  }
}

export async function openDb(): Promise<DbHandle> {
  const databaseUrl = process.env.DATABASE_URL ?? "";
  if (process.env.PG_LITE === "1" || databaseUrl.startsWith("pglite:")) {
    const dataDir = databaseUrl.startsWith("pglite:")
      ? databaseUrl.slice("pglite:".length) || undefined
      : process.env.PG_LITE_DIR || undefined;
    const client = new PGlite(dataDir);
    await client.waitReady;
    const db = drizzlePglite(client, { schema });
    await migrate(db);
    return { db, kind: "pglite", close: async () => client.close() };
  }
  if (!databaseUrl) {
    throw new Error(
      "DATABASE_URL set nahi hai. Production mein Neon ka connection string dein, ya local testing ke liye PG_LITE=1 lagayein.",
    );
  }
  const pool = new Pool({ connectionString: databaseUrl, max: 5 });
  const db = drizzlePg(pool, { schema });
  await migrate(db);
  return { db, kind: "postgres", close: async () => pool.end() };
}
