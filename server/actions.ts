// Bike Wala — actions (standalone deploy).
//
// Speedy Bites deploy/server/actions.ts ka pattern:
// - defineAction shim (zod request/response, handler(ctx, args))
// - har request AND response zod se validate hoti hai (server.ts mein)
// - user-facing errors Roman Urdu mein, handler se throw hoti hain
// - ctx.db() drizzle DB deta hai; ctx.invalidateQueries() no-op hai
//
// NOTE: verifyOwnerPin / ownerStatus ke handlers yahan fallback hain.
// Standalone server (server.ts) in dono actions ko HTTP layer par
// intercept karta hai: PIN milne par HttpOnly Owner cookie lagata hai aur
// ownerStatus cookie se check karta hai. Is liye in ke handlers standalone
// mein kabhi nahi chalte.

import { z } from "zod";

// Standalone shim — @hatch/space-sdk ka defineAction sirf spec object ko
// wrap karta hai.
type ActionSpec = {
  request: z.ZodTypeAny;
  response: z.ZodTypeAny;
  description?: string;
  handler: (ctx: any, args: any) => unknown;
};
function defineAction<T extends ActionSpec>(spec: T) {
  return {
    __brand: "@hatch/space-sdk/Action/v1",
    request: spec.request,
    response: spec.response,
    ...(spec.description !== undefined ? { description: spec.description } : {}),
    handler: spec.handler,
  };
}
import { and, desc, eq } from "drizzle-orm";
import * as schema from "./schema";
import {
  etaMin,
  haversineKm,
  nominatimSearch,
  osrmRoute,
  roadDistanceKm,
  suggestFare,
} from "./geo";

const okResponse = z.object({ ok: z.literal(true) });

// ---- Settings ----

export interface AppSettings {
  commissionPercent: number;
  fareBaseRs: number;
  farePerKmRs: number;
  fareMinRs: number;
  cashLimitRs: number;
  serviceArea: { name: string; centerLat: number; centerLng: number; radiusKm: number };
}

const DEFAULT_SERVICE_AREA = {
  name: "Lahore",
  centerLat: 31.5204,
  centerLng: 74.3587,
  radiusKm: 30,
};

async function getSettings(db: any): Promise<AppSettings> {
  const rows = await db.select().from(schema.settings);
  const byKey = new Map<string, string>(
    rows.map((r: typeof schema.settings.$inferSelect) => [r.key, r.value] as [string, string]),
  );
  const num = (key: string, fallback: number): number => {
    const v = Number(byKey.get(key));
    return Number.isFinite(v) ? v : fallback;
  };
  let serviceArea = DEFAULT_SERVICE_AREA;
  try {
    const parsed: unknown = JSON.parse(byKey.get("serviceArea") ?? "");
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      typeof (parsed as { name?: unknown }).name === "string" &&
      typeof (parsed as { centerLat?: unknown }).centerLat === "number" &&
      typeof (parsed as { centerLng?: unknown }).centerLng === "number" &&
      typeof (parsed as { radiusKm?: unknown }).radiusKm === "number"
    ) {
      serviceArea = parsed as typeof DEFAULT_SERVICE_AREA;
    }
  } catch {
    // corrupt value ho to default istemal karo
  }
  return {
    commissionPercent: num("commissionPercent", 10),
    fareBaseRs: num("fareBaseRs", 50),
    farePerKmRs: num("farePerKmRs", 15),
    fareMinRs: num("fareMinRs", 60),
    cashLimitRs: num("cashLimitRs", 5000),
    serviceArea,
  };
}

async function setSetting(db: any, key: string, value: string): Promise<void> {
  await db
    .insert(schema.settings)
    .values({ key, value })
    .onConflictDoUpdate({ target: schema.settings.key, set: { value } });
}

// ---- Shapes (snake_case, Speedy Bites convention) ----

const serviceAreaShape = z.object({
  name: z.string(),
  centerLat: z.number(),
  centerLng: z.number(),
  radiusKm: z.number(),
});

const configShape = z.object({
  commissionPercent: z.number(),
  fareBaseRs: z.number(),
  farePerKmRs: z.number(),
  fareMinRs: z.number(),
  cashLimitRs: z.number(),
  serviceArea: serviceAreaShape,
});

const rideShape = z.object({
  id: z.number(),
  passenger_name: z.string(),
  passenger_phone: z.string(),
  pickup_lat: z.number(),
  pickup_lng: z.number(),
  pickup_label: z.string(),
  drop_lat: z.number(),
  drop_lng: z.number(),
  drop_label: z.string(),
  distance_km: z.number(),
  suggested_fare: z.number(),
  offered_fare: z.number(),
  final_fare: z.number().nullable(),
  payment_method: z.enum(["cash", "online"]),
  status: z.enum([
    "requested",
    "accepted",
    "arriving",
    "on_trip",
    "completed",
    "cancelled",
  ]),
  driver_id: z.number().nullable(),
  created_at: z.string(),
  accepted_at: z.string().nullable(),
  completed_at: z.string().nullable(),
});

const driverShape = z.object({
  id: z.number(),
  name: z.string(),
  phone: z.string(),
  bike_number: z.string(),
  bike_model: z.string(),
  cnic: z.string(),
  status: z.enum(["pending", "approved", "rejected", "suspended"]),
  rating: z.number(),
  rides_completed: z.number(),
  cash_balance: z.number(),
  online: z.boolean(),
  lat: z.number().nullable(),
  lng: z.number().nullable(),
  last_seen: z.string().nullable(),
  created_at: z.string(),
});

