import { createHash, randomBytes } from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";
import { Miniflare, Response as MFResponse } from "miniflare";
import { promisify } from "node:util";
import { execFile } from "node:child_process";
import { mkdtemp, writeFile, appendFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";

test("CLI, password gate, management and cleanup", async (t) => {
  const domains = new Map();
  let fail = false;
  const mf = new Miniflare({
    workers: [
      {
        name: "drop",
        modules: true,
        modulesRules: [{ type: "ESModule", include: ["**/*.js"] }],
        scriptPath: "worker.js",
        compatibilityDate: "2026-06-01",
        durableObjects: { STORE: { className: "Drop", useSQLite: true } },
        bindings: {
          ADMIN_TOKEN: "admin",
          UPLOAD_TOKEN: "upload",
          MANAGE_DOMAINS: "true",
          DOMAIN_TOKEN: "secret",
          DOMAIN: "drop.example.com",
          ACCOUNT_ID: "account",
          ZONE_ID: "zone",
          WORKER_NAME: "drop",
        },
        outboundService: async (req) => {
          assert.equal(req.headers.get("authorization"), "Bearer secret");
          const url = new URL(req.url);
          assert.equal(url.hostname, "api.cloudflare.com");
          assert.ok(
            url.pathname.startsWith(
              "/client/v4/accounts/account/workers/domains",
            ),
          );
          if (req.method === "PUT") {
            const body = await req.clone().json();
            assert.equal(body.service, "drop");
            assert.equal(body.zone_id, "zone");
          }
          if (fail) return MFResponse.json({ success: false }, { status: 403 });
          if (req.method === "PUT") {
            const config = await req.json();
            domains.set(config.hostname, { ...config, id: config.hostname });
          }
          if (req.method === "DELETE")
            domains.delete(url.pathname.split("/").pop());
          return MFResponse.json({
            success: true,
            result: [...domains.values()],
          });
        },
      },
    ],
  });
  t.after(() => mf.dispose());
  const base = (await mf.ready).origin;
  const dir = await mkdtemp(tmpdir() + "/drop-");
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(dir + "/index.html", "Hello");
  await writeFile(dir + "/asset.txt", "x".repeat(1100000));
  await writeFile(dir + "/.env", "secret");
  const run = (...args) =>
    promisify(execFile)(process.execPath, ["cli.js", ...args], {
      env: { ...process.env, DROP_URL: base, DROP_TOKEN: "upload" },
    });
  const { stdout } = await run("preview", dir, "--private");
  assert.ok(domains.has("preview.drop.example.com"));
  const password = stdout.trim().split("Password: ")[1].split("\n")[0];
  assert.ok(password);
  await assert.rejects(run("preview", dir), /409/);
  const get = (path = "", opts = {}) =>
    mf.dispatchFetch("https://preview.drop.example.com/" + path, opts);
  const api = (path, method, body, token = "admin") =>
    mf.dispatchFetch("https://drop.example.com/api/sites" + path, {
      method,
      body,
      headers: { authorization: "Bearer " + token },
    });
  assert.equal((await api("", "GET", undefined, "upload")).status, 401);
  assert.equal((await (await api("", "GET")).json())[0].locked, 1);
  const ready = await get(".well-known/drop-ready", { method: "HEAD" });
  assert.equal(ready.headers.get("Drop-Ready"), "preview");
  assert.match(await (await get("asset.txt")).text(), /Private artifact/);
  const login = (p) =>
    get("__unlock", {
      method: "POST",
      body: new URLSearchParams({ password: p }),
      redirect: "manual",
    });
  assert.match(await (await login("wrong")).text(), /Incorrect/);
  const auth = await login(password);
  assert.equal(auth.status, 303);
  const opts = {
    headers: { cookie: auth.headers.get("set-cookie").split(";")[0] },
  };
  assert.equal(await (await get("", opts)).text(), "Hello");
  assert.equal((await (await get("asset.txt", opts)).text()).length, 1100000);
  assert.equal((await get(".env", opts)).status, 404);
  await api("/preview", "PATCH", "off");
  assert.ok(domains.has("preview.drop.example.com"));
  assert.equal((await get("", opts)).status, 404);
  await api("/preview", "PATCH", "on");
  assert.equal((await get("", opts)).status, 200);
  await api("/preview", "DELETE");
  assert.equal(domains.size, 0);
  assert.deepEqual(await (await api("", "GET")).json(), []);
  fail = true;
  await assert.rejects(run("preview", dir + "/index.html"), /Saved disabled/);
  assert.equal((await get()).status, 404);
  fail = false;
  assert.equal((await api("/preview", "PATCH", "on")).status, 204);
  fail = true;
  assert.equal((await api("/preview", "DELETE")).status, 502);
  assert.equal((await get()).status, 404);
  fail = false;
  await api("/preview", "DELETE");
  assert.equal(domains.size, 0);
  await run("preview", dir + "/index.html");
  assert.equal(await (await get()).text(), "Hello");
  assert.equal((await get("asset.txt")).status, 404);

  await api("/preview", "DELETE");
  const batch = (sequence, session = "", more = true) => {
    const form = new FormData();
    form.set("index.html", new Blob(["part" + sequence]), "index.html");
    return fetch(base + "/api/sites/preview", {
      method: "PUT",
      body: form,
      headers: {
        authorization: "Bearer upload",
        "Drop-Sequence": String(sequence),
        "Drop-Session": session,
        "Drop-More": more ? "1" : "0",
      },
    });
  };
  const start = await batch(0);
  assert.equal(start.status, 202);
  const session = await start.text();
  assert.equal((await get()).status, 404);
  assert.equal((await batch(1, "wrong")).status, 409);
  assert.equal((await batch(0, session)).status, 409);
  assert.equal((await batch(1, session, false)).status, 201);
  assert.equal(await (await get()).text(), "part0part1");
  await api("/preview", "DELETE");
  const file = dir + "/large.bin";
  const expected = createHash("sha256");
  for (let i = 0; i < 100; i++) {
    const block = randomBytes(1024 ** 2);
    expected.update(block);
    await appendFile(file, block);
  }
  const result = await run("preview", file, "--private");
  assert.match(await (await get()).text(), /Private artifact/);
  const unlocked = await login(
    result.stdout.trim().split("Password: ")[1].split("\n")[0],
  );
  const large = await get("", {
    headers: { cookie: unlocked.headers.get("set-cookie").split(";")[0] },
  });
  const actual = createHash("sha256");
  for await (const block of large.body) actual.update(block);
  assert.equal(actual.digest("hex"), expected.digest("hex"));
  await appendFile(file, "x");
  await assert.rejects(run("overflow", file), /100 MiB/);
  await api("/preview", "DELETE");
});

import { configureDomain } from "./domains.js";
import { waitForHttps } from "./readiness.js";
test("never detach a different Worker's domain", async () => {
  const hostname = "preview.drop.example.com";
  const calls = [];
  await assert.rejects(
    configureDomain(
      { token: "token", account: "account", zone: "zone", service: "drop" },
      hostname,
      true,
      async (url, init) => {
        calls.push(init.method);
        return Response.json({
          success: true,
          result: [{ hostname, service: "different" }],
        });
      },
    ),
    /another service/,
  );
  assert.deepEqual(calls, ["GET"]);
});
test("HTTPS readiness requires the exact host marker", async () => {
  const url = "https://preview.drop.example.com";
  for (const marker of ["preview", "other"]) {
    assert.equal(
      await waitForHttps(
        "preview",
        url,
        async (path, init) => {
          assert.equal(path.href, url + "/.well-known/drop-ready");
          assert.equal(init.method, "HEAD");
          return new Response(null, {
            status: 204,
            headers: { "Drop-Ready": marker },
          });
        },
        0,
      ),
      marker === "preview",
    );
  }
  assert.equal(
    await waitForHttps(
      "preview",
      url,
      async () => {
        throw Error("TLS pending");
      },
      0,
    ),
    false,
  );
});
