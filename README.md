# Bike Wala — Standalone Deploy (Railway + Neon, FREE)

Bike Wala — bike ride-hailing app, inDrive style: **RIDES ONLY, no
delivery**. Passenger apna kiraya offer karta hai, driver apna kiraya
offer karta hai, dono mein se aik qubool hota hai.
**Rs 0, no card** — Railway free trial, phir $1/month credit (Speedy
Bites jaisa) + Neon free Postgres + OpenStreetMap (Nominatim/OSRM, free,
koi key nahi).

## Is package mein kya hai

| Cheez | File |
|---|---|
| Standalone server (Bun) — static client + `POST /actions` | `server/server.ts` |
| Actions (zod request/response, Roman Urdu errors) | `server/actions.ts` |
| Geo: Nominatim search + OSRM route + haversine fallback | `server/geo.ts` |
| Postgres schema (`bw_` prefix — shared Neon DB mein alag) | `server/schema.ts` |
| DB layer: Neon Postgres ya embedded PGlite (local test) | `server/db.ts` |
| Owner PIN auth (cookie token + rate limit) | `server/owner-auth.ts` |
| Built clients (teen split apps) | `client-dist-passenger/`, `client-dist-driver/`, `client-dist-owner/` |
| PWA files: manifest + service worker + icons | `public-passenger/`, `public-driver/`, `public-owner/` |
| Chooser page + privacy page + assetlinks | `chooser.html`, `privacy.html`, `.well-known/assetlinks.json` |
| Docker | `Dockerfile` |
| Tools: client build, e2e test | `tools/` |

## Kaise chalta hai

Client sirf `POST /actions {action, args}` karta hai — wahi contract jo
Muse SDK client istemal karta hai. Server actions ko validate karta hai
(zod), chalata hai, aur `{data}` / `{error}` wapas karta hai.

Owner PIN: `OWNER_PIN` env var se. PIN milne par server HttpOnly cookie
(`bw_owner`, 7 din) lagata hai; Owner wali actions (driver approve,
rides dekhna, commission/fare, settlement confirm) sirf us cookie ke
saath chalti hain. 5 ghalat PIN ke baad 5 minute lock.

## Local test (is VM par)

```bash
cd deploy
bun install
bun run dev          # PG_LITE=1, OWNER_PIN=1234, http://localhost:3000
bash tools/e2e-test.sh http://localhost:3000
```

`bun run dev` embedded PGlite database istemal karta hai (asal Postgres
engine, koi server install nahi chahiye). Pehli baar khulte hi settings
seed hoti hain: commission 10%, base fare Rs 50, Rs 15/km, min fare
Rs 60, cash limit Rs 5000, service area Lahore (30 km radius).

Client dobara build karna ho (ts-space source badalne ke baad):

```bash
bun tools/build-client-app.mjs passenger  # /passenger/
bun tools/build-client-app.mjs driver     # /driver/
bun tools/build-client-app.mjs owner      # /owner/
bun run build-client                      # teeno aik saath
```

## Teen apps + scopes

EK service, teen frontends — har app ka apna manifest + service worker +
scope hai, aur scopes **disjoint** hain (koi overlap nahi), taake Chrome
kisi aik installed app ke andar doosri ka link na khole:

| App | Route | Scope | Manifest |
|---|---|---|---|
| Passenger — "Bike Wala" | /passenger/ | /passenger/ | /passenger/manifest-passenger.webmanifest |
| Driver — "Bike Wala Driver" | /driver/ | /driver/ | /driver/manifest-driver.webmanifest |
| Owner — "Bike Wala Owner" | /owner/ | /owner/ | /owner/manifest-owner.webmanifest |

Root `/` sirf aik halka chooser page hai (chooser.html) — koi app, koi
manifest, koi scope nahi.

## Ride flow (kaise kaam karta hai)

1. Passenger pickup/drop + apna offered kiraya bhejta hai
   (`passenger.requestRide`) — fasla + suggested kiraya server nikalta hai.