const offerShape = z.object({
  id: z.number(),
  ride_id: z.number(),
  driver_id: z.number(),
  driver_name: z.string(),
  bike_model: z.string(),
  bike_number: z.string(),
  rating: z.number(),
  fare: z.number(),
  status: z.enum(["pending", "accepted", "declined"]),
  created_at: z.string(),
});

const settlementShape = z.object({
  id: z.number(),
  driver_id: z.number(),
  driver_name: z.string(),
  amount: z.number(),
  method: z.enum(["jazzcash", "easypaisa", "sadapay"]),
  status: z.enum(["pending", "confirmed"]),
  created_at: z.string(),
  confirmed_at: z.string().nullable(),
});

// ---- Row mappers ----

type RideRow = typeof schema.rides.$inferSelect;
type DriverRow = typeof schema.drivers.$inferSelect;
type OfferRow = typeof schema.offers.$inferSelect;
type SettlementRow = typeof schema.settlements.$inferSelect;

function toRide(row: RideRow): z.infer<typeof rideShape> {
  return {
    id: row.id,
    passenger_name: row.passengerName,
    passenger_phone: row.passengerPhone,
    pickup_lat: row.pickupLat,
    pickup_lng: row.pickupLng,
    pickup_label: row.pickupLabel,
    drop_lat: row.dropLat,
    drop_lng: row.dropLng,
    drop_label: row.dropLabel,
    distance_km: row.distanceKm,
    suggested_fare: row.suggestedFare,
    offered_fare: row.offeredFare,
    final_fare: row.finalFare,
    payment_method: row.paymentMethod,
    status: row.status,
    driver_id: row.driverId,
    created_at: row.createdAt.toISOString(),
    accepted_at: row.acceptedAt ? row.acceptedAt.toISOString() : null,
    completed_at: row.completedAt ? row.completedAt.toISOString() : null,
  };
}

function toDriver(row: DriverRow): z.infer<typeof driverShape> {
  return {
    id: row.id,
    name: row.name,
    phone: row.phone,
    bike_number: row.bikeNumber,
    bike_model: row.bikeModel,
    cnic: row.cnic,
    status: row.status,
    rating: row.rating,
    rides_completed: row.ridesCompleted,
    cash_balance: row.cashBalance,
    online: row.online === 1,
    lat: row.lat,
    lng: row.lng,
    last_seen: row.lastSeen ? row.lastSeen.toISOString() : null,
    created_at: row.createdAt.toISOString(),
  };
}

async function toOffer(db: any, row: OfferRow): Promise<z.infer<typeof offerShape>> {
  const dRows = await db
    .select()
    .from(schema.drivers)
    .where(eq(schema.drivers.id, row.driverId))
    .limit(1);
  const d = dRows[0];
  return {
    id: row.id,
    ride_id: row.rideId,
    driver_id: row.driverId,
    driver_name: d?.name ?? "",
    bike_model: d?.bikeModel ?? "",
    bike_number: d?.bikeNumber ?? "",
    rating: d?.rating ?? 5,
    fare: row.fare,
    status: row.status,
    created_at: row.createdAt.toISOString(),
  };
}

async function toSettlement(
  db: any,
  row: SettlementRow,
): Promise<z.infer<typeof settlementShape>> {
  const dRows = await db
    .select()
    .from(schema.drivers)
    .where(eq(schema.drivers.id, row.driverId))
    .limit(1);
  return {
    id: row.id,
    driver_id: row.driverId,
    driver_name: dRows[0]?.name ?? "",
    amount: row.amount,
    method: row.method,
    status: row.status,
    created_at: row.createdAt.toISOString(),
    confirmed_at: row.confirmedAt ? row.confirmedAt.toISOString() : null,
  };
}

async function requireDriver(db: any, driverId: number): Promise<DriverRow> {
  const rows = await db
    .select()
    .from(schema.drivers)
    .where(eq(schema.drivers.id, driverId))
    .limit(1);
  const driver = rows[0];
  if (!driver) throw new Error("Driver nahi mila.");
  return driver;
}

async function requireRide(db: any, rideId: number): Promise<RideRow> {
  const rows = await db
    .select()
    .from(schema.rides)
    .where(eq(schema.rides.id, rideId))
    .limit(1);
  const ride = rows[0];
  if (!ride) throw new Error("Ride nahi mili.");
  return ride;
}

// ---- Actions ----

