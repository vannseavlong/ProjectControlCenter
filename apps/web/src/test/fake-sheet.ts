import { createFakeSheet as createSheet } from "@pcc/db/testing";
import { vi } from "vitest";

/** The shared fake sheet, with its environment set through vitest. Call `install` in `beforeEach`. */
export function createFakeSheet() {
  const sheet = createSheet();
  return { ...sheet, install: () => sheet.install((name, value) => vi.stubEnv(name, value)) };
}
