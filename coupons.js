// Coupons offered at checkout. The server is the judge: the cart page shows
// these and works out the saving the same way, but every order is checked
// again here before it is saved.
const COUPONS = [
  {
    code: "WELCOME50",
    title: "First order treat",
    description: "Flat 50% off up to ₹200 on your first order",
    type: "percent",
    value: 50,
    maxDiscount: 200,
    minOrder: 0,
    firstOrderOnly: true,
  },
  {
    code: "BIGSAVE200",
    title: "Order big, save big",
    description: "Flat ₹200 off on orders of ₹1000 and above",
    type: "flat",
    value: 200,
    maxDiscount: null,
    minOrder: 1000,
    firstOrderOnly: false,
  },
  {
    code: "BUDGET10",
    title: "Budget discount",
    description: "Flat 10% off on orders of ₹399 and above",
    type: "percent",
    value: 10,
    maxDiscount: null,
    minOrder: 399,
    firstOrderOnly: false,
  },
];

const findCoupon = (code) =>
  COUPONS.find(
    (coupon) =>
      typeof code === "string" && coupon.code === code.trim().toUpperCase()
  ) || null;

// rupees off an item total; whole rupees, never more than the bill
const getDiscount = (coupon, itemTotal) => {
  let discount =
    coupon.type === "percent"
      ? Math.floor((itemTotal * coupon.value) / 100)
      : coupon.value;
  if (coupon.maxDiscount !== null) discount = Math.min(discount, coupon.maxDiscount);
  return Math.max(0, Math.min(discount, itemTotal));
};

// why a coupon can't be used, or null when it can
const getCouponProblem = (coupon, itemTotal, hasOrdered) => {
  if (coupon.firstOrderOnly && hasOrdered) {
    return "This coupon is only for your first order";
  }
  if (itemTotal < coupon.minOrder) {
    return `Add ₹${coupon.minOrder - itemTotal} more to use this coupon`;
  }
  return null;
};

module.exports = { COUPONS, findCoupon, getDiscount, getCouponProblem };
