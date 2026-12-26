import { expect, it } from "vitest";

it("fails on purpose for the CI-001 trial", () => {
  expect(1).toBe(2);
});
