import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  interopDefault: true,
  moduleCache: false,
});
const { markPiWebHostEnvironment, PI_WEB_HOST_ENV } = await jiti.import("./rpc-manager.ts");

test("marks the host environment without overwriting an existing value", () => {
  const fresh = {};
  markPiWebHostEnvironment(fresh);
  assert.equal(fresh[PI_WEB_HOST_ENV], "1");

  const existing = { [PI_WEB_HOST_ENV]: "0" };
  markPiWebHostEnvironment(existing);
  assert.equal(existing[PI_WEB_HOST_ENV], "0");
});
