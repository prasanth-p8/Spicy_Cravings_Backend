// Attempt limits on login, sign-up and reset codes. Run with: npm test
const test = require("node:test");
const assert = require("node:assert/strict");
const { createLimiter, tooManyMessage } = require("../limits");

test("allows attempts up to the limit, then asks to wait", () => {
  const limiter = createLimiter({ windowMs: 60 * 1000, max: 3 });
  for (let i = 0; i < 3; i += 1) {
    assert.equal(limiter.waitMinutes("1.2.3.4"), 0);
    limiter.add("1.2.3.4");
  }
  assert.equal(limiter.waitMinutes("1.2.3.4"), 1);
  // another address is not affected
  assert.equal(limiter.waitMinutes("5.6.7.8"), 0);
});

test("reset clears an address, eg: after a correct password", () => {
  const limiter = createLimiter({ windowMs: 60 * 1000, max: 1 });
  limiter.add("1.2.3.4");
  assert.ok(limiter.waitMinutes("1.2.3.4") > 0);
  limiter.reset("1.2.3.4");
  assert.equal(limiter.waitMinutes("1.2.3.4"), 0);
});

test("old attempts stop counting once the window passes", async () => {
  const limiter = createLimiter({ windowMs: 50, max: 1 });
  limiter.add("1.2.3.4");
  assert.ok(limiter.waitMinutes("1.2.3.4") > 0);
  await new Promise((resolve) => setTimeout(resolve, 70));
  assert.equal(limiter.waitMinutes("1.2.3.4"), 0);
});

test("the wait message reads naturally", () => {
  assert.equal(tooManyMessage(1), "Too many attempts. Please wait 1 minute and try again.");
  assert.equal(tooManyMessage(5), "Too many attempts. Please wait 5 minutes and try again.");
});
