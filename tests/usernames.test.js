// Username rules and suggestions. Run with: npm test
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  getUsernameProblem,
  getUsernameCandidates,
  pickGoogleUsername,
} = require("../usernames");

test("letters and numbers are fine", () => {
  for (const name of ["ravi", "Ravi2026", "12345"]) {
    assert.equal(getUsernameProblem(name), null);
  }
});

test("email addresses and special characters are refused", () => {
  assert.match(getUsernameProblem("ravi@example.com"), /email/);
  for (const name of ["ravi.k", "ravi_k", "ravi k", "ravi-k", "ravi!"]) {
    assert.match(getUsernameProblem(name), /only letters and numbers/);
  }
});

test("too short, too long and missing names are refused", () => {
  for (const name of ["ab", "a".repeat(31), "", undefined, 123]) {
    assert.notEqual(getUsernameProblem(name), null);
  }
});

test("suggestions are usable, different from the typed name and unique", () => {
  const typed = [
    { username: "Ravi", firstname: "Ravi", lastname: "Kumar" },
    { username: "ravi.k@example.com" },
    { username: "!!!" },
    { username: "a".repeat(30), lastname: "b".repeat(50) },
  ];
  for (const values of typed) {
    const names = getUsernameCandidates(values);
    assert.ok(names.length >= 4);
    assert.equal(new Set(names).size, names.length);
    for (const name of names) {
      assert.equal(getUsernameProblem(name), null);
      assert.notEqual(name, values.username.toLowerCase());
    }
  }
  assert.ok(getUsernameCandidates(typed[0]).includes("ravikumar"));
});

test("Google accounts get a free username that follows the rules", async () => {
  const free = (taken) => async (values) =>
    getUsernameCandidates(values).filter((name) => !taken.includes(name));
  const jane = {
    email: "Jane_Doe.1+food@gmail.com",
    firstname: "Jane",
    lastname: "Doe",
  };
  assert.equal(await pickGoogleUsername(jane, free([])), "janedoe1");
  const next = await pickGoogleUsername(jane, free(["janedoe1"]));
  assert.equal(getUsernameProblem(next), null);
  assert.notEqual(next, "janedoe1");
  // a short address and no names still give a usable username
  const short = await pickGoogleUsername({ email: "a@b.co" }, free([]));
  assert.equal(getUsernameProblem(short), null);
});
