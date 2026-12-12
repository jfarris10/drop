---
name: drop
description: Publish a static artifact, preview, report, PDF, or site to the user's Drop instance when the user requests a hosted link, a Drop upload, or a password-protected preview.
---

Use the installed drop CLI. It reads the Drop URL from DROP_URL or ~/.config/drop/url and the upload token from DROP_TOKEN or ~/.config/drop/upload-token. If either is missing, ask the user for it instead of guessing. Never print the token. Only publish when the user authorized sharing the artifact. Inspect the output for secrets and unrelated files first. Use a single file or a dedicated build folder containing index.html (500 files, 100 MiB total).

Choose a short lowercase DNS label with hyphens, avoiding private details. Names are visible in URLs. Run one of these commands.

- Public link for anyone with the URL or who discovers it — `drop <name> <path>`
- Generated password — `drop <name> <path> --private`
- Provided password — `drop <name> <path> --password-stdin` with 12–256 characters supplied through standard input

Use a generated password for sensitive previews. A 409 means the name is taken. Pick a fresh name if allowed, never remove another artifact. Verify that the returned HTTPS link loads the artifact or the password gate. Give the requester the URL and any generated password privately.

The CLI waits for Cloudflare DNS and TLS activation. If it reports HTTPS pending, recheck the same URL later. If it reports saved disabled, have the administrator repair domain access and enable the existing drop. Preserve any generated password in either case. Avoid duplicate uploads.
