# Bike Wala — Deploy Checklist

Speedy Bites hosting checklist ka pattern (manual steps — Railway
auto-deploy **BROKEN** hai, har push ke baad manual Update zaroori hai).

## 0. Pre-deploy (is VM par — pehle se done, dobara check karein)

- [x] `cd deploy && bun install` — kamyab
- [x] `bun run typecheck` — pass
- [x] `PG_LITE=1 OWNER_PIN=1234 bun run server/server.ts` — `/healthz` ok
- [x] `bash tools/e2e-test.sh http://localhost:3000` — full ride flow pass
- [x] Teen client builds deliver hon (doosre builders): `client-dist-passenger/`,
      `client-dist-driver/`, `client-dist-owner/` + `public-*/` (manifest, sw, icons)
      — **built + verified 2026-12-05 ~17:10 PKT** (Tailwind utilities compiled,
      manifest links injected, teeno apps local server par 200 OK).

## 1. GitHub repo (Amir ke account se)

- [ ] GitHub par **naya repo** `amir-speedybites/bike-wala` banayein (public ya private — dono chalte hain).
- [ ] Is `deploy/` folder ka content repo ki **root** mein push karein
      (root mein `Dockerfile` + `package.json` hon — Railway wahi dhoondta hai).
- [ ] **Koi secret commit NA karein**: `OWNER_PIN`, `DATABASE_URL`, PIN
      values — sirf env vars mein (neeche step 3). `.gitignore` mein
      `node_modules/` + `data/` hain.

## 2. Neon — NAYA free database (Speedy Bites wala reuse NA karein)

- [ ] Neon (neon.tech) par **naya project** ya maujooda project mein
      **nayi database** banayein — naam: `bike-wala`.
      (Tables `bw_` prefix se alag hain, lekin data alag database mein
      hona chahiye — Speedy Bites ki database kabhi share NA karein.)
- [ ] Connection string copy karein — **pooled** wala, `sslmode=require`
      ke saath. (Neon dashboard → Connect → Pooled connection.)
- [ ] Pehli baar server chalte hi tables + settings auto-create hote hain
      (migrate + seed: commission 10%, fare Rs 50 + Rs 15/km, min Rs 60,
      cash limit Rs 5000, Lahore 30 km).

## 3. Railway — service

- [ ] Railway (railway.app) par **new project** → "Deploy from GitHub repo"
      → `amir-speedybites/bike-wala` chunein.
- [ ] Service settings: builder **Dockerfile** (repo root wala).
- [ ] Variables set karein:
      - `DATABASE_URL` = Neon pooled connection string (step 2)
      - `OWNER_PIN` = Amir khud chune (4–6 digits, aasan sequence nahi)
      - `PORT` — **set NA karein** (Railway khud set karta hai)
- [ ] Deploy karein → URL mile ga (jaise
      `https://bike-wala-production.up.railway.app`).
- [ ] **Har push ke baad**: Railway dashboard → service → "Check for
      updates → Update" (manual — auto-deploy broken hai, Speedy Bites jaisa).

## 4. Smoke test (live URL par)

- [ ] `GET https://<app>/healthz` → `{"ok":true,"db":"postgres"}`
- [ ] `GET https://<app>/` → chooser page (teen cards)
- [ ] `GET https://<app>/privacy` → privacy policy page
- [ ] `GET https://<app>/.well-known/assetlinks.json` → JSON array (placeholder fingerprint)
- [ ] Passenger app kholein → `config.get` se fare dikhe (Rs 50 + Rs 15/km)
- [ ] Test driver register karein → Owner tab (PIN) se approve karein →
      driver online ho → test ride poori karein.

## 5. TWA / Play Store (baad mein — Amir khud payment de kar upload kare ga)

- [ ] Play keystore banne ke baad us ki **SHA-256 fingerprint** nikaal kar
      `.well-known/assetlinks.json` mein `REPLACE_WITH_SHA256_FROM_PLAY_KEYSTORE`
      ki jagah daalein, phir dobara deploy karein (step 3 manual Update).
- [ ] Play Console listing mein privacy policy URL daalein:
      `https://<app>/privacy`
- [ ] App ke naam install labels hain: "Bike Wala" (Passenger),
      "Bike Wala Driver" (Driver), "Bike Wala Owner" (Owner).

## 6. Amir se faisle (pending)

- [ ] **Commission rate**: default **10%** — confirm karein (badalna ho to Owner tab se).
- [ ] **Service area**: default **Lahore, 30 km radius** — confirm karein.
- [ ] **Fare formula**: default base Rs 50 + Rs 15/km, min Rs 60 — confirm karein.
- [ ] **Cash limit**: default Rs 5000 — confirm karein.
- [ ] **OWNER_PIN**: Amir khud chune (kisi ko bataye baghair, chat mein NA likhein).
