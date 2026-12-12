// Node-side access to the deployment settings that configure.js writes to wrangler.json.
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";

export const template = new URL("wrangler.template.json", import.meta.url);
export const generated = new URL("wrangler.json", import.meta.url);

export async function settings() {
  let config;
  try {
    config = JSON.parse(await readFile(generated, "utf8"));
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
    throw Error(
      "No wrangler.json yet. Run: npm run configure -- drop.example.com",
    );
  }
  const { DOMAIN, ACCOUNT_ID, ZONE_ID, WORKER_NAME } = config.vars;
  return {
    domain: DOMAIN,
    account: ACCOUNT_ID,
    zone: ZONE_ID,
    service: WORKER_NAME,
  };
}

export const cloudflareToken = () =>
  process.env.CLOUDFLARE_API_TOKEN ||
  execFileSync("node_modules/.bin/wrangler", ["auth", "token"], {
    encoding: "utf8",
  })
    .trim()
    .split("\n")
    .at(-1)
    .trim();
