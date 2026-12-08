import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const workflow=readFileSync(new URL("../.github/workflows/deploy-production.yml",import.meta.url),"utf8");
const runner=readFileSync(new URL("../scripts/apply-self-hosted-migrations.mjs",import.meta.url),"utf8");

describe("production D1 migration deployment",()=>{
 it("applies the additive D1 migration registry before deploying Worker code",()=>{
  const migrationStep=workflow.indexOf("Apply additive production D1 migrations");
  const deployStep=workflow.indexOf("Deploy live production Worker");
  expect(migrationStep).toBeGreaterThan(-1);
  expect(deployStep).toBeGreaterThan(migrationStep);
  expect(workflow.slice(migrationStep,deployStep)).toContain("npm run setup:migrate");
 });
 it("resolves the production D1 binding from wrangler.toml when setup metadata is absent",()=>{
  expect(runner).toContain('fs.existsSync(setupFile)');
  expect(runner).toContain('fs.readFileSync("wrangler.toml", "utf8")');
  expect(runner).toContain("database_id");
  expect(runner).toContain("database_name");
 });
});
