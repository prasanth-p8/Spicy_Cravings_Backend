// Rules for new usernames (Register, Profile and Google sign-up), and similar
// names to offer when one is taken. The site repeats the rules to answer while
// the user types; the server decides.
const MIN_LENGTH = 3;
const MAX_LENGTH = 30;

// why a username can't be used, or null when its form is fine
// (whether it is taken is a separate question for the database)
const getUsernameProblem = (username) => {
  if (typeof username !== "string" || username === "") {
    return "Choose a username";
  }
  if (username.includes("@")) return "Username can't be an email address";
  if (/[^A-Za-z0-9]/.test(username)) {
    return "Use only letters and numbers, no spaces or special characters";
  }
  if (username.length < MIN_LENGTH || username.length > MAX_LENGTH) {
    return `Use ${MIN_LENGTH} to ${MAX_LENGTH} letters or numbers`;
  }
  return null;
};

// names like the one typed, best first; the caller drops the taken ones.
// An email address is reduced to the part before the @.
const getUsernameCandidates = (
  { username = "", firstname = "", lastname = "" },
  random = Math.random
) => {
  const clean = (text) =>
    String(text)
      .split("@")[0]
      .replace(/[^A-Za-z0-9]/g, "")
      .toLowerCase()
      .slice(0, 20);
  const first = clean(firstname);
  const last = clean(lastname);
  const base = clean(username) || first || "foodie";
  const number = (digits) =>
    Math.floor((1 + random() * 9) * 10 ** (digits - 1));

  const candidates = [
    base,
    last && !base.includes(last) ? base + last : "",
    first && !base.includes(first) ? first + base : "",
    first && last ? first + last : "",
    ...Array.from({ length: 5 }, () => `${base}${number(2)}`),
    ...Array.from({ length: 5 }, () => `${base}${number(4)}`),
  ];
  const typed = String(username).toLowerCase();
  return [...new Set(candidates)].filter(
    (name) => name !== typed && getUsernameProblem(name) === null
  );
};

// the username for a new Google account, from its email and name: letters and
// numbers only, like every new username. findFree(values) resolves to the free
// candidates, best first.
const pickGoogleUsername = async ({ email, firstname, lastname }, findFree) => {
  // "jane.doe+food@gmail.com" -> "jane.doe@gmail.com"
  const username = email.replace(/\+[^@]*@/, "@");
  // the numbers are random, so another round offers new names
  for (let round = 0; round < 10; round += 1) {
    const [name] = await findFree({ username, firstname, lastname });
    if (name) return name;
  }
  throw new Error("No free username found");
};

module.exports = {
  getUsernameProblem,
  getUsernameCandidates,
  pickGoogleUsername,
};
