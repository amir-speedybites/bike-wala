// Build one Bike Wala split-app client bundle for the standalone deploy.
//
// Speedy Bites tools/build-client-app.mjs ka pattern, Bike Wala ke
// teen apps ke liye: passenger | driver | owner.
//
// Usage (from anywhere):
//   bun tools/build-client-app.mjs passenger  # -> deploy/client-dist-passenger
//   bun tools/build-client-app.mjs driver     # -> deploy/client-dist-driver
//   bun tools/build-client-app.mjs owner      # -> deploy/client-dist-owner
//
// App source: ~/workspace/ts-spaces/bike-wala-<app>/
// Output:     ~/workspace/goals/bike-wala-app/deploy/client-dist-<app>/

import { basename, join } from "node:path";
import { readFile } from "node:fs/promises";
import tailwindPlugin from "/home/hatch/workspace/ts-spaces/food-delivery-app/node_modules/bun-plugin-tailwind/index.js";

const app = process.argv[2];
if (!["passenger", "driver", "owner"].includes(app)) {
  throw new Error("usage: bun tools/build-client-app.mjs <passenger|driver|owner>");
}

const APP_DIR = `/home/hatch/workspace/ts-spaces/bike-wala-${app}`;
const OUTDIR = `/home/hatch/workspace/goals/bike-wala-app/deploy/client-dist-${app}`;
const ENTRY = join(APP_DIR, "client/index.html");

// Bike Wala apps space SDK istemal nahi karte — space.json optional hai;
// na mile to platformVersion 0 (define sirf compatibility ke liye hai).
let platformVersion = 0;
try {
  const spaceJson = JSON.parse(await readFile(join(APP_DIR, "space.json"), "utf8"));
  if (typeof spaceJson.platformVersion === "number") platformVersion = spaceJson.platformVersion;
} catch {
  // no space.json — theek hai
}

const result = await Bun.build({
  entrypoints: [ENTRY],
  outdir: OUTDIR,
  minify: true,
  define: {
    "process.env.NODE_ENV": JSON.stringify("production"),
    __HATCH_SPACE_PLATFORM_VERSION__: JSON.stringify(platformVersion),
  },
  naming: {
    asset: "assets/[name]-[hash].[ext]",
    chunk: "assets/[name]-[hash].[ext]",
    entry: "[name].[ext]",
  },
  plugins: [tailwindPlugin],
});

if (!result.success) {
  for (const log of result.logs) console.error(log);
  throw new Error(`client build failed for ${app}; see logged diagnostics`);
}

const assetFiles = result.outputs
  .filter((o) => o.kind === "asset")
  .map((o) => basename(o.path));
for (const output of result.outputs) {
  if (!/\.(js|css|html)$/.test(output.path)) continue;
  let text = await output.text();
  let changed = false;
  for (const name of assetFiles) {
    const bare = `./${name}`;
    if (text.includes(bare)) {
      text = text.split(bare).join(`./assets/${name}`);
      changed = true;
    }
  }
  if (changed) await Bun.write(output.path, text);
}

// PWA guarantee: served index.html mein manifest ka STATIC link hona
// chahiye. Chrome manifest ko page parse karte waqt dhoondta hai;
// main.tsx ki runtime injection mobile Chrome par beforeinstallprompt se
// pehle nahi pahunchti thi (Speedy Bites par yehi bug tha). Source
// index.html mein link hai, lekin agar Bun build use strip/rewrite kar
// de to bhi yahan se dobara lag jaye — idempotent.
const indexPath = join(OUTDIR, "index.html");
let indexHtml = await Bun.file(indexPath).text();
const manifestLink = `<link rel="manifest" href="/${app}/manifest-${app}.webmanifest" />`;
if (!indexHtml.includes('rel="manifest"')) {
  if (!indexHtml.includes("</head>")) throw new Error(`no </head> in ${indexPath}`);
  indexHtml = indexHtml.replace("</head>", `  ${manifestLink}\n  </head>`);
  await Bun.write(indexPath, indexHtml);
  console.log(`  manifest link injected -> index.html`);
} else {
  console.log(`  manifest link already present in index.html`);
}

console.log(`client built (${app}) -> ${OUTDIR}`);
for (const o of result.outputs) console.log("  ", o.path.replace(OUTDIR + "/", ""));
