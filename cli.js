#!/usr/bin/env node
import { lstat, readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { openAsBlob } from "node:fs";
import { basename, resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { validName, limit, batchSize } from "./shared.js";

import { waitForHttps } from "./readiness.js";
async function main() {
  const [name, source, option, ...extra] = process.argv.slice(2);
  const help =
    "Usage: drop <name> <file-or-static-directory> [--private | --password-stdin]\nReads the Drop URL from DROP_URL or ~/.config/drop/url and the upload token from DROP_TOKEN or ~/.config/drop/upload-token. Public by default. --private generates and prints a password.";
  if (name === "--help") return console.log(help);
  if (
    !name ||
    !validName(name) ||
    !source ||
    extra.length ||
    ![undefined, "--private", "--password-stdin"].includes(option)
  )
    throw Error(help);
  const saved = async (file) => {
    try {
      return (
        await readFile(resolve(homedir(), ".config/drop", file), "utf8")
      ).trim();
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
  };
  const home = await saved("url");
  const location = process.env.DROP_URL || home;
  if (!location)
    throw Error(
      "Set DROP_URL or write your Drop URL (https://drop.example.com) to ~/.config/drop/url",
    );
  const base = new URL(location);
  // The saved token only ever goes to the saved host.
  const token =
    process.env.DROP_TOKEN ||
    (home && new URL(home).origin === base.origin
      ? await saved("upload-token")
      : "");
  if (!token)
    throw Error(
      "Set DROP_TOKEN or write the upload token to ~/.config/drop/upload-token",
    );
  const form = new FormData();
  let count = 0,
    bytes = 0;
  async function add(path, key) {
    const stat = await lstat(path);
    if (stat.isDirectory()) {
      if (!key && !(await readdir(path)).includes("index.html"))
        throw Error("Directory requires index.html");
      for (const item of await readdir(path)) {
        if (item.startsWith(".") || item === "node_modules") continue;
        await add(resolve(path, item), key ? key + "/" + item : item);
      }
    } else {
      if (
        ["password", "__unlock"].includes(key || basename(path)) ||
        path.includes('"')
      )
        throw Error("Reserved or invalid filename: " + path);
      if (!stat.isFile() || basename(path).startsWith("."))
        throw Error("Refusing " + path);
      if (++count > 500 || (bytes += stat.size) > limit)
        throw Error("Maximum 500 files and 100 MiB");
      form.append(
        key || basename(path),
        await openAsBlob(path),
        basename(path),
      );
    }
  }
  await add(resolve(source), "");
  if (option === "--private")
    form.set("password", randomBytes(18).toString("base64url"));
  if (option === "--password-stdin") {
    let password = "";
    process.stdin.setEncoding("utf8");
    for await (const chunk of process.stdin) password += chunk;
    form.set("password", password.replace(/\r?\n$/, ""));
  }
  if (
    base.protocol !== "https:" &&
    !["localhost", "127.0.0.1"].includes(base.hostname)
  )
    throw Error("HTTPS required");
  const endpoint = new URL("/api/sites/" + name, base);
  const password = form.get("password");
  let batch = new FormData(),
    used = 0,
    session = "",
    sequence = 0;
  async function send(more) {
    if (!session && password !== null) batch.set("password", password);
    const res = await fetch(endpoint, {
      method: "PUT",
      redirect: "error",
      headers: {
        Authorization: "Bearer " + token,
        "Drop-Session": session,
        "Drop-Sequence": String(sequence),
        "Drop-More": more ? "1" : "0",
      },
      body: batch,
    });
    const message = await res.text();
    if (
      option === "--private" &&
      (res.status === 201 || res.headers.get("Drop-Saved") === "1")
    )
      console.log("Password:", password);
    if (res.status !== (more ? 202 : 201))
      throw Error(res.status + " " + message);
    if (more) {
      session = message;
      sequence++;
      batch = new FormData();
      used = 0;
    } else {
      if (base.protocol === "https:") {
        const target = "https://" + name + "." + base.hostname + "/";
        if (message !== target) throw Error("Unexpected upload URL");
        console.error("Uploaded. Waiting for DNS and HTTPS…");
        // An immediate lookup can cache NXDOMAIN for 30 minutes before Cloudflare publishes DNS.
        await new Promise((resolve) => setTimeout(resolve, 12000));
        if (!(await waitForHttps(name, target)))
          throw Error(
            "Saved, but HTTPS is still pending. Check " +
              target +
              " later without uploading again.",
          );
      }
      console.log(message);
    }
  }
  for (const [path, file] of form) {
    if (path === "password") continue;
    let offset = 0;
    do {
      if (used === batchSize) await send(true);
      const part = file.slice(offset, offset + batchSize - used);
      batch.append(path, part, file.name);
      offset += part.size;
      used += part.size;
    } while (offset < file.size);
  }
  await send(false);
}
main().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
