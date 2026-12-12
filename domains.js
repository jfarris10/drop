// Attach or detach a Workers Custom Domain. Runs in the Worker and in Node.
export async function configureDomain(
  { token, account, zone, service },
  hostname,
  remove = false,
  request = fetch,
) {
  if (!token) throw Error("Missing domain management token");
  if (!account || !zone || !service)
    throw Error("Missing account, zone or Worker name");
  const endpoint =
    "https://api.cloudflare.com/client/v4/accounts/" +
    account +
    "/workers/domains";
  async function call(method, suffix = "", body) {
    const response = await request(endpoint + suffix, {
      method,
      redirect: "manual",
      signal: AbortSignal.timeout(12000),
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
      body: body && JSON.stringify(body),
    });
    if (response.status === 204 && method === "DELETE") return;
    const payload = await response.json();
    if (!response.ok || !payload.success)
      throw Error(
        "Cloudflare " +
          method +
          " failed (" +
          response.status +
          ", code " +
          (payload.errors?.[0]?.code ?? "unknown") +
          ")",
      );
    return payload.result;
  }
  const domains = await call(
    "GET",
    "?hostname=" + encodeURIComponent(hostname),
  );
  const existing = domains.find((d) => d.hostname === hostname);
  if (existing) {
    if (
      existing.service !== service ||
      existing.zone_id !== zone ||
      existing.environment !== "production"
    )
      throw Error("Hostname belongs to another service");
    if (remove) await call("DELETE", "/" + encodeURIComponent(existing.id));
    else if (existing.enabled === false)
      throw Error("Domain disabled in Cloudflare");
    return;
  }
  if (!remove)
    await call("PUT", "", {
      hostname,
      service,
      environment: "production",
      zone_id: zone,
    });
}
