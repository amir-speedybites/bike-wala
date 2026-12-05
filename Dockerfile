# Bike Wala — standalone deploy (Bun 1.4)
FROM oven/bun:1.4-slim
WORKDIR /app

# Dependencies pehle (layer cache ke liye)
COPY package.json bun.lock* ./
RUN bun install --frozen-lockfile

# App code + built clients + PWA files
# Split apps: ek hi service, teen frontends — /passenger, /driver,
# /owner — har app ka apna client-dist-* + public-* hai (apna manifest +
# SW, alag installable). Root / sirf chooser page hai (chooser.html) —
# koi app, koi manifest, koi scope nahi.
# NOTE: client-dist-*/ + public-*/ doosre builders banate hain
# (ts-spaces/bike-wala-<app> se). Docker build se pehle un ka deliver
# hona zaroori hai — warna COPY "not found" par fail ho ga.
COPY server/ ./server/
COPY chooser.html ./chooser.html
COPY privacy.html ./privacy.html
COPY .well-known/ ./.well-known/
COPY client-dist-passenger/ ./client-dist-passenger/
COPY client-dist-driver/ ./client-dist-driver/
COPY client-dist-owner/ ./client-dist-owner/
COPY public-passenger/ ./public-passenger/
COPY public-driver/ ./public-driver/
COPY public-owner/ ./public-owner/

ENV NODE_ENV=production
EXPOSE 3000
CMD ["bun", "run", "server/server.ts"]
