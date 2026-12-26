try { process.loadEnvFile(new URL("../.env", import.meta.url)); } catch { /* no .env */ }
// fake a month of irvine activity so the dashboard isn't empty. all of it is marked simulated
import { getStore } from "@netlify/blobs";
import { BlobsServer } from "@netlify/blobs/server";
import { slug, listKeys, getAll, todayIn } from "../netlify/lib/util.mjs";
import { simulate } from "./simulate.mjs";

// settings: local data by default, --production for the live site
const PRODUCTION = process.argv.includes("--production");
const DAYS_BACK = 30;
let server;
if (PRODUCTION) {
  if (!process.env.NETLIFY_SITE_ID || !process.env.NETLIFY_AUTH_TOKEN) throw new Error("Set NETLIFY_SITE_ID and NETLIFY_AUTH_TOKEN to seed the live site.");
} else {
  server = new BlobsServer({ directory: process.env.LL_DATA || ".netlify/dev-blobs", token: "dev" });
  const { port } = await server.start();
  const edge = `http://localhost:${port}`;
  globalThis.netlifyBlobsContext = Buffer.from(JSON.stringify({ edgeURL: edge, uncachedEdgeURL: edge, siteID: "dev-site", token: "dev" })).toString("base64");
}
// blob store
const store = PRODUCTION
  ? getStore({ name: "lunchline", siteID: process.env.NETLIFY_SITE_ID, token: process.env.NETLIFY_AUTH_TOKEN, consistency: "strong" })
  : getStore({ name: "lunchline", consistency: "strong" });

// find irvine
const schools = await getAll(store, await listKeys(store, "school/"));
const school = schools.find(s => slug(s.name) === slug("Irvine High School"));
if (!school) throw new Error("There is no Irvine High School in this store. Create it first (sign in with its owner's email).");
const today = todayIn(school.tz);
console.log(`Seeding ${school.name} (${school.id}) through ${today}${PRODUCTION ? " on the LIVE site" : " locally"}`);

await simulate(store, school, { daysBack: DAYS_BACK });
console.log("Done. The dashboard will say it includes simulated ratings.");
if (server) await server.stop();
process.exit(0);
