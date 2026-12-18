import assert from "node:assert/strict";
import { test } from "node:test";
import { LoginThrottle } from "../src/controllers/loginThrottle";

test("locks after the limit and unlocks as failures leave the window", () => {
  let now = 0;
  const throttle = new LoginThrottle(3, 1000, () => now);
  for (let i = 0; i < 3; i++) {
    assert.equal(throttle.isLocked("admin"), false);
    throttle.recordFailure("admin");
    now += 100;
  }
  assert.equal(throttle.isLocked("admin"), true);
  assert.equal(throttle.isLocked("other"), false);

  now = 1000; // the first failure (t=0) has left the window
  assert.equal(throttle.isLocked("admin"), false);
});

test("a successful login clears the count", () => {
  const throttle = new LoginThrottle(2, 1000, () => 0);
  throttle.recordFailure("admin");
  throttle.reset("admin");
  throttle.recordFailure("admin");
  assert.equal(throttle.isLocked("admin"), false);
});
