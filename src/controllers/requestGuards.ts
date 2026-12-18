import type { RequestHandler } from "express";

const safeMethods = new Set(["GET", "HEAD", "OPTIONS"]);

// Refuses state-changing requests that a browser sends from another origin, the same check as
// Go's http.CrossOriginProtection. Clients that send neither header, such as curl, aren't browsers
// carrying someone else's session, so they pass.
export const sameOriginWrites: RequestHandler = (req, res, next) => {
  if (safeMethods.has(req.method)) return next();

  const site = req.get("sec-fetch-site");
  if (site !== undefined) {
    if (site === "same-origin" || site === "none") return next();
    return refuse(res);
  }

  const origin = req.get("origin");
  if (origin === undefined) return next();
  if (originHost(origin) === req.get("host")) return next();
  return refuse(res);
};

function originHost(origin: string): string | undefined {
  try {
    return new URL(origin).host;
  } catch {
    return undefined;
  }
}

function refuse(res: Parameters<RequestHandler>[1]) {
  res.status(403).send("Cross-origin request refused");
}
