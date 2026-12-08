import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { normalizeBdPhone } from "../shared/bd-phone.ts";
import { SCC_WARDS, isValidSccWard } from "../shared/wards.ts";
import { GET as getHealthz } from "../app/healthz/route.ts";

test("normalizeBdPhone parses local, +880, formatted, and Bengali-digit numbers", () => {
  assert.deepEqual(normalizeBdPhone("01712345678"), {
    e164: "+8801712345678",
    display: "01712345678",
  });
  assert.deepEqual(normalizeBdPhone("+880 1812-345678"), {
    e164: "+8801812345678",
    display: "01812345678",
  });
  assert.deepEqual(normalizeBdPhone("8801912345678"), {
    e164: "+8801912345678",
    display: "01912345678",
  });
  assert.deepEqual(normalizeBdPhone("০১৭১২-৩৪৫৬৭৮"), {
    e164: "+8801712345678",
    display: "01712345678",
  });
  assert.deepEqual(normalizeBdPhone("+৮৮০ ১৩১২৩৪৫৬৭৮"), {
    e164: "+8801312345678",
    display: "01312345678",
  });
});

test("normalizeBdPhone rejects invalid prefixes, lengths, and foreign numbers", () => {
  for (const bad of ["", "01212345678", "01012345678", "0171234567", "017123456789", "+14155552671", "abc"]) {
    assert.equal(normalizeBdPhone(bad), null, `expected ${JSON.stringify(bad)} to be rejected`);
  }
});

test("SCC_WARDS covers Sylhet City Corporation wards 1 through 42", () => {
  assert.equal(SCC_WARDS.length, 42);
  assert.equal(SCC_WARDS[0], 1);
  assert.equal(SCC_WARDS[41], 42);
  assert.equal(isValidSccWard(1), true);
  assert.equal(isValidSccWard(42), true);
  assert.equal(isValidSccWard(0), false);
  assert.equal(isValidSccWard(43), false);
  assert.equal(isValidSccWard(1.5), false);
  assert.equal(isValidSccWard("12"), false);
});

test("Next.js /healthz returns 200 ok JSON", async () => {
  const res = getHealthz();
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true });
});

test("Express /api/health returns 200 when DB is up and 503 when DB is down", async (t) => {
  if (!fs.existsSync("backend/dist/server.js")) {
    t.skip("backend/dist/server.js not built yet — run npm run build:api");
    return;
  }

  const { createApp } = await import("../backend/dist/server.js");

  const start = async (dbUp) => {
    const app = createApp({ checkHealth: async () => dbUp });
    const server = await new Promise((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    const { port } = server.address();
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      return { status: res.status, body: await res.json() };
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  };

  assert.deepEqual(await start(true), { status: 200, body: { ok: true, db: "up" } });
  assert.deepEqual(await start(false), { status: 503, body: { ok: false, db: "down" } });
});
