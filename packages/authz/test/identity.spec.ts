import { hasRole, isAdmin, parseRolesHeader } from "../src";

describe("parseRolesHeader", () => {
  it("parses a JSON array", () => {
    expect(parseRolesHeader('["ROLE_ADMIN","ROLE_USER"]')).toEqual([
      "ROLE_ADMIN",
      "ROLE_USER",
    ]);
  });

  it("parses the Go fmt.Sprint format", () => {
    expect(parseRolesHeader("[ROLE_ADMIN ROLE_USER]")).toEqual([
      "ROLE_ADMIN",
      "ROLE_USER",
    ]);
  });

  it("parses a comma-separated list", () => {
    expect(parseRolesHeader("ROLE_ADMIN, ROLE_USER")).toEqual([
      "ROLE_ADMIN",
      "ROLE_USER",
    ]);
  });

  it("strips the oauth2-proxy role: prefix from Keycloak realm roles", () => {
    expect(
      parseRolesHeader("role:ROLE_ADMIN,role:ROLE_USER,role:offline_access"),
    ).toEqual(["ROLE_ADMIN", "ROLE_USER"]);
  });

  it("returns an empty array for an empty header or empty list", () => {
    expect(parseRolesHeader("")).toEqual([]);
    expect(parseRolesHeader("  ")).toEqual([]);
    expect(parseRolesHeader("[]")).toEqual([]);
  });

  it("drops values without the ROLE_ prefix", () => {
    expect(
      parseRolesHeader('["ROLE_USER","offline_access","default-roles-nexus"]'),
    ).toEqual(["ROLE_USER"]);
  });
});

describe("hasRole / isAdmin", () => {
  const admin = {
    userId: "u1",
    email: "",
    username: "",
    roles: ["ROLE_ADMIN", "ROLE_USER"],
  };
  const user = { ...admin, roles: ["ROLE_USER"] };

  it("detects a role", () => {
    expect(hasRole(user, "ROLE_USER")).toBe(true);
    expect(hasRole(user, "ROLE_ADMIN")).toBe(false);
  });

  it("detects an admin", () => {
    expect(isAdmin(admin)).toBe(true);
    expect(isAdmin(user)).toBe(false);
  });
});
