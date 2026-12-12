# Drop

Self-hosted static publishing on one Cloudflare Worker. See README.md for everything.

- Setting up a deployment: follow "Deploy" in README.md in order. Two steps need the human: `wrangler login` and creating the domain API token.
- Publishing something: use the `drop` CLI as described in skills/drop/SKILL.md.
- Working on the code: `npm ci`, `npm test`, `npx prettier --write .`. Plain JavaScript modules, no build step.

Never commit `wrangler.json`, tokens, or a real domain, account ID or zone ID. Deployment settings come from `npm run configure`; change `wrangler.template.json` for config that every deployment should get. Docs and tests use `drop.example.com`.
