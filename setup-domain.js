// Attach the dashboard hostname to the deployed Worker. Run once after the first deploy.
import { cloudflareToken, settings } from "./config.js";
import { configureDomain } from "./domains.js";
const { domain, ...target } = await settings();
await configureDomain({ token: cloudflareToken(), ...target }, domain);
console.log(
  "Dashboard domain attached. Allow time for HTTPS activation at https://" +
    domain,
);
