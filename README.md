# Drop

Publish a file or static site at `https://name.drop.example.com/` with one command, and manage everything at `https://drop.example.com/`. Drop is a single Cloudflare Worker on your own domain. One SQLite-backed Durable Object holds the catalog and the files, so there is no database or bucket to set up. It targets small, trusted personal uploads.

Drop is built for agents: an agent runs `drop <name> <path>` and hands back a link. This README is written so an agent can also do the setup. To run your own copy, fork or clone this repository and follow [Deploy](#deploy).

```sh
drop summer-report ./report.pdf                # public link
drop prototype ./dist --private                # prints a generated password
drop design ./dist --password-stdin < pw-file  # your own 12–256 character password
```

## How it is configured

Nothing about a deployment is committed. All settings live in files that git ignores or that sit outside the repository.

| Setting                                             | Where it lives                                | Written by            |
| --------------------------------------------------- | --------------------------------------------- | --------------------- |
| Domain, Cloudflare account ID, zone ID, Worker name | `wrangler.json` (gitignored)                  | `npm run configure`   |
| `ADMIN_TOKEN`, `UPLOAD_TOKEN`, `DOMAIN_TOKEN`       | Worker secrets                                | `wrangler secret put` |
| Drop URL for the CLI                                | `DROP_URL` or `~/.config/drop/url`            | you                   |
| Upload token for the CLI                            | `DROP_TOKEN` or `~/.config/drop/upload-token` | you                   |

`wrangler.template.json` is the committed source for `wrangler.json`. Edit the template, never the generated file. `npm run deploy` re-renders it with your saved settings first.

## Try locally

Needs Node 22 or later and no Cloudflare account. Use these example tokens only on loopback.

```sh
npm ci
npm test
npm run dev -- --var ADMIN_TOKEN:local-admin --var UPLOAD_TOKEN:local-upload
```

In another terminal in this directory:

```sh
DROP_TOKEN=local-upload DROP_URL=http://localhost:8787 node cli.js example README.md
```

This prints `http://example.localhost:8787/`. Open http://localhost:8787/ and enter `local-admin` to copy links, disable, re-enable or delete. Use localhost for the dashboard so generated links work. The admin token stays in page memory until reload.

## Deploy

You need a domain whose DNS is on Cloudflare, and a hostname under it reserved for Drop. The examples use `drop.example.com`. Drop will own that hostname and every subdomain of it, so check for conflicting DNS records first.

Two steps need a human: logging in to Cloudflare (step 1) and creating the API token (step 4). An agent can do the rest.

1. **Authenticate.** Run `npx wrangler login` (opens a browser), or set `CLOUDFLARE_API_TOKEN`.

2. **Configure.** This finds the zone and account for the hostname and writes `wrangler.json`.

   ```sh
   npm ci
   npm run configure -- drop.example.com
   ```

   Add `--name my-worker` to change the Worker name from `drop`. If the lookup cannot read your zones, pass `--account <id> --zone <id>` yourself. Expected output: `wrangler.json: Worker drop serving https://drop.example.com`.

3. **Deploy and set the two Drop tokens.** The tokens are saved in owner-only files and never printed.

   ```sh
   npm run deploy
   umask 077
   mkdir -p ~/.config/drop
   openssl rand -hex 32 > ~/.config/drop/admin-token
   openssl rand -hex 32 > ~/.config/drop/upload-token
   echo https://drop.example.com > ~/.config/drop/url
   npx wrangler secret put ADMIN_TOKEN --env="" < ~/.config/drop/admin-token
   npx wrangler secret put UPLOAD_TOKEN --env="" < ~/.config/drop/upload-token
   ```

4. **Create the domain token (human).** Create a dedicated [Cloudflare API token](https://dash.cloudflare.com/profile/api-tokens) with Account → Workers Scripts → Edit, limited to the account that holds the domain. Drop uses it to attach and detach a hostname for each upload. This [permission](https://developers.cloudflare.com/api/workers/domains/methods/update/) is powerful across the account. Keep it only in the Worker secret and a password manager. Never give it to uploading agents, and never store the temporary Wrangler login as this secret.

   ```sh
   npx wrangler secret put DOMAIN_TOKEN --env=""
   ```

5. **Attach the dashboard hostname.**

   ```sh
   npm run setup-domain
   ```

6. **Verify.** HTTPS can take a few minutes to activate. Then `curl -sI https://drop.example.com/` returns `200`, and a test upload returns a working link:

   ```sh
   npm link
   drop hello README.md
   ```

   Open `https://drop.example.com/` with the admin token to manage drops. Delete the test drop there.

Later code updates need only `npm run deploy`. Keep domain bindings out of the Wrangler `routes` setting, because redeploying a fixed list can remove the bindings Drop creates. Keep caching rules from overriding `no-store`. Consider a rate limit on `POST /__unlock`.

### How hostnames work

Drop uses [Workers Custom Domains](https://developers.cloudflare.com/workers/configuration/routing/custom-domains/#certificates) for the dashboard and for each drop. Cloudflare creates the DNS record and certificate per hostname. No wildcard DNS record, paid certificate subscription or placeholder origin is required. Standard Workers and Durable Objects quotas still apply. Hostnames can appear in public certificate transparency logs, even for private drops.

The CLI waits up to roughly three minutes for HTTPS after attachment, checking `HEAD /.well-known/drop-ready` for a 204 with a matching `Drop-Ready` header. If it times out, check the URL later without uploading again. An attachment failure saves the drop disabled (502 with `Drop-Saved: 1`). Correct the token or DNS conflict and click Enable. Disable keeps DNS attached and serves 404. Delete disables first and detaches the owned hostname before erasing the stored files. If detachment fails, retry Delete after fixing Cloudflare access.

## Give agents the publishing command

From the project root, link the CLI and install the skill in the agent directories you use. Skip any link that already exists.

```sh
npm link
mkdir -p ~/.agents/skills ~/.claude/skills
ln -s "$PWD/skills/drop" ~/.agents/skills/drop
ln -s "$PWD/skills/drop" ~/.claude/skills/drop
```

Restart the agent. For other agents, include [the same instructions](skills/drop/SKILL.md) in their project guidance.

The CLI reads the Drop URL from `DROP_URL` or `~/.config/drop/url`, and the upload token from `DROP_TOKEN` or `~/.config/drop/upload-token`. The saved token is only ever sent to the saved URL, so set `DROP_TOKEN` when you point `DROP_URL` somewhere else. Give agents only the upload token, never the admin or domain token. The CLI needs only Node and the adjacent `shared.js` and `readiness.js`.

`--private` prints a random password alongside the URL, so keep its output private. Private visits use a signed, host-only cookie for 12 hours. Protect `ADMIN_TOKEN` carefully. It also keys password verification, so changing it requires republishing protected drops. Rotating `UPLOAD_TOKEN` is independent.

### HTTP API

Any HTTP client can `PUT` multipart/form-data to `https://drop.example.com/api/sites/NAME` with `Authorization: Bearer <upload token>`. Use each relative file path as its multipart field name, plus an optional text field named `password`. Send `Content-Length`. Success returns 201 with the URL. A name collision returns 409.

The CLI automatically sends 4 MiB batches. A 100 MiB file takes 25 requests. Downloads stream from storage. Keep direct multipart requests to 12 MiB of file data or less per request (13 MiB including framing).

For multi-request HTTP clients, PUT to the same URL each time. Start with `Drop-Sequence: 0` and increment by one per batch. Send `Drop-More: 1` on all but the final request and include the optional password only on the first. Each intermediate response returns 202 and a session ID as plain text. Pass it in `Drop-Session` on every subsequent request. Use each relative path once per batch. Repeating it in later batches appends bytes. Finish with `Drop-More: 0`. Only the final 201 makes the site visible. Interrupted uploads reserve their names until hourly cleanup removes sessions idle for at least an hour. Admin DELETE can clear a pending name immediately.

## Boundaries

- Use lowercase letters, numbers and internal hyphens, up to 63 characters. Prefer summer-report over summer_report.
- Upload one file or a folder with index.html. Maximum 100 MiB and 500 files per drop. Hidden paths and node_modules are skipped by the CLI. Symlinks are rejected. Reserve password and __unlock at the root. Check build output for credentials, source maps and private data.
- Existing names cannot be overwritten. Disable preserves files and reserves the name. Delete removes the stored files and frees the hostname. Anyone with the upload token could reuse a freed name. Previously downloaded copies remain available to their recipients.
- Only host trusted static content. JavaScript runs in the visitor's browser. Avoid sharing parent-domain cookies with the Drop hostname. Service worker registration is blocked. No server-side apps, build step, bandwidth controls or automatic expiration.

## Files

| File                                           | Purpose                                                            |
| ---------------------------------------------- | ------------------------------------------------------------------ |
| `worker.js`, `pages.js`                        | The Worker, its Durable Object, and the dashboard and unlock pages |
| `domains.js`                                   | Attaches and detaches Workers Custom Domains                       |
| `cli.js`, `readiness.js`, `shared.js`          | The `drop` command                                                 |
| `configure.js`, `config.js`, `setup-domain.js` | Deployment setup                                                   |
| `skills/drop/`                                 | The agent skill                                                    |
| `test.js`                                      | End-to-end tests against a local Worker                            |

## License

MIT
