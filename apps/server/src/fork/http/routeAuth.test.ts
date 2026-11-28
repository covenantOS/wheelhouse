import { describe, expect, it } from "vite-plus/test";

import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  AuthPreviewOperateScope,
} from "@t3tools/contracts";

import { DESKTOP_SUBJECT, PAIRED_DEVICE_SUBJECT, sessionRefusal } from "./routeAuth.ts";

const desktop = {
  method: "bearer-access-token",
  subject: DESKTOP_SUBJECT,
  scopes: [AuthPreviewOperateScope, AuthOrchestrationOperateScope, AuthAccessWriteScope],
};
const paired = { ...desktop, subject: PAIRED_DEVICE_SUBJECT };

const desktopPolicy = { pairedPhone: false, scopes: [AuthPreviewOperateScope] } as const;
const adminPolicy = {
  pairedPhone: false,
  scopes: [AuthPreviewOperateScope, AuthAccessWriteScope],
} as const;
const phonePolicy = {
  pairedPhone: true,
  scopes: [AuthPreviewOperateScope, AuthOrchestrationOperateScope],
} as const;

describe("sessionRefusal", () => {
  it("admits only the desktop's own bearer session by default", () => {
    expect(sessionRefusal(desktop, desktopPolicy)).toBeNull();
    expect(sessionRefusal({ ...desktop, method: "dpop-access-token" }, desktopPolicy)).toBeNull();
    expect(sessionRefusal(paired, desktopPolicy)).toEqual({ error: "desktop_required" });
    expect(sessionRefusal({ ...desktop, subject: "cloud-connect" }, desktopPolicy)).toEqual({
      error: "desktop_required",
    });
    expect(sessionRefusal({ ...desktop, subject: "mcp-client" }, desktopPolicy)).toEqual({
      error: "desktop_required",
    });
    expect(sessionRefusal({ ...desktop, method: "browser-session-cookie" }, desktopPolicy)).toEqual(
      { error: "bearer_required" },
    );
  });

  it("refuses a cookie session even under the desktop subject", () => {
    expect(sessionRefusal({ ...paired, method: "browser-session-cookie" }, phonePolicy)).toEqual({
      error: "bearer_required",
    });
  });

  it("names the first missing scope", () => {
    expect(sessionRefusal({ ...desktop, scopes: [] }, desktopPolicy)).toEqual({
      error: "scope_required",
      scope: AuthPreviewOperateScope,
    });
    expect(sessionRefusal({ ...desktop, scopes: [AuthPreviewOperateScope] }, adminPolicy)).toEqual({
      error: "scope_required",
      scope: AuthAccessWriteScope,
    });
  });

  it("admits a paired phone only where the policy names it, with every scope it needs", () => {
    expect(sessionRefusal(paired, phonePolicy)).toBeNull();
    expect(sessionRefusal(desktop, phonePolicy)).toBeNull();
    expect(sessionRefusal({ ...paired, scopes: [AuthPreviewOperateScope] }, phonePolicy)).toEqual({
      error: "scope_required",
      scope: AuthOrchestrationOperateScope,
    });
    expect(sessionRefusal({ ...paired, subject: "cloud-connect" }, phonePolicy)).toEqual({
      error: "desktop_required",
    });
  });
});
