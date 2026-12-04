// Browser preview only. The HELIOS site sends no CORS headers, so a page served by
// `expo start --web` (another origin) cannot call it directly; phones are not affected. This
// passes each request through to the site unchanged and adds the headers a browser needs.
//
//   node scripts/web-proxy.mjs              → http://localhost:8787 → the live site
//   HELIOS_SITE=http://localhost:3000 node scripts/web-proxy.mjs
//   EXPO_PUBLIC_API_BASE=http://localhost:8787 npx expo start --web

import http from "node:http";

const SITE = (process.env.HELIOS_SITE || "http://localhost:3000").replace(/\/+$/, "");
const PORT = Number(process.env.PORT || 8787);
const PASS_HEADERS = ["content-type", "accept", "cookie", "x-helios-alerts-key"];

function cors(req, res) {
  const origin = req.headers.origin;
  if (origin) {
    res.setHeader("Access-Control-Allow-Origin", origin);
    res.setHeader("Access-Control-Allow-Credentials", "true");
    res.setHeader("Vary", "Origin");
  }
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "content-type, accept, x-helios-alerts-key");
}

http
  .createServer(async (req, res) => {
    cors(req, res);
    if (req.method === "OPTIONS") return res.writeHead(204).end();
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const headers = {};
      for (const h of PASS_HEADERS) if (req.headers[h]) headers[h] = req.headers[h];
      const up = await fetch(SITE + req.url, { method: req.method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined, redirect: "manual" });
      const type = up.headers.get("content-type");
      if (type) res.setHeader("Content-Type", type);
      // The site's cookie is Secure and scoped to its own host; on localhost it is kept as a plain cookie.
      const cookies = up.headers.getSetCookie?.() ?? [];
      if (cookies.length) res.setHeader("Set-Cookie", cookies.map((v) => v.replace(/;\s*Secure/gi, "").replace(/;\s*Domain=[^;]*/gi, "")));
      res.writeHead(up.status);
      res.end(Buffer.from(await up.arrayBuffer()));
      console.log(`${req.method} ${req.url.split("?")[0]} → ${up.status}`);
    } catch (e) {
      res.writeHead(502, { "Content-Type": "application/json" }).end(JSON.stringify({ error: "The HELIOS site could not be reached." }));
      console.log(`${req.method} ${req.url} → failed: ${e instanceof Error ? e.message : e}`);
    }
  })
  .listen(PORT, () => console.log(`HELIOS pass-through on http://localhost:${PORT} → ${SITE}`));
