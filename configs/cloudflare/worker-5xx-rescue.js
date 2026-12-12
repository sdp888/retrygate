export default {
  async fetch(request) {
    const url = new URL(request.url);
    const html = ["GET", "HEAD"].includes(request.method)
      && (request.headers.get("Accept") || "").includes("text/html")
      && url.pathname !== "/api" && !url.pathname.startsWith("/api/")
      && request.headers.get("X-Requested-With") !== "XMLHttpRequest"
      && (["", "document", "iframe", "frame"].includes(request.headers.get("Sec-Fetch-Dest") || "")
        || (request.method === "GET" && request.headers.get("Sec-Fetch-Dest") === "empty"
          && request.headers.get("X-RetryGate-Probe") === "1"));
    let response;
    try { response = await fetch(request); }
    catch (error) {
      if (!html) throw error;
      response = new Response(null, {status: 502});
    }
    if (!html || (response.status !== 429 && response.status < 500)) return response;
    let rescue;
    try {
      rescue = await fetch("https://retrygate.ru/p/your-project-slug", {
        method: "GET",
        headers: {
          "X-Error-Code": String(response.status),
          "X-Original-Method": request.method,
          "X-Original-URI": url.pathname + url.search
        },
        redirect: "error"
      });
      if (rescue.headers.get("X-RetryGate-Error") !== "1") return response;
    } catch { return response; }
    const headers = new Headers(rescue.headers);
    headers.delete("Set-Cookie");
    headers.set("Cache-Control", "no-store");
    headers.set("Retry-After", response.headers.get("Retry-After") || "120");
    return new Response(request.method === "HEAD" ? null : rescue.body, {
      status: response.status, headers
    });
  }
};
