import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const workflow=readFileSync(new URL("../.github/workflows/self-hosted-setup.yml",import.meta.url),"utf8");
const provision=readFileSync(new URL("../scripts/bootstrap-initial-admin.mjs",import.meta.url),"utf8");

describe("staff authentication setup",()=>{
 it("passes the optional initial administrator password only from a repository secret",()=>{
  expect(workflow).toContain("HC_INITIAL_ADMIN_PASSWORD: ${{ secrets.HC_INITIAL_ADMIN_PASSWORD }}");
  expect(workflow).toContain("run: npm run setup:admin");
  expect(provision).toContain("process.env.HC_INITIAL_ADMIN_PASSWORD");
  expect(provision).toContain("crypto.pbkdf2Sync");
  expect(provision).toContain("support_staff_credentials");
 });
 it("installs an optional HTTPS SSO bridge URL without making it mandatory",()=>{
  expect(workflow).toContain("HC_STAFF_SSO_LOGIN_URL: ${{ vars.HC_STAFF_SSO_LOGIN_URL }}");
  expect(workflow).toContain('if [ -n "${HC_STAFF_SSO_LOGIN_URL:-}" ]');
  expect(workflow).toContain("STAFF_SSO_LOGIN_URL");
  expect(workflow).not.toContain("HC_STAFF_SSO_LOGIN_URL HC_INITIAL_ADMIN_PASSWORD");
 });
});
