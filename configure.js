// Write wrangler.json (gitignored) from wrangler.template.json for one deployment.
//   node configure.js drop.example.com [--name worker] [--account id --zone id]
//   node configure.js            re-render from the template, keeping saved settings
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { cloudflareToken, generated, settings, template } from "./config.js";

export async function findZone(hostname, token, request = fetch) {
  const labels = hostname.split(".");
  for (let i = 0; i < labels.length - 1; i++) {
    const name = labels.slice(i).join(".");
    const response = await request(
      "https://api.cloudflare.com/client/v4/zones?name=" +
        encodeURIComponent(name),
      {
        headers: { Authorization: "Bearer " + token },
        signal: AbortSignal.timeout(12000),
      },
    );
    const payload = await response.json();
    if (!response.ok || !payload.success)
      throw Error("Cloudflare zone lookup failed (" + response.status + ")");
    const [zone] = payload.result;
    if (zone) return { zone: zone.id, account: zone.account.id };
  }
  throw Error(
    "No Cloudflare zone contains " +
      hostname +
      ". Add the domain to Cloudflare or pass --account and --zone.",
  );
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      name: { type: "string" },
      account: { type: "string" },
      zone: { type: "string" },
    },
  });
  let next;
  if (!positionals.length && !Object.keys(values).length)
    next = await settings();
  else {
    const [domain, ...extra] = positionals;
    if (
      extra.length ||
      !/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(
        domain ?? "",
      )
    )
      throw Error(
        "Usage: npm run configure -- drop.example.com [--name worker] [--account id --zone id]",
      );
    if (!values.account !== !values.zone)
      throw Error("Pass --account and --zone together");
    const ids = values.zone
      ? { account: values.account, zone: values.zone }
      : await findZone(domain, cloudflareToken());
    next = { domain, service: values.name || "drop", ...ids };
  }
  const config = JSON.parse(await readFile(template, "utf8"));
  config.name = next.service;
  config.account_id = next.account;
  Object.assign(config.vars, {
    DOMAIN: next.domain,
    ACCOUNT_ID: next.account,
    ZONE_ID: next.zone,
    WORKER_NAME: next.service,
  });
  await writeFile(generated, JSON.stringify(config, null, 2) + "\n");
  console.log(
    "wrangler.json: Worker " + next.service + " serving https://" + next.domain,
  );
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(e.message);
    process.exitCode = 1;
  });
}