export const Actions = {
  "config.get": defineAction({
    description: "App ki settings batata hai — commission, fare formula, cash limit aur service area.",
    request: z.object({}),
    response: configShape,
    async handler(ctx) {
      const db = ctx.db();
      return await getSettings(db);
    },
  }),

  "geo.search": defineAction({
    description: "Jagah dhoondta hai (OpenStreetMap Nominatim, Pakistan) — pickup/drop ke liye.",
    request: z.object({ q: z.string().trim().min(1).max(200) }),
    response: z.object({
      results: z.array(
        z.object({ label: z.string(), lat: z.number(), lng: z.number() }),
      ),
    }),
    async handler(_ctx, args) {
      const results = await nominatimSearch(args.q);
      return { results };
    },
  }),

  "geo.route": defineAction({
    description: "Do points ke darmiyan road distance + waqt batata hai (OSRM; fail ho to haversine andaza).",
    request: z.object({
      fromLat: z.number().min(-90).max(90),
      fromLng: z.number().min(-180).max(180),
      toLat: z.number().min(-90).max(90),
      toLng: z.number().min(-180).max(180),
    }),
    response: z.object({
      distanceKm: z.number(),
      durationMin: z.number(),
      source: z.enum(["osrm", "haversine"]),
    }),
    async handler(_ctx, args) {
      return await osrmRoute(args.fromLat, args.fromLng, args.toLat, args.toLng);
    },
  }),

  "geo.suggestFare": defineAction({
    description: "Fasle ke hisaab se suggested kiraya batata hai (settings ka fare formula).",
    request: z.object({ distanceKm: z.number().min(0).max(500) }),
    response: z.object({ fare: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db();
      const s = await getSettings(db);
      return { fare: suggestFare(args.distanceKm, s.fareBaseRs, s.farePerKmRs, s.fareMinRs) };
    },
  }),

  "passenger.requestRide": defineAction({
    description:
      "Passenger ride mangta hai — pickup/drop, apna offered kiraya aur payment method. Fasla + suggested kiraya server khud nikalta hai.",
    request: z.object({
      passengerName: z.string().trim().min(1).max(80),
      passengerPhone: z.string().trim().min(7).max(20),
      pickupLat: z.number().min(-90).max(90),
      pickupLng: z.number().min(-180).max(180),
      pickupLabel: z.string().trim().max(300).default(""),
      dropLat: z.number().min(-90).max(90),
      dropLng: z.number().min(-180).max(180),
      dropLabel: z.string().trim().max(300).default(""),
      offeredFare: z.number().int().min(0).max(100000),
      paymentMethod: z.enum(["cash", "online"]),
    }),
    response: z.object({ ride: rideShape }),
    async handler(ctx, args) {
      const db = ctx.db();
      if (args.offeredFare < 0) throw new Error("Kiraya ghalat hai.");
      const s = await getSettings(db);
      const distanceKm = roadDistanceKm(
        args.pickupLat,
        args.pickupLng,
        args.dropLat,
        args.dropLng,
      );
      const suggestedFare = suggestFare(
        distanceKm,
        s.fareBaseRs,
        s.farePerKmRs,
        s.fareMinRs,
      );
      const inserted = await db
        .insert(schema.rides)
        .values({
          passengerName: args.passengerName,
          passengerPhone: args.passengerPhone,
          pickupLat: args.pickupLat,
          pickupLng: args.pickupLng,
          pickupLabel: args.pickupLabel,
          dropLat: args.dropLat,
          dropLng: args.dropLng,
          dropLabel: args.dropLabel,
          distanceKm: Math.round(distanceKm * 100) / 100,
          suggestedFare,
          offeredFare: args.offeredFare,
          paymentMethod: args.paymentMethod,
          status: "requested",
        })
        .returning();
      const row = inserted[0];
      if (!row) throw new Error("Ride save nahi ho saki.");
      ctx.invalidateQueries();
      return { ride: toRide(row) };
    },
  }),

  "passenger.listNearbyDrivers": defineAction({
    description: "Pickup ke aas-paas (10 km) online approved drivers dikhata hai, nazdeek se door.",
    request: z.object({
      lat: z.number().min(-90).max(90),
      lng: z.number().min(-180).max(180),
    }),
    response: z.object({
      drivers: z.array(
        z.object({
          id: z.number(),
          name: z.string(),
          bikeModel: z.string(),
          bikeNumber: z.string(),
          rating: z.number(),
          distanceKm: z.number(),
          etaMin: z.number(),
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db();
      const rows = await db
        .select()
        .from(schema.drivers)
        .where(
          and(eq(schema.drivers.status, "approved"), eq(schema.drivers.online, 1)),
        );
      const nearby = rows
        .filter((d: DriverRow) => d.lat !== null && d.lng !== null)
        .map((d: DriverRow) => {
          const distanceKm = haversineKm(args.lat, args.lng, d.lat as number, d.lng as number);
          return {
            id: d.id,
            name: d.name,
            bikeModel: d.bikeModel,
            bikeNumber: d.bikeNumber,
            rating: d.rating,
            distanceKm: Math.round(distanceKm * 100) / 100,
            etaMin: etaMin(distanceKm) + 2,
            _km: distanceKm,
          };
        })
        .filter((d: { _km: number }) => d._km <= 10)
        .sort((a: { _km: number }, b: { _km: number }) => a._km - b._km)
        .map(({ _km, ...rest }: { _km: number }) => rest);
      return { drivers: nearby };
    },
  }),

  "passenger.listOffers": defineAction({
    description: "Aik ride par drivers ki offers dikhata hai.",
    request: z.object({ rideId: z.number().int().positive() }),
    response: z.object({ offers: z.array(offerShape) }),
    async handler(ctx, args) {
      const db = ctx.db();
      await requireRide(db, args.rideId);
      const rows = await db
        .select()
        .from(schema.offers)
        .where(eq(schema.offers.rideId, args.rideId))
        .orderBy(desc(schema.offers.id));
      const offers: z.infer<typeof offerShape>[] = [];
      for (const r of rows) offers.push(await toOffer(db, r));
      return { offers };
    },
  }),

  "passenger.acceptOffer": defineAction({
    description: "Passenger kisi driver ki offer qubool karta hai — ride us driver ko mil jati hai.",
    request: z.object({
      rideId: z.number().int().positive(),
      offerId: z.number().int().positive(),
      passengerPhone: z.string().trim().min(7).max(20),
    }),
    response: z.object({ ride: rideShape }),
    async handler(ctx, args) {
      const db = ctx.db();
      const ride = await requireRide(db, args.rideId);
      if (ride.status !== "requested")
        throw new Error("Ye ride ab requested nahi hai — offer qubool nahi ho sakti.");
      if (ride.passengerPhone !== args.passengerPhone)
        throw new Error("Ye ride aap ki nahi hai.");
      const offerRows = await db
        .select()
        .from(schema.offers)
        .where(eq(schema.offers.id, args.offerId))
        .limit(1);
      const offer = offerRows[0];
      if (!offer || offer.rideId !== args.rideId)
        throw new Error("Offer nahi mili.");
      if (offer.status !== "pending")
        throw new Error("Ye offer ab pending nahi hai.");
      await db
        .update(schema.offers)
        .set({ status: "accepted" })
        .where(eq(schema.offers.id, offer.id));
      await db
        .update(schema.offers)
        .set({ status: "declined" })
        .where(
          and(
            eq(schema.offers.rideId, ride.id),
            eq(schema.offers.status, "pending"),
          ),
        );
      const updated = await db
        .update(schema.rides)
        .set({
          status: "accepted",
          driverId: offer.driverId,
          finalFare: offer.fare,
          acceptedAt: new Date(),
        })
        .where(eq(schema.rides.id, ride.id))
        .returning();
      const row = updated[0];
      if (!row) throw new Error("Ride update nahi ho saki.");
      ctx.invalidateQueries();
      return { ride: toRide(row) };
    },
  }),

  "passenger.getRide": defineAction({
    description: "Aik ride ki tafseel + assigned driver (agar ho) batata hai.",
    request: z.object({ rideId: z.number().int().positive() }),
    response: z.object({
      ride: rideShape,
      driver: z
        .object({
          id: z.number(),
          name: z.string(),
          phone: z.string(),
          bikeModel: z.string(),
          bikeNumber: z.string(),
          rating: z.number(),
          lat: z.number().nullable(),
          lng: z.number().nullable(),
        })
        .nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db();
      const ride = await requireRide(db, args.rideId);
      let driver = null;
      if (ride.driverId) {
        const dRows = await db
          .select()
          .from(schema.drivers)
          .where(eq(schema.drivers.id, ride.driverId))
          .limit(1);
        const d = dRows[0];
        if (d) {
          driver = {
            id: d.id,
            name: d.name,
            phone: d.phone,
            bikeModel: d.bikeModel,
            bikeNumber: d.bikeNumber,
            rating: d.rating,
            lat: d.lat,
            lng: d.lng,
          };
        }
      }
      return { ride: toRide(ride), driver };
    },
  }),

  "passenger.listMyRides": defineAction({
    description: "Passenger ki aakhri 20 rides dikhata hai (phone number se).",
    request: z.object({ phone: z.string().trim().min(7).max(20) }),
    response: z.object({ rides: z.array(rideShape) }),
    async handler(ctx, args) {
      const db = ctx.db();
      const rows = await db
        .select()
        .from(schema.rides)
        .where(eq(schema.rides.passengerPhone, args.phone))
        .orderBy(desc(schema.rides.id))
        .limit(20);
      return { rides: rows.map(toRide) };
    },
  }),

  "passenger.cancelRide": defineAction({
    description: "Passenger apni ride cancel karta hai (sirf requested ya accepted hon to).",
    request: z.object({
      rideId: z.number().int().positive(),
      phone: z.string().trim().min(7).max(20),
    }),
    response: okResponse,
    handler: async (ctx, args): Promise<z.infer<typeof okResponse>> => {
      const db = ctx.db();
      const ride = await requireRide(db, args.rideId);
      if (ride.passengerPhone !== args.phone)
        throw new Error("Ye ride aap ki nahi hai.");
      if (ride.status !== "requested" && ride.status !== "accepted")
        throw new Error("Ye ride ab cancel nahi ho sakti.");
      await db
        .update(schema.rides)
        .set({ status: "cancelled" })
        .where(eq(schema.rides.id, ride.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  "passenger.rateRide": defineAction({
    description: "Passenger poori hui ride ko 1–5 stars deta hai; driver ki rating running average se update hoti hai.",
    request: z.object({
      rideId: z.number().int().positive(),
      rating: z.number().int().min(1).max(5),
    }),
    response: okResponse,
    handler: async (ctx, args): Promise<z.infer<typeof okResponse>> => {
      const db = ctx.db();
      const ride = await requireRide(db, args.rideId);
      if (ride.status !== "completed")
        throw new Error("Sirf poori hui ride ko rating di ja sakti hai.");
      if (!ride.driverId) throw new Error("Is ride ka koi driver nahi tha.");
      const driver = await requireDriver(db, ride.driverId);
      // Running average: purani rating ridesCompleted rides par based hai.
      const count = Math.max(driver.ridesCompleted, 1);
      const newRating =
        Math.round((((driver.rating * count) + args.rating) / (count + 1)) * 10) / 10;
      await db
        .update(schema.drivers)
        .set({ rating: newRating })
        .where(eq(schema.drivers.id, driver.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  "driver.register": defineAction({
    description: "Naya driver register karta hai — registration pehle pending hoti hai, Owner approve kare ga.",
    request: z.object({
      name: z.string().trim().min(2).max(80),
      phone: z.string().trim().min(7).max(20),
      bikeNumber: z.string().trim().min(1).max(20),
      bikeModel: z.string().trim().min(1).max(60),
      cnic: z.string().trim().min(5).max(20),
    }),
    response: z.object({ driver: driverShape }),
    async handler(ctx, args) {
      const db = ctx.db();
      const existing = await db
        .select()
        .from(schema.drivers)
        .where(eq(schema.drivers.phone, args.phone))
        .limit(1);
      if (existing[0]) {
        throw new Error("Is number se pehle se registration hai.");
      }
      const inserted = await db
        .insert(schema.drivers)
        .values({
          name: args.name,
          phone: args.phone,
          bikeNumber: args.bikeNumber,
          bikeModel: args.bikeModel,
          cnic: args.cnic,
          status: "pending",
        })
        .returning();
      const row = inserted[0];
      if (!row) throw new Error("Registration save nahi ho saki.");
      ctx.invalidateQueries();
      return { driver: toDriver(row) };
    },
  }),

  "driver.setOnline": defineAction({
    description: "Driver online/offline hota hai (sirf approved driver). Cash limit poori ho to online nahi ho sakta.",
    request: z.object({
      driverId: z.number().int().positive(),
      online: z.number().int().min(0).max(1),
      lat: z.number().min(-90).max(90).optional(),
      lng: z.number().min(-180).max(180).optional(),
    }),
    response: okResponse,
    handler: async (ctx, args): Promise<z.infer<typeof okResponse>> => {
      const db = ctx.db();
      const driver = await requireDriver(db, args.driverId);
      if (driver.status !== "approved")
        throw new Error("Registration abhi approve nahi hui.");
      if (args.online === 1) {
        const s = await getSettings(db);
        if (driver.cashBalance >= s.cashLimitRs)
          throw new Error(
            `Cash limit poori ho gayi (Rs ${s.cashLimitRs}) — pehle settlement karein.`,
          );
      }
      await db
        .update(schema.drivers)
        .set({
          online: args.online,
          lat: args.lat ?? driver.lat,
          lng: args.lng ?? driver.lng,
          lastSeen: new Date(),
        })
        .where(eq(schema.drivers.id, driver.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  "driver.listRequests": defineAction({
    description: "Driver ko aas-paas (10 km) ki nayi ride requests dikhata hai, nayi pehle.",
    request: z.object({ driverId: z.number().int().positive() }),
    response: z.object({ rides: z.array(rideShape) }),
    async handler(ctx, args) {
      const db = ctx.db();
      const driver = await requireDriver(db, args.driverId);
      const rows = await db
        .select()
        .from(schema.rides)
        .where(eq(schema.rides.status, "requested"))
        .orderBy(desc(schema.rides.id))
        .limit(50);
      if (driver.lat === null || driver.lng === null) return { rides: [] };
      const nearby = rows
        .filter(
          (r: RideRow) =>
            haversineKm(driver.lat as number, driver.lng as number, r.pickupLat, r.pickupLng) <= 10,
        )
        .slice(0, 20);
      return { rides: nearby.map(toRide) };
    },
  }),

  "driver.counterOffer": defineAction({
    description: "Driver ride par apna kiraya offer karta hai — aik ride par aik driver ki sirf aik pending offer hoti hai (dobara bheje to update hoti hai).",
    request: z.object({
      rideId: z.number().int().positive(),
      driverId: z.number().int().positive(),
      fare: z.number().int().min(0).max(100000),
    }),
    response: z.object({
      offer: z.object({
        id: z.number(),
        ride_id: z.number(),
        driver_id: z.number(),
        fare: z.number(),
        status: z.enum(["pending", "accepted", "declined"]),
        created_at: z.string(),
      }),
    }),
    async handler(ctx, args) {
      const db = ctx.db();
      const ride = await requireRide(db, args.rideId);
      if (ride.status !== "requested")
        throw new Error("Ye ride ab requested nahi hai — offer nahi bheji ja sakti.");
      await requireDriver(db, args.driverId);
      const existing = await db
        .select()
        .from(schema.offers)
        .where(
          and(
            eq(schema.offers.rideId, args.rideId),
            eq(schema.offers.driverId, args.driverId),
            eq(schema.offers.status, "pending"),
          ),
        )
        .limit(1);
      if (existing[0]) {
        const updated = await db
          .update(schema.offers)
          .set({ fare: args.fare })
          .where(eq(schema.offers.id, existing[0].id))
          .returning();
        const row = updated[0];
        if (!row) throw new Error("Offer update nahi ho saki.");
        ctx.invalidateQueries();
        return {
          offer: {
            id: row.id,
            ride_id: row.rideId,
            driver_id: row.driverId,
            fare: row.fare,
            status: row.status,
            created_at: row.createdAt.toISOString(),
          },
        };
      }
      const inserted = await db
        .insert(schema.offers)
        .values({ rideId: args.rideId, driverId: args.driverId, fare: args.fare, status: "pending" })
        .returning();
      const row = inserted[0];
      if (!row) throw new Error("Offer save nahi ho saki.");
      ctx.invalidateQueries();
      return {
        offer: {
          id: row.id,
          ride_id: row.rideId,
          driver_id: row.driverId,
          fare: row.fare,
          status: row.status,
          created_at: row.createdAt.toISOString(),
        },
      };
    },
  }),

  "driver.acceptRide": defineAction({
    description: "Driver ride seedha qubool karta hai (passenger ke offered kiraye par) — baqi offers decline ho jati hain.",
    request: z.object({
      rideId: z.number().int().positive(),
      driverId: z.number().int().positive(),
    }),
    response: z.object({ ride: rideShape }),
    async handler(ctx, args) {
      const db = ctx.db();
      const ride = await requireRide(db, args.rideId);
      if (ride.status !== "requested")
        throw new Error("Ye ride ab requested nahi hai.");
      await requireDriver(db, args.driverId);
      // Is driver ki purani offer ho to use accepted karo, warna nayi row banao.
      const existing = await db
        .select()
        .from(schema.offers)
        .where(
          and(
            eq(schema.offers.rideId, args.rideId),
            eq(schema.offers.driverId, args.driverId),
          ),
        )
        .limit(1);
      if (existing[0]) {
        await db
          .update(schema.offers)
          .set({ status: "accepted", fare: ride.offeredFare })
          .where(eq(schema.offers.id, existing[0].id));
      } else {
        await db.insert(schema.offers).values({
          rideId: ride.id,
          driverId: args.driverId,
          fare: ride.offeredFare,
          status: "accepted",
        });
      }
      await db
        .update(schema.offers)
        .set({ status: "declined" })
        .where(
          and(
            eq(schema.offers.rideId, ride.id),
            eq(schema.offers.status, "pending"),
          ),
        );
      const updated = await db
        .update(schema.rides)
        .set({
          status: "accepted",
          driverId: args.driverId,
          finalFare: ride.offeredFare,
          acceptedAt: new Date(),
        })
        .where(eq(schema.rides.id, ride.id))
        .returning();
      const row = updated[0];
      if (!row) throw new Error("Ride update nahi ho saki.");
      ctx.invalidateQueries();
      return { ride: toRide(row) };
    },
  }),

  "driver.updateRideStatus": defineAction({
    description: "Driver ride ka status badalta hai — arriving, on_trip, ya completed. Completed par cash hisaab update hota hai.",
    request: z.object({
      rideId: z.number().int().positive(),
      driverId: z.number().int().positive(),
      status: z.enum(["arriving", "on_trip", "completed"]),
    }),
    response: z.object({ ride: rideShape }),
    async handler(ctx, args) {
      const db = ctx.db();
      const ride = await requireRide(db, args.rideId);
      if (ride.driverId !== args.driverId)
        throw new Error("Ye ride aap ki nahi hai.");
      if (ride.status === "completed" || ride.status === "cancelled")
        throw new Error("Ye ride pehle hi khatam ho chuki hai.");
      const driver = await requireDriver(db, args.driverId);
      const now = new Date();
      const updated = await db
        .update(schema.rides)
        .set({
          status: args.status,
          completedAt: args.status === "completed" ? now : ride.completedAt,
        })
        .where(eq(schema.rides.id, ride.id))
        .returning();
      const row = updated[0];
      if (!row) throw new Error("Ride update nahi ho saki.");
      if (args.status === "completed") {
        const patch: { ridesCompleted: number; cashBalance?: number } = {
          ridesCompleted: driver.ridesCompleted + 1,
        };
        if (ride.paymentMethod === "cash" && ride.finalFare) {
          patch.cashBalance = driver.cashBalance + ride.finalFare;
        }
        await db
          .update(schema.drivers)
          .set(patch)
          .where(eq(schema.drivers.id, driver.id));
      }
      ctx.invalidateQueries();
      return { ride: toRide(row) };
    },
  }),

  "driver.myRides": defineAction({
    description: "Driver ki aakhri 20 rides dikhata hai.",
    request: z.object({ driverId: z.number().int().positive() }),
    response: z.object({ rides: z.array(rideShape) }),
    async handler(ctx, args) {
      const db = ctx.db();
      await requireDriver(db, args.driverId);
      const rows = await db
        .select()
        .from(schema.rides)
        .where(eq(schema.rides.driverId, args.driverId))
        .orderBy(desc(schema.rides.id))
        .limit(20);
      return { rides: rows.map(toRide) };
    },
  }),

  "driver.myEarnings": defineAction({
    description: "Driver ki kamai — poori rides, total kamai, commission, cash balance aur pending settlement.",
    request: z.object({ driverId: z.number().int().positive() }),
    response: z.object({
      totalRides: z.number(),
      totalEarned: z.number(),
      commissionOwed: z.number(),
      cashBalance: z.number(),
      pendingSettlement: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db();
      const driver = await requireDriver(db, args.driverId);
      const s = await getSettings(db);
      const completed = await db
        .select()
        .from(schema.rides)
        .where(
          and(
            eq(schema.rides.driverId, args.driverId),
            eq(schema.rides.status, "completed"),
          ),
        );
      const totalEarned = completed.reduce(
        (sum: number, r: RideRow) => sum + (r.finalFare ?? 0),
        0,
      );
      const pending = await db
        .select()
        .from(schema.settlements)
        .where(
          and(
            eq(schema.settlements.driverId, args.driverId),
            eq(schema.settlements.status, "pending"),
          ),
        );
      const pendingSettlement = pending.reduce((sum: number, x: SettlementRow) => sum + x.amount, 0);
      return {
        totalRides: completed.length,
        totalEarned,
        commissionOwed: Math.round((totalEarned * s.commissionPercent) / 100),
        cashBalance: driver.cashBalance,
        pendingSettlement,
      };
    },
  }),

  "driver.requestSettlement": defineAction({
    description: "Driver apna cash balance Owner ko online bhejne ki request karta hai (JazzCash / Easypaisa / SadaPay).",
    request: z.object({
      driverId: z.number().int().positive(),
      amount: z.number().int().positive(),
      method: z.enum(["jazzcash", "easypaisa", "sadapay"]),
    }),
    response: z.object({ settlement: settlementShape }),
    async handler(ctx, args) {
      const db = ctx.db();
      const driver = await requireDriver(db, args.driverId);
      if (args.amount > driver.cashBalance)
        throw new Error(
          `Amount cash balance (Rs ${driver.cashBalance}) se zyada nahi ho sakti.`,
        );
      const inserted = await db
        .insert(schema.settlements)
        .values({
          driverId: driver.id,
          amount: args.amount,
          method: args.method,
          status: "pending",
        })
        .returning();
      const row = inserted[0];
      if (!row) throw new Error("Settlement save nahi ho saki.");
      ctx.invalidateQueries();
      return { settlement: await toSettlement(db, row) };
    },
  }),

  "owner.dashboard": defineAction({
    description: "Owner dashboard — aaj ki rides, commission, online drivers aur pending registrations.",
    request: z.object({}),
    response: z.object({
      stats: z.object({
        driversTotal: z.number(),
        driversOnline: z.number(),
        ridesToday: z.number(),
        ridesCompleted: z.number(),
        commissionToday: z.number(),
      }),
      recentRides: z.array(rideShape),
      pendingDrivers: z.array(driverShape),
    }),
    async handler(ctx) {
      const db = ctx.db();
      const s = await getSettings(db);
      const startOfDay = new Date();
      startOfDay.setHours(0, 0, 0, 0);
      const allDrivers = await db.select().from(schema.drivers);
      const allRides = await db.select().from(schema.rides);
      const today = allRides.filter((r: RideRow) => r.createdAt >= startOfDay);
      const completedToday = today.filter((r: RideRow) => r.status === "completed");
      const commissionToday = Math.round(
        (completedToday.reduce((sum: number, r: RideRow) => sum + (r.finalFare ?? 0), 0) *
          s.commissionPercent) /
          100,
      );
      const recent = await db
        .select()
        .from(schema.rides)
        .orderBy(desc(schema.rides.id))
        .limit(10);
      const pending = await db
        .select()
        .from(schema.drivers)
        .where(eq(schema.drivers.status, "pending"))
        .orderBy(desc(schema.drivers.id));
      return {
        stats: {
          driversTotal: allDrivers.length,
          driversOnline: allDrivers.filter((d: DriverRow) => d.online === 1).length,
          ridesToday: today.length,
          ridesCompleted: allRides.filter((r: RideRow) => r.status === "completed").length,
          commissionToday,
        },
        recentRides: recent.map(toRide),
        pendingDrivers: pending.map(toDriver),
      };
    },
  }),

  "owner.listDrivers": defineAction({
    description: "Owner ke liye saare drivers ki list — status ke saath.",
    request: z.object({}),
    response: z.object({ drivers: z.array(driverShape) }),
    async handler(ctx) {
      const db = ctx.db();
      const rows = await db
        .select()
        .from(schema.drivers)
        .orderBy(desc(schema.drivers.id));
      return { drivers: rows.map(toDriver) };
    },
  }),

  "owner.approveDriver": defineAction({
    description: "Owner driver ko approve ya reject karta hai.",
    request: z.object({
      driverId: z.number().int().positive(),
      approved: z.boolean(),
    }),
    response: okResponse,
    handler: async (ctx, args): Promise<z.infer<typeof okResponse>> => {
      const db = ctx.db();
      await requireDriver(db, args.driverId);
      await db
        .update(schema.drivers)
        .set({ status: args.approved ? "approved" : "rejected" })
        .where(eq(schema.drivers.id, args.driverId));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  "owner.listRides": defineAction({
    description: "Owner ke liye rides ki list (status filter ke saath), nayi pehle.",
    request: z.object({
      status: z
        .enum(["requested", "accepted", "arriving", "on_trip", "completed", "cancelled"])
        .optional(),
    }),
    response: z.object({ rides: z.array(rideShape) }),
    async handler(ctx, args) {
      const db = ctx.db();
      const rows = args.status
        ? await db
            .select()
            .from(schema.rides)
            .where(eq(schema.rides.status, args.status))
            .orderBy(desc(schema.rides.id))
            .limit(50)
        : await db
            .select()
            .from(schema.rides)
            .orderBy(desc(schema.rides.id))
            .limit(50);
      return { rides: rows.map(toRide) };
    },
  }),

  "owner.setCommission": defineAction({
    description: "Owner commission percent set karta hai (0–30%).",
    request: z.object({ percent: z.number().int().min(0).max(30) }),
    response: okResponse,
    handler: async (ctx, args): Promise<z.infer<typeof okResponse>> => {
      const db = ctx.db();
      await setSetting(db, "commissionPercent", String(args.percent));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  "owner.setFare": defineAction({
    description: "Owner fare formula set karta hai — base fare, per-km rate aur minimum fare.",
    request: z.object({
      fareBaseRs: z.number().int().min(0).max(10000),
      farePerKmRs: z.number().int().min(0).max(1000),
      fareMinRs: z.number().int().min(0).max(10000),
    }),
    response: okResponse,
    handler: async (ctx, args): Promise<z.infer<typeof okResponse>> => {
      const db = ctx.db();
      await setSetting(db, "fareBaseRs", String(args.fareBaseRs));
      await setSetting(db, "farePerKmRs", String(args.farePerKmRs));
      await setSetting(db, "fareMinRs", String(args.fareMinRs));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  "owner.setServiceArea": defineAction({
    description: "Owner service area set karta hai — sheher ka naam, center aur radius (km).",
    request: z.object({
      name: z.string().trim().min(1).max(80),
      centerLat: z.number().min(-90).max(90),
      centerLng: z.number().min(-180).max(180),
      radiusKm: z.number().min(1).max(500),
    }),
    response: okResponse,
    handler: async (ctx, args): Promise<z.infer<typeof okResponse>> => {
      const db = ctx.db();
      await setSetting(
        db,
        "serviceArea",
        JSON.stringify({
          name: args.name,
          centerLat: args.centerLat,
          centerLng: args.centerLng,
          radiusKm: args.radiusKm,
        }),
      );
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  "owner.listSettlements": defineAction({
    description: "Owner ke liye settlement requests ki list — pending pehle, phir confirmed.",
    request: z.object({
      status: z.enum(["pending", "confirmed"]).optional(),
    }),
    response: z.object({ settlements: z.array(settlementShape) }),
    async handler(ctx, args) {
      const db = ctx.db();
      const rows = args.status
        ? await db
            .select()
            .from(schema.settlements)
            .where(eq(schema.settlements.status, args.status))
            .orderBy(desc(schema.settlements.id))
            .limit(100)
        : await db
            .select()
            .from(schema.settlements)
            .orderBy(desc(schema.settlements.id))
            .limit(100);
      const settlements: z.infer<typeof settlementShape>[] = [];
      for (const r of rows) settlements.push(await toSettlement(db, r));
      return { settlements };
    },
  }),

  "owner.confirmSettlement": defineAction({
    description: "Owner settlement confirm karta hai — driver ka cash balance utni amount se kam ho jata hai.",
    request: z.object({ settlementId: z.number().int().positive() }),
    response: okResponse,
    handler: async (ctx, args): Promise<z.infer<typeof okResponse>> => {
      const db = ctx.db();
      const rows = await db
        .select()
        .from(schema.settlements)
        .where(eq(schema.settlements.id, args.settlementId))
        .limit(1);
      const s = rows[0];
      if (!s) throw new Error("Settlement nahi mili.");
      if (s.status === "confirmed")
        throw new Error("Ye settlement pehle hi confirm ho chuki hai.");
      const driver = await requireDriver(db, s.driverId);
      await db
        .update(schema.settlements)
        .set({ status: "confirmed", confirmedAt: new Date() })
        .where(eq(schema.settlements.id, args.settlementId));
      await db
        .update(schema.drivers)
        .set({ cashBalance: Math.max(0, driver.cashBalance - s.amount) })
        .where(eq(schema.drivers.id, driver.id));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  "owner.setCashLimit": defineAction({
    description: "Owner driver cash limit set karta hai (Rs) — is se zyada cash ho to driver online nahi ho sakta.",
    request: z.object({ cashLimitRs: z.number().int().min(0).max(1000000) }),
    response: okResponse,
    handler: async (ctx, args): Promise<z.infer<typeof okResponse>> => {
      const db = ctx.db();
      await setSetting(db, "cashLimitRs", String(args.cashLimitRs));
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  ownerStatus: defineAction({
    description:
      "Batata hai ke is browser mein Owner tab khula hai ya PIN chahiye. Standalone server cookie check karta hai.",
    request: z.object({}),
    response: z.object({ authenticated: z.boolean() }),
    async handler() {
      let pinConfigured = false;
      try {
        pinConfigured = Boolean(
          typeof process !== "undefined" && process.env?.OWNER_PIN,
        );
      } catch {
        pinConfigured = false;
      }
      return { authenticated: !pinConfigured };
    },
  }),

  verifyOwnerPin: defineAction({
    description:
      "Owner PIN check karta hai. Standalone server PIN milne par Owner cookie lagata hai.",
    request: z.object({ pin: z.string().trim().min(1).max(32) }),
    response: z.object({ ok: z.boolean() }),
    async handler(_ctx, args) {
      let pin = "";
      try {
        pin =
          typeof process !== "undefined" ? (process.env?.OWNER_PIN ?? "") : "";
      } catch {
        pin = "";
      }
      if (!pin) throw new Error("Owner PIN set nahi hai.");
      return { ok: args.pin === pin };
    },
  }),
};