2. Aas-paas ke online approved drivers ko request nazar aati hai
   (`driver.listRequests`, 10 km).
3. Driver apna kiraya offer karta hai (`driver.counterOffer`) — ya ride
   seedha qubool kar leta hai (`driver.acceptRide`, offered kiraye par).
4. Passenger kisi offer ko qubool karta hai (`passenger.acceptOffer`) —
   ride accepted, baqi offers decline.
5. Driver status badalta hai: arriving → on_trip → completed. Completed
   par cash ride ka kiraya driver ke cash balance mein jata hai.
6. Cash limit (default Rs 5000) poori ho to driver online nahi ho sakta —
   pehle settlement request (`driver.requestSettlement`, JazzCash /
   Easypaisa / SadaPay) aur Owner confirm (`owner.confirmSettlement`).

## Deploy (Railway + Neon)

Poora step-by-step: `DEPLOY-CHECKLIST.md` dekhein. Mukhtasar:

1. **GitHub repo banayein** (amir-speedybites/bike-wala) aur is `deploy/`
   folder ka content push karein.
2. **Neon** (neon.tech) par **NAYA free database** banayein — Speedy Bites
   ka database kabhi reuse NA karein (tables `bw_` prefix se alag hain,
   lekin data alag hona chahiye). Pooled connection string copy karein
   (`sslmode=require`).
3. **Railway** par new project → GitHub repo → service from Dockerfile →
   `DATABASE_URL` (Neon string) aur `OWNER_PIN` set karein → deploy.
   **Auto-deploy BROKEN hai (Speedy Bites jaisa)** — har push ke baad
   Railway dashboard se manual "Check for updates → Update" karna parta hai.
4. URL mile ga: `https://bike-wala-production.up.railway.app` (naam Railway
   par tay hota hai). Pehli baar Owner tab se PIN daal kar pehla driver
   approve karein.

## Cost / limits (Dec 2026, free tiers)

- Railway: $5 free-trial credit, 30 din, phir Free plan $1/month credit
  (usage zyada ho to service pause ho sakti hai). **Koi card nahi.**
- Neon free: 1 GB storage, 100 CU-hours/mo, 5 min idle ke baad
  scale-to-zero (pehli query ~1 sec). Kabhi expire nahi hota.
- OpenStreetMap Nominatim + OSRM: free, koi key nahi, koi account nahi.
  Usage policy: 1 request/second max — app ki traffic is se bohat kam hai.
- Maps client mein: OpenStreetMap/Leaflet (free, no key) — Google Maps nahi.

## TWA / Play Store notes

- `/.well-known/assetlinks.json` mein **placeholder fingerprint** hai
  (`REPLACE_WITH_SHA256_FROM_PLAY_KEYSTORE`). Amir jab Play keystore
  banaye ga, us ki SHA-256 fingerprint yahan daalni hai — us ke baghair
  Android App Links / TWA verify nahi ho ga. (JSON mein comment nahi
  likh sakte, is liye ye note yahan hai.)
- Privacy policy page: `/privacy` (Play Store listing ke liye).
- App ke naam install label hain: Passenger "Bike Wala", Driver
  "Bike Wala Driver", Owner "Bike Wala Owner".

## Kya nahi hai / hadood

- Database abhi **empty** shuru hoti hai — pehla driver register kar ke
  Owner se approve karwana pare ga.
- Owner PIN simple gate hai (test ke liye kaafi) — bank-grade auth nahi.
- OSRM/Nominatim down hon to route/search haversine fallback / khaali
  result deta hai — ride flow nahi rukta (fasla server haversine se
  nikalta hai).
- Client bundle is package mein **built** shamil hai; ts-space source
  badle to `build-client-app.mjs` dobara chalani hai.
- Speedy Bites wala data (Neon) is deploy mein carry nahi hota — dono
  alag databases hain.
