export async function waitForHttps(
  name,
  url,
  request = fetch,
  timeout = 180000,
) {
  const deadline = Date.now() + timeout;
  do {
    try {
      const response = await request(new URL("/.well-known/drop-ready", url), {
        method: "HEAD",
        redirect: "manual",
        signal: AbortSignal.timeout(5000),
      });
      if (
        response.status === 204 &&
        response.headers.get("Drop-Ready") === name
      )
        return true;
    } catch {
      /* DNS and TLS can take time to propagate. */
    }
    if (Date.now() >= deadline) break;
    await new Promise((resolve) => setTimeout(resolve, 3000));
  } while (Date.now() < deadline);
  return false;
}
