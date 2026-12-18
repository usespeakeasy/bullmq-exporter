import { createHash, timingSafeEqual } from "node:crypto";
import { Router } from "express";
import express from "express";
import session from "express-session";
import { ExpressAdapter } from "@bull-board/express";
import { createBullBoard } from "@bull-board/api";
import passport from "passport";
import { Strategy as LocalStrategy } from "passport-local";
import { ensureLoggedIn } from "connect-ensure-login";
import { Queue } from "bullmq";
import { GuardedBullMQAdapter } from "./guardedBullMQAdapter";
import { LoginThrottle } from "./loginThrottle";
import { sameOriginWrites } from "./requestGuards";
import { renderLoginPage } from "./views/login";
import logger from "../logger";
function parseDuration(str: string): number | null {
  const match = str.trim().match(/^(\d+(?:\.\d+)?)\s*(ms|s|m|h|d|w|y)$/);
  if (!match) return null;
  const n = parseFloat(match[1]);
  const unit: Record<string, number> = {
    ms: 1, s: 1000, m: 60000, h: 3600000, d: 86400000, w: 604800000, y: 31557600000,
  };
  return n * unit[match[2]];
}

export interface User {
  username: string;
  password: string;
  role: string;
}

export interface DashboardOptions {
  basePath: string;
  users: User[];
  cookieSecret: string;
  cookieMaxAge: string;
  queues: Array<Queue>;
}

const maxFailedLogins = 5;
const failedLoginWindowMs = 15 * 60 * 1000;

let users: Map<string, User> = new Map();
let loginThrottle = new LoginThrottle(maxFailedLogins, failedLoginWindowMs);

function passwordMatches(expected: string, given: string): boolean {
  const digest = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(digest(expected), digest(given));
}

passport.use(
  new LocalStrategy(function (username, password, cb) {
    const user = users.get(username);
    if (user === undefined) return cb(null, false);
    if (passwordMatches(user.password, password)) {
      loginThrottle.reset(username);
      return cb(null, { user: user.username, role: user.role });
    }
    loginThrottle.recordFailure(username);
    return cb(null, false);
  })
);

passport.serializeUser((user, cb) => {
  cb(null, user);
});

passport.deserializeUser((user, cb) => {
  cb(null, user as any);
});

const ensureRole = (options: any): express.RequestHandler => {
  return (req, res, next) => {
    const user = (req.session as any)?.passport.user;
    if (user.role == options.role) return next();
    res.redirect(options.failureRedirect);
  };
};

export function ConfigureRoutes(app: Router, opts: DashboardOptions) {
  const basePath = opts.basePath;
  const cookieSecret = opts.cookieSecret;
  const queues = opts.queues;
  const cookieMaxAge = parseDuration(opts.cookieMaxAge);
  users = new Map(opts.users.map((u) => [u.username, u]));
  loginThrottle = new LoginThrottle(maxFailedLogins, failedLoginWindowMs);

  logger.info(
    `Setting up routes for dashboard with basePath ${
      basePath == "" ? "/" : basePath
    }`
  );
  const failedLoginRedirect = basePath + "/ui/login?invalid=true";
  const lockedLoginRedirect = basePath + "/ui/login?locked=true";
  const requireLoginRedirect = basePath + "/ui/login";

  app.use(sameOriginWrites);
  app.use(passport.initialize());
  app.use(
    session({
      secret: cookieSecret,
      saveUninitialized: true,
      resave: true,
      // "auto": Secure only on HTTPS requests. The clusters serve the dashboard over HTTP on WARP.
      cookie: {
        maxAge: cookieMaxAge ?? undefined,
        sameSite: "lax",
        secure: "auto",
      },
    })
  );
  app.use(express.urlencoded({ extended: false }));
  app.use(passport.session());

  app.get(`/ui/login`, (req, res) => {
    res.send(
      renderLoginPage(
        req.query.invalid === "true",
        req.query.locked === "true",
        requireLoginRedirect,
      ),
    );
  });

  app.post(
    `/ui/login`,
    (req, res, next) => {
      const username = req.body?.username;
      if (typeof username === "string" && loginThrottle.isLocked(username)) {
        return res.redirect(lockedLoginRedirect);
      }
      next();
    },
    passport.authenticate("local", { failureRedirect: failedLoginRedirect }),
    (req, res) => {
      const user = (req.session as any)?.passport.user;
      if (user.role == "admin") return res.redirect(`${basePath}/ui/admin`);
      return res.redirect(`${basePath}/ui`);
    }
  );

  // readOnly bull board
  const readOnlyAdapter = new ExpressAdapter();
  readOnlyAdapter.setBasePath(`${basePath}/ui`);
  createBullBoard({
    queues: queues.map((q) => new GuardedBullMQAdapter(q, { readOnlyMode: true })),
    serverAdapter: readOnlyAdapter,
  });

  app.use(
    `/ui`,
    ensureLoggedIn({ redirectTo: requireLoginRedirect }),
    readOnlyAdapter.getRouter()
  );

  // admin bull board
  const adminAdapter = new ExpressAdapter();
  adminAdapter.setBasePath(`${basePath}/ui/admin`);
  createBullBoard({
    queues: queues.map((q) => new GuardedBullMQAdapter(q)),
    serverAdapter: adminAdapter,
  });

  app.use(
    `/ui/admin`,
    ensureLoggedIn({ redirectTo: requireLoginRedirect }),
    ensureRole({ role: "admin", failureRedirect: `${basePath}/ui` }),
    adminAdapter.getRouter()
  );
}
