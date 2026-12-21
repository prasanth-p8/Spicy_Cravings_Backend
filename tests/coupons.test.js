// Bill and coupon sums. Run with: npm test
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  COUPONS,
  FEES,
  findCoupon,
  getDiscount,
  getCouponProblem,
  getBill,
} = require("../coupons");

const coupon = (code) => COUPONS.find((each) => each.code === code);

test("findCoupon ignores case and spaces, and rejects unknown codes", () => {
  assert.equal(findCoupon(" welcome50 ").code, "WELCOME50");
  assert.equal(findCoupon("NOPE"), null);
  assert.equal(findCoupon(undefined), null);
});

test("WELCOME50 takes half off, up to ₹200", () => {
  assert.equal(getDiscount(coupon("WELCOME50"), 300), 150);
  assert.equal(getDiscount(coupon("WELCOME50"), 1000), 200);
  // whole rupees, rounded down
  assert.equal(getDiscount(coupon("WELCOME50"), 155), 77);
});

test("WELCOME50 works once per account", () => {
  assert.equal(getCouponProblem(coupon("WELCOME50"), 300, false), null);
  assert.match(getCouponProblem(coupon("WELCOME50"), 300, true), /already used/);
});

test("BIGSAVE200 needs ₹1000 and takes ₹200 off", () => {
  assert.equal(getCouponProblem(coupon("BIGSAVE200"), 1000, false), null);
  assert.equal(
    getCouponProblem(coupon("BIGSAVE200"), 950, false),
    "Add ₹50 more to use this coupon"
  );
  assert.equal(getDiscount(coupon("BIGSAVE200"), 1200), 200);
});

test("BUDGET10 needs ₹399 and takes 10% off with no cap", () => {
  assert.equal(getCouponProblem(coupon("BUDGET10"), 399, false), null);
  assert.notEqual(getCouponProblem(coupon("BUDGET10"), 398, false), null);
  assert.equal(getDiscount(coupon("BUDGET10"), 5000), 500);
});

test("a discount is never more than the item total", () => {
  assert.equal(getDiscount({ type: "flat", value: 200, maxDiscount: null }, 150), 150);
});

test("delivery is free only above ₹149", () => {
  assert.equal(getBill(149).deliveryFee, FEES.deliveryFee);
  assert.equal(getBill(150).deliveryFee, 0);
});

test("the bill adds up: items − coupon + handling + delivery", () => {
  assert.deepEqual(getBill(100), {
    itemTotal: 100,
    discount: 0,
    handlingFee: 20,
    deliveryFee: 30,
    toPay: 150,
  });
  assert.equal(getBill(1000, 200).toPay, 1000 - 200 + 20);
});
