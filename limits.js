// Counts attempts per key (eg: an IP address) in a sliding time window, so
// password guessing and sign-up spam slow to a crawl. Kept in memory: the
// backend runs as one server, and a restart only forgets old counts.
const createLimiter = ({ windowMs, max }) => {
  const attempts = new Map(); // key -> timestamps of recent attempts

  const recent = (key, now = Date.now()) =>
    (attempts.get(key) || []).filter((time) => now - time < windowMs);

  // forget keys with no recent attempts, so the map doesn't grow forever
  const cleanup = setInterval(() => {
    for (const key of attempts.keys()) {
      const left = recent(key);
      if (left.length === 0) attempts.delete(key);
      else attempts.set(key, left);
    }
  }, windowMs);
  cleanup.unref();

  return {
    // minutes to wait before trying again, or 0 when the key may go ahead
    waitMinutes(key) {
      const now = Date.now();
      const times = recent(key, now);
      if (times.length < max) return 0;
      return Math.max(1, Math.ceil((times[0] + windowMs - now) / 60000));
    },
    add(key) {
      const times = recent(key);
      times.push(Date.now());
      attempts.set(key, times);
    },
    reset(key) {
      attempts.delete(key);
    },
  };
};

const tooManyMessage = (minutes) =>
  `Too many attempts. Please wait ${minutes} ${
    minutes === 1 ? "minute" : "minutes"
  } and try again.`;

module.exports = { createLimiter, tooManyMessage };
