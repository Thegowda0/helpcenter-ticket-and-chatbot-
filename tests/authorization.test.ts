import { describe, expect, it } from "vitest";
import { requireAnyRole, requirePrincipalType, type AuthorizationContext } from "../src/auth/authorization";

const customer: AuthorizationContext = {
  principalId: "p_customer", principalType: "customer", roles: ["customer"],
};
const agent: AuthorizationContext = {
  principalId: "p_agent", principalType: "agent", roles: ["agent"],
};
const admin: AuthorizationContext = {
  principalId: "p_admin", principalType: "admin", roles: ["admin"],
};

describe("authorization policy primitives", () => {
  it("allows only explicitly assigned matching roles", () => {
    expect(() => requireAnyRole(agent, ["agent", "supervisor"])).not.toThrow();
    expect(() => requireAnyRole(admin, ["admin"])).not.toThrow();
  });

  it("does not allow a customer to access agent or admin actions", () => {
    expect(() => requireAnyRole(customer, ["agent", "supervisor", "admin"]))
      .toThrowError(expect.objectContaining({ status: 403, code: "insufficient_permissions" }));
  });

  it("checks principal type independently from role", () => {
    expect(() => requirePrincipalType(agent, ["agent", "admin"])).not.toThrow();
    expect(() => requirePrincipalType(customer, ["agent", "admin"]))
      .toThrowError(expect.objectContaining({ status: 403, code: "principal_type_not_allowed" }));
  });

  it("rejects invalid or empty server policy definitions", () => {
    expect(() => requireAnyRole(customer, [])).toThrow();
    expect(() => requireAnyRole(customer, ["owner" as never])).toThrow();
  });
});
