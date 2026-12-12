import { DurableObject } from "cloudflare:workers";
import { validName, types, limit, batchSize } from "./shared.js";
import { dashboard, unlock } from "./pages.js";

import { configureDomain } from "./domains.js";
const encode = (s) => new TextEncoder().encode(s);
async function sign(secret, data) {
  const key = await crypto.subtle.importKey(
    "raw",
    encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return btoa(
    String.fromCharCode(
      ...new Uint8Array(await crypto.subtle.sign("HMAC", key, encode(data))),
    ),
  );
}
function same(a, b) {
  return (
    !!a &&
    !!b &&
    encode(a).length === encode(b).length &&
    crypto.subtle.timingSafeEqual(encode(a), encode(b))
  );
}
const reply = (body, status = 200, headers = {}) =>
  new Response(body, {
    status,
    headers: {
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Origin-Agent-Cluster": "?1",
      ...headers,
    },
  });
const missing = () => reply("Not found", 404);
const page = (body) =>
  reply(body, 200, {
    "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy":
      "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
  });

export default {
  fetch(req, env) {
    return env.STORE.getByName("catalog").fetch(req);
  },
};
export class Drop extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.busy = new Set();
    const sql = ctx.storage.sql;
    this.run = (...args) => sql.exec(...args);
    this.run(
      "CREATE TABLE IF NOT EXISTS sites(name TEXT PRIMARY KEY, entry TEXT, bytes INTEGER, created INTEGER, enabled INTEGER, salt TEXT, digest TEXT)",
    );
    this.run(
      "CREATE TABLE IF NOT EXISTS files(name TEXT, path TEXT, part INTEGER, data BLOB, PRIMARY KEY(name,path,part))",
    );
    this.run(
      "CREATE TABLE IF NOT EXISTS pending(name TEXT PRIMARY KEY, session TEXT, sequence INTEGER, bytes INTEGER, expires INTEGER, salt TEXT, digest TEXT)",
    );
  }
  async alarm() {
    this.ctx.storage.transactionSync(() => {
      this.run(
        "DELETE FROM files WHERE name IN (SELECT name FROM pending WHERE expires<=?)",
        Date.now(),
      );
      this.run("DELETE FROM pending WHERE expires<=?", Date.now());
    });
    if (this.run("SELECT 1 FROM pending LIMIT 1").toArray().length)
      await this.ctx.storage.setAlarm(Date.now() + 3600000);
  }
  async changeDomain(name, remove = false) {
    if (this.env.MANAGE_DOMAINS !== "true") return true;
    this.busy.add(name);
    try {
      const env = this.env;
      await configureDomain(
        {
          token: env.DOMAIN_TOKEN,
          account: env.ACCOUNT_ID,
          zone: env.ZONE_ID,
          service: env.WORKER_NAME,
        },
        name + "." + env.DOMAIN,
        remove,
      );
      return true;
    } catch (error) {
      console.error("Domain configuration failed", name, error.message);
      return false;
    } finally {
      this.busy.delete(name);
    }
  }
  async fetch(req) {
    const { ADMIN_TOKEN: admin, UPLOAD_TOKEN: upload } = this.env;
    if (!admin || !upload || admin === upload)
      return reply("Configure distinct tokens", 503);
    const managed = this.env.MANAGE_DOMAINS === "true";
    if (
      managed &&
      !["DOMAIN", "ACCOUNT_ID", "ZONE_ID", "WORKER_NAME"].every(
        (key) => this.env[key],
      )
    )
      return reply("Run npm run configure, then deploy again", 503);
    const domain = this.env.DOMAIN || "localhost";
    const url = new URL(req.url);
    const root =
      url.hostname.endsWith(".localhost") || url.hostname === "localhost"
        ? "localhost"
        : domain;
    if (managed && url.hostname.endsWith(domain) && url.protocol !== "https:") {
      url.protocol = "https:";
      return Response.redirect(url, 308);
    }
    const path = url.pathname;
    const method = req.method;
    if (url.hostname !== root && url.hostname !== "127.0.0.1") {
      const name = url.hostname.slice(0, -root.length - 1);
      if (!validName(name) || url.hostname !== name + "." + root)
        return missing();
      return this.serve(req, name, path, admin);
    }
    if (path === "/" && method === "GET")
      return page(dashboard(/^[a-f0-9]{64}$/.test(admin)));
    const auth = req.headers.get("authorization");
    const manager = same(auth, "Bearer " + admin);
    const match = path.match(/^\/api\/sites\/([^/]+)$/);
    if (
      match &&
      validName(match[1]) &&
      method === "PUT" &&
      (manager || same(auth, "Bearer " + upload))
    ) {
      if (managed && !this.env.DOMAIN_TOKEN)
        return reply("Configure DOMAIN_TOKEN before publishing", 503);
      return this.publish(req, match[1], admin);
    }
    if (!manager) return reply("Invalid admin token", 401);
    if (path === "/api/sites" && method === "GET") {
      return reply(
        JSON.stringify(
          this.run(
            "SELECT name,bytes,created,enabled,digest IS NOT NULL AS locked FROM sites ORDER BY created DESC",
          ).toArray(),
        ),
        200,
        { "Content-Type": "application/json" },
      );
    }
    if (!match || !validName(match[1])) return missing();
    const name = match[1];
    if (method === "DELETE") {
      if (this.busy.has(name)) return reply("Domain update in progress", 409);
      if (this.run("SELECT 1 FROM sites WHERE name=?", name).toArray().length) {
        this.run("UPDATE sites SET enabled=0 WHERE name=?", name);
        if (!(await this.changeDomain(name, true)))
          return reply(
            "Disabled. Could not detach domain. Retry deletion.",
            502,
          );
      }
      this.ctx.storage.transactionSync(() => {
        this.run("DELETE FROM files WHERE name=?", name);
        this.run("DELETE FROM sites WHERE name=?", name);
        this.run("DELETE FROM pending WHERE name=?", name);
      });
    } else if (method === "PATCH") {
      const value = await req.text();
      if (this.busy.has(name)) return reply("Domain update in progress", 409);
      if (!this.run("SELECT 1 FROM sites WHERE name=?", name).toArray().length)
        return missing();
      if (value === "on" && !(await this.changeDomain(name)))
        return reply("Could not attach domain. Retry Enable.", 502);
      if (!["on", "off"].includes(value))
        return reply("Expected on or off", 400);
      this.run(
        "UPDATE sites SET enabled=? WHERE name=?",
        Number(value === "on"),
        name,
      );
    } else return missing();
    return reply(null, 204);
  }
  async publish(req, name, admin) {
    const size = Number(req.headers.get("content-length"));
    if (!size || size > 13 * 1024 ** 2)
      return reply("Use sized multipart batches up to 12 MiB", 413);
    let form;
    try {
      form = await req.formData();
    } catch {
      return reply("Expected multipart form", 400);
    }
    const password = form.get("password");
    if (
      password !== null &&
      (typeof password !== "string" ||
        password.length < 12 ||
        password.length > 256)
    )
      return reply("Use 12–256 password characters", 400);
    const more = req.headers.get("Drop-More") === "1";
    const session = req.headers.get("Drop-Session") || "";
    const sequence = Number(req.headers.get("Drop-Sequence"));
    if (session && password !== null)
      return reply("Set password on first batch only", 400);
    const salt = crypto.randomUUID();
    const digest = password ? await sign(admin, salt + password) : null;
    const files = new Map();
    let bytes = 0;
    for (const [path, file] of form) {
      if (path === "password") continue;
      if (
        typeof file === "string" ||
        files.has(path) ||
        path.length > 512 ||
        /[\\\x00-\x1f]/.test(path) ||
        path.split("/").some((p) => !p || p.startsWith("."))
      )
        return reply("Invalid file path", 400);
      bytes += file.size;
      if (bytes > batchSize * 3 || files.size >= 500)
        return reply("Max 500 files and 12 MiB per request", 413);
      files.set(path, await file.arrayBuffer());
    }
    if (!files.size || (more && !bytes)) return reply("Empty batch", 400);
    if (more && !session && (await this.ctx.storage.getAlarm()) === null)
      await this.ctx.storage.setAlarm(Date.now() + 3600000);
    // Check session and sequence after all asynchronous reads to serialize competing uploads.
    if (this.run("SELECT 1 FROM sites WHERE name=?", name).toArray().length)
      return reply("Name already in use", 409);
    const [pending] = this.run(
      "SELECT * FROM pending WHERE name=?",
      name,
    ).toArray();
    if (
      pending
        ? !same(session, pending.session) || sequence !== pending.sequence
        : session || sequence !== 0
    )
      return reply("Upload missing, busy or out of sequence", 409);
    const total = (pending?.bytes ?? 0) + bytes;
    const parts = new Map(
      this.run(
        "SELECT path,max(part)+1 AS next FROM files WHERE name=? GROUP BY path",
        name,
      )
        .toArray()
        .map((r) => [r.path, r.next]),
    );
    const paths = new Set([...parts.keys(), ...files.keys()]);
    if (total > limit || paths.size > 500)
      return reply("Max 500 files and 100 MiB", 413);
    const entry = paths.size === 1 ? paths.values().next().value : "index.html";
    if (!more && !paths.has(entry)) return reply("Include index.html", 400);
    const id = session || crypto.randomUUID();
    this.ctx.storage.transactionSync(() => {
      for (const [path, data] of files) {
        let part = parts.get(path) ?? 0;
        const chunk = 512 * 1024;
        for (let i = 0; i < Math.max(data.byteLength, 1); i += chunk)
          this.run(
            "INSERT INTO files VALUES(?,?,?,?)",
            name,
            path,
            part++,
            data.slice(i, i + chunk),
          );
      }
      if (more) {
        this.run(
          "INSERT OR REPLACE INTO pending VALUES(?,?,?,?,?,?,?)",
          name,
          id,
          sequence + 1,
          total,
          Date.now() + 3600000,
          pending?.salt ?? salt,
          pending?.digest ?? digest,
        );
      } else {
        this.run("DELETE FROM pending WHERE name=?", name);
        this.run(
          "INSERT INTO sites VALUES(?,?,?,?,0,?,?)",
          name,
          entry,
          total,
          Date.now(),
          pending?.salt ?? salt,
          pending?.digest ?? digest,
        );
      }
    });
    if (more) return reply(id, 202);
    if (!(await this.changeDomain(name)))
      return reply(
        "Saved disabled. Fix Cloudflare access and click Enable in the dashboard.",
        502,
        { "Drop-Saved": "1" },
      );
    this.run("UPDATE sites SET enabled=1 WHERE name=?", name);
    const url = new URL(req.url);
    const domain = this.env.DOMAIN;
    return reply(
      url.protocol +
        "//" +
        name +
        "." +
        (url.hostname === domain ? domain : "localhost:" + url.port) +
        "/",
      201,
    );
  }
  async serve(req, name, path, admin) {
    const [site] = this.run(
      "SELECT * FROM sites WHERE name=? AND enabled=1",
      name,
    ).toArray();
    if (!site) return missing();
    if (req.method === "HEAD" && path === "/.well-known/drop-ready")
      return reply(null, 204, { "Drop-Ready": name });
    if (site.digest) {
      const session = (expiry) =>
        sign(admin, "session:" + site.digest + ":" + expiry);
      if (path === "/__unlock" && req.method === "POST") {
        const password = new URLSearchParams(await req.text()).get("password");
        if (
          !password ||
          !same(await sign(admin, site.salt + password), site.digest)
        )
          return page(unlock(true));
        const expiry = Date.now() + 43200000;
        return reply(null, 303, {
          Location: "/",
          "Set-Cookie":
            "__Host-drop=" +
            expiry +
            "." +
            (await session(expiry)) +
            "; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200",
        });
      }
      const [, expiry, signature] =
        req.headers
          .get("cookie")
          ?.match(/(?:^|; *)__Host-drop=(\d+)\.([^;]+)/) || [];
      if (
        !(Number(expiry) > Date.now()) ||
        !same(signature, await session(expiry))
      )
        return page(unlock(false));
    }
    if (
      !["GET", "HEAD"].includes(req.method) ||
      req.headers.get("Service-Worker")
    )
      return missing();
    try {
      path = decodeURIComponent(path.slice(1));
    } catch {
      return missing();
    }
    path = !path ? site.entry : path.endsWith("/") ? path + "index.html" : path;
    const [info] = this.run(
      "SELECT max(part) AS last, sum(length(data)) AS size FROM files WHERE name=? AND path=?",
      name,
      path,
    ).toArray();
    if (info.last === null) return missing();
    let part = 0;
    const body =
      req.method === "HEAD"
        ? null
        : new ReadableStream({
            pull: (controller) => {
              // Recheck the version so deleting and reusing a hostname cannot splice two files.
              const [chunk] = this.run(
                "SELECT data FROM files JOIN sites USING(name) WHERE name=? AND path=? AND part=? AND salt=? AND enabled=1",
                name,
                path,
                part++,
                site.salt,
              ).toArray();
              if (!chunk)
                return controller.error(new Error("Artifact unavailable"));
              if (chunk.data.byteLength)
                controller.enqueue(new Uint8Array(chunk.data));
              if (part > info.last) controller.close();
            },
          });
    const ext = path.split(".").pop().toLowerCase();
    const type = Object.hasOwn(types, ext)
      ? types[ext]
      : "application/octet-stream";
    return reply(body, 200, {
      "Content-Type":
        type + (type.startsWith("text/") ? "; charset=utf-8" : ""),
    });
  }
}
