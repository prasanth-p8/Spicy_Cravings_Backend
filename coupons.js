// Coupons offered at checkout. The server is the judge: the cart page shows
// these and works out the saving the same way, but every order is checked
// again here before it is saved.
const COUPONS = [
  {
    code: "WELCOME50",
    title: "First coupon treat",
    description: "Flat 50% off up to ₹200, once per account",
    type: "percent",
    value: 50,
    maxDiscount: 200,
    minOrder: 0,
    oncePerUser: true,
  },
  {
    code: "BIGSAVE200",
    title: "Order big, save big",
    description: "Flat ₹200 off on orders of ₹1000 and above",
    type: "flat",
    value: 200,
    maxDiscount: null,
    minOrder: 1000,
    oncePerUser: false,
  },
  {
    code: "BUDGET10",
    title: "Budget discount",
    description: "Flat 10% off on orders of ₹399 and above",
    type: "percent",
    value: 10,
    maxDiscount: null,
    minOrder: 399,
    oncePerUser: false,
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
// alreadyUsed: the user has an earlier order with this coupon
const getCouponProblem = (coupon, itemTotal, alreadyUsed) => {
  if (coupon.oncePerUser && alreadyUsed) {
    return "You have already used this coupon";
  }
  if (itemTotal < coupon.minOrder) {
    return `Add ₹${coupon.minOrder - itemTotal} more to use this coupon`;
  }
  return null;
};

// charges added to every order (rupees). Delivery is free when the item
// total is above freeDeliveryAbove. Coupons apply to the item total only.
const FEES = {
  handlingFee: 20,
  deliveryFee: 30,
  freeDeliveryAbove: 149,
};

// the full bill for an item total and a coupon discount
const getBill = (itemTotal, discount = 0) => {
  const deliveryFee = itemTotal > FEES.freeDeliveryAbove ? 0 : FEES.deliveryFee;
  return {
    itemTotal,
    discount,
    handlingFee: FEES.handlingFee,
    deliveryFee,
    toPay: itemTotal - discount + FEES.handlingFee + deliveryFee,
  };
};

module.exports = {
  COUPONS,
  FEES,
  findCoupon,
  getDiscount,
  getCouponProblem,
  getBill,
};
