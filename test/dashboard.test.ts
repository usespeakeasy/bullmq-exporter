import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { after, before, test } from "node:test";
import express from "express";
import { ConfigureRoutes } from "../src/controllers/dashboard";

let server: Server;
let base: string;

before(async () => {
  const app = express();
  const router = express.Router();
  app.use("/bullmq", router);
  ConfigureRoutes(router, {
    basePath: "/bullmq",
    users: [
      { username: "admin", password: "admin-pw", role: "admin" },
      { username: "viewer", password: "viewer-pw", role: "user" },
      { username: "locked", password: "locked-pw", role: "user" },
      { username: "forgetful", password: "forgetful-pw", role: "user" },
      { username: "queried", password: "queried-pw", role: "admin" },
    ],
    cookieSecret: "test-only",
    cookieMaxAge: "1h",
    queues: [],
  });
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(() => {
  server.close();
});

function login(
  username: string,
  password: string,
  headers: Record<string, string> = {},
) {
  return fetch(`${base}/bullmq/ui/login`, {
    method: "POST",
    redirect: "manual",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      ...headers,
    },
    body: new URLSearchParams({ username, password }),
  });
}

test("a login from the page itself signs in with a SameSite=Lax session cookie", async () => {
  const res = await login("admin", "admin-pw", {
    "sec-fetch-site": "same-origin",
    origin: base,
  });
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "/bullmq/ui/admin");
  const cookie = res.headers.get("set-cookie") ?? "";
  assert.match(cookie, /^connect\.sid=/);
  assert.match(cookie, /; HttpOnly/);
  assert.match(cookie, /; SameSite=Lax/);
  assert.doesNotMatch(
    cookie,
    /; Secure/,
    "the clusters serve the dashboard over HTTP",
  );
});

test("a client that sends no browser headers can still sign in", async () => {
  const res = await login("viewer", "viewer-pw");
  assert.equal(res.status, 302);
  assert.equal(res.headers.get("location"), "/bullmq/ui");
});

test("a wrong password of the right length is refused", async () => {
  const res = await login("viewer", "viewer-px");
  assert.equal(res.headers.get("location"), "/bullmq/ui/login?invalid=true");
});

test("writes from another site are refused before the session is read", async () => {
  const crossSite: Record<string, string>[] = [
    { "sec-fetch-site": "cross-site" },
    { "sec-fetch-site": "same-site" },
    { origin: "http://evil.example" },
    { origin: "null" },
  ];
  for (const headers of crossSite) {
    const res = await login("admin", "admin-pw", headers);
    assert.equal(res.status, 403, JSON.stringify(headers));
    assert.equal(res.headers.get("set-cookie"), null);
  }
  const add = await fetch(`${base}/bullmq/ui/admin/api/queues/any/add`, {
    method: "POST",
    redirect: "manual",
    headers: { "sec-fetch-site": "cross-site" },
  });
  assert.equal(add.status, 403);
});

test("reads from another site still load, as when following a link", async () => {
  const res = await fetch(`${base}/bullmq/ui/login`, {
    headers: { "sec-fetch-site": "cross-site" },
  });
  assert.equal(res.status, 200);
});

test("five failed logins lock that username only", async () => {
  for (let i = 0; i < 5; i++) {
    const res = await login("locked", "wrong");
    assert.equal(res.headers.get("location"), "/bullmq/ui/login?invalid=true");
  }
  const right = await login("locked", "locked-pw");
  assert.equal(right.headers.get("location"), "/bullmq/ui/login?invalid=true");

  const page = await fetch(`${base}/bullmq/ui/login?invalid=true`);
  assert.match(
    await page.text(),
    /After 5 failed attempts, a username is locked for 15 minutes/,
  );

  const other = await login("viewer", "viewer-pw");
  assert.equal(other.headers.get("location"), "/bullmq/ui");
});

test("a username in the query string is held to the same lock", async () => {
  const viaQuery = (password: string) =>
    fetch(`${base}/bullmq/ui/login?username=queried`, {
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ password }),
    });
  const first = await viaQuery("queried-pw");
  assert.equal(first.headers.get("location"), "/bullmq/ui/admin");
  for (let i = 0; i < 5; i++) await viaQuery("wrong");
  for (const res of [
    await viaQuery("queried-pw"),
    await login("queried", "queried-pw"),
  ]) {
    assert.equal(res.headers.get("location"), "/bullmq/ui/login?invalid=true");
  }
});

test("a successful login clears that username's failures", async () => {
  for (const password of [
    ..."wwww",
    "forgetful-pw",
    ..."wwww",
    "forgetful-pw",
  ]) {
    await login("forgetful", password === "w" ? "wrong" : password);
  }
  const res = await login("forgetful", "forgetful-pw");
  assert.equal(res.headers.get("location"), "/bullmq/ui");
});

test("unknown usernames get the same answer as a locked one", async () => {
  for (let i = 0; i < 6; i++) {
    const res = await login(`nobody-${i % 2}`, "wrong");
    assert.equal(res.headers.get("location"), "/bullmq/ui/login?invalid=true");
  }
});
