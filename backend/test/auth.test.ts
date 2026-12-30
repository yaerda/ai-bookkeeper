import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SignJWT } from "jose";
import { authenticate, normalizeEmail, validateClaims } from "../src/shared/auth.js";

const config = {
  authIssuer: "https://issuer.example/tenant/v2.0",
  authAudience: "api-client-id",
  authScope: "sync.readwrite"
};

describe("validateClaims", () => {
  it("uses issuer and subject as the immutable identity", () => {
    const result = validateClaims({
      iss: config.authIssuer,
      aud: config.authAudience,
      sub: "subject-1",
      scp: "openid sync.readwrite",
      emails: ["  Person@Example.COM "]
    }, config);

    assert.deepEqual(result, {
      issuer: config.authIssuer,
      subject: "subject-1",
      email: "person@example.com"
    });
  });

  it("rejects tokens without the sync scope", () => {
    assert.throws(() => validateClaims({
      iss: config.authIssuer,
      aud: config.authAudience,
      sub: "subject-1",
      scp: "openid",
      email: "person@example.com"
    }, config), /scope/i);
  });

  it("rejects a token issued for another API", () => {
    assert.throws(() => validateClaims({
      iss: config.authIssuer,
      aud: "another-api",
      sub: "subject-1",
      scp: "sync.readwrite",
      email: "person@example.com"
    }, config), /audience/i);
  });
});

describe("normalizeEmail", () => {
  it("trims and lowercases email addresses", () => {
    assert.equal(normalizeEmail(" User@Example.COM "), "user@example.com");
  });
});

describe("authenticate (Edge SSO HS256 bridge)", () => {
  const secret = "test-edge-sso-secret-must-be-at-least-32-bytes-long";
  const edgeConfig = {
    authIssuer: "https://issuer.example/tenant/v2.0",
    authAudience: "api-client-id",
    authScope: "sync.readwrite",
    authJwksUri: "https://issuer.example/jwks",
    edgeSsoIssuer: "https://bookkeeper.example/edge-sso",
    edgeSsoJwtSecret: secret,
    edgeSsoAllowedEmails: ["allowed@example.com"],
    projectsEnabled: true,
    pgHost: "localhost",
    pgDatabase: "aibookkeeper",
    pgUser: "user",
    pgPort: 5432
  };

  it("verifies a valid HS256 Edge SSO token for an allowlisted email", async () => {
    const token = await new SignJWT({
      scp: "sync.readwrite",
      email: "Allowed@Example.COM"
    })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer(edgeConfig.edgeSsoIssuer)
      .setAudience(edgeConfig.authAudience)
      .setSubject("edge-user-1")
      .setExpirationTime("60s")
      .sign(new TextEncoder().encode(secret));

    const user = await authenticate(`Bearer ${token}`, edgeConfig);
    assert.deepEqual(user, {
      issuer: edgeConfig.edgeSsoIssuer,
      subject: "edge-user-1",
      email: "allowed@example.com",
      resolveByEmail: true
    });
  });

  it("rejects an Edge SSO token whose email is not allowlisted", async () => {
    const token = await new SignJWT({
      scp: "sync.readwrite",
      email: "other@example.com"
    })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer(edgeConfig.edgeSsoIssuer)
      .setAudience(edgeConfig.authAudience)
      .setSubject("edge-user-2")
      .setExpirationTime("60s")
      .sign(new TextEncoder().encode(secret));

    await assert.rejects(() => authenticate(`Bearer ${token}`, edgeConfig), /not allowed/i);
  });
});
