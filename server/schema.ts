// Bike Wala — Postgres schema (Neon / PGlite).
//
// Speedy Bites deploy/server/schema.ts ka pattern follow karta hai:
// drizzle pg-core, serial PKs, timestamp defaults, pgEnum status types.
// Farq: saari tables + enum types `bw_` prefix ke saath hain, taake aik
// shared Neon database mein Speedy Bites ki tables/enums se kabhi takraar
// na ho (Speedy Bites ke enums: order_status, payment_method, ... —
// yahan har enum ka naam alag hai).

import {
  doublePrecision,
  integer,
  pgEnum,
  pgTable,
  real,
  serial,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

export const driverStatusEnum = pgEnum("bw_driver_status", [
  "pending",
  "approved",
  "rejected",
  "suspended",
]);

export const rideStatusEnum = pgEnum("bw_ride_status", [
  "requested",
  "accepted",
  "arriving",
  "on_trip",
  "completed",
  "cancelled",
]);

export const paymentMethodEnum = pgEnum("bw_payment_method", ["cash", "online"]);

export const offerStatusEnum = pgEnum("bw_offer_status", [
  "pending",
  "accepted",
  "declined",
]);

export const settlementMethodEnum = pgEnum("bw_settlement_method", [
  "jazzcash",
  "easypaisa",
  "sadapay",
]);

export const settlementStatusEnum = pgEnum("bw_settlement_status", [
  "pending",
  "confirmed",
]);

export const drivers = pgTable("bw_drivers", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  phone: text("phone").notNull().unique(),
  bikeNumber: text("bike_number").notNull().default(""),
  bikeModel: text("bike_model").notNull().default(""),
  cnic: text("cnic").notNull().default(""),
  status: driverStatusEnum("status").notNull().default("pending"),
  rating: real("rating").notNull().default(5),
  ridesCompleted: integer("rides_completed").notNull().default(0),
  cashBalance: integer("cash_balance").notNull().default(0),
  online: integer("online").notNull().default(0),
  lat: doublePrecision("lat"),
  lng: doublePrecision("lng"),
  lastSeen: timestamp("last_seen"),
  createdAt: timestamp("created_at")
    .notNull()
    .$defaultFn(() => new Date()),
});

export const rides = pgTable("bw_rides", {
  id: serial("id").primaryKey(),
  passengerPhone: text("passenger_phone").notNull(),
  passengerName: text("passenger_name").notNull().default(""),
  pickupLat: doublePrecision("pickup_lat").notNull(),
  pickupLng: doublePrecision("pickup_lng").notNull(),
  pickupLabel: text("pickup_label").notNull().default(""),
  dropLat: doublePrecision("drop_lat").notNull(),
  dropLng: doublePrecision("drop_lng").notNull(),
  dropLabel: text("drop_label").notNull().default(""),
  distanceKm: real("distance_km").notNull().default(0),
  suggestedFare: integer("suggested_fare").notNull().default(0),
  offeredFare: integer("offered_fare").notNull().default(0),
  finalFare: integer("final_fare"),
  paymentMethod: paymentMethodEnum("payment_method").notNull().default("cash"),
  status: rideStatusEnum("status").notNull().default("requested"),
  driverId: integer("driver_id"),
  createdAt: timestamp("created_at")
    .notNull()
    .$defaultFn(() => new Date()),
  acceptedAt: timestamp("accepted_at"),
  completedAt: timestamp("completed_at"),
});

export const offers = pgTable("bw_offers", {
  id: serial("id").primaryKey(),
  rideId: integer("ride_id").notNull(),
  driverId: integer("driver_id").notNull(),
  fare: integer("fare").notNull(),
  status: offerStatusEnum("status").notNull().default("pending"),
  createdAt: timestamp("created_at")
    .notNull()
    .$defaultFn(() => new Date()),
});

export const settlements = pgTable("bw_settlements", {
  id: serial("id").primaryKey(),
  driverId: integer("driver_id").notNull(),
  amount: integer("amount").notNull(),
  method: settlementMethodEnum("method").notNull(),
  status: settlementStatusEnum("status").notNull().default("pending"),
  createdAt: timestamp("created_at")
    .notNull()
    .$defaultFn(() => new Date()),
  confirmedAt: timestamp("confirmed_at"),
});

// App settings — key/value. Pehli baar khulte hi db.ts defaults seed
// karta hai (commissionPercent, fareBaseRs, farePerKmRs, fareMinRs,
// cashLimitRs, serviceArea).
export const settings = pgTable("bw_settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
});
