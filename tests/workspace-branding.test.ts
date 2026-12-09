import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import { describe, expect, it } from "vitest";

const customerShell = readFileSync(new URL("../public/assets/shared/customer-shell.js", import.meta.url), "utf8");
const staffShell = readFileSync(new URL("../public/assets/shared/workspace-shell.js", import.meta.url), "utf8");
const customerCss = readFileSync(new URL("../public/assets/shared/customer-shell.css", import.meta.url), "utf8");
const staffCss = readFileSync(new URL("../public/assets/shared/workspace-shell.css", import.meta.url), "utf8");
const customerHome = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const agentPage = readFileSync(new URL("../public/agent.html", import.meta.url), "utf8");

describe("workspace identity surfaces", () => {
  it("loads the same public workspace identity in customer and agent shell scripts", () => {
    expect(customerShell).toContain('fetch("/v1/public/workspace-profile"');
    expect(staffShell).toContain('fetch("/v1/public/workspace-profile"');
    expect(customerHome).toContain('/assets/shared/customer-shell.js');
    expect(agentPage).toContain('/assets/shared/workspace-shell.js');
  });

  it("updates customer and agent names without replacing their workspace navigation or page controls", () => {
    expect(customerShell).toContain('header .brand,header .kb-brand');
    expect(staffShell).toContain('header.app-header .brand');
    expect(customerShell).toContain('brand.setAttribute("aria-label",name+" support home")');
    expect(staffShell).toContain('brand.setAttribute("aria-label",name+" agent workspace")');
    expect(customerShell).toContain('document.title.replaceAll("HelpCenter",name)');
    expect(staffShell).toContain('document.title.replaceAll("HelpCenter",name)');
  });

  it("renders email and website contacts through safe DOM APIs and HTTPS validation", () => {
    for (const source of [customerShell, staffShell]) {
      expect(source).toContain('link.href="mailto:"+email');
      expect(source).toContain('parsed.protocol==="https:"&&!parsed.username&&!parsed.password');
      expect(source).toContain('link.rel="noopener noreferrer"');
      expect(source).not.toContain("innerHTML");
    }
  });

  it("keeps profile contact footers responsive in both workspaces", () => {
    expect(customerCss).toContain(".workspace-profile-footer");
    expect(customerCss).toContain("@media(max-width:600px)");
    expect(staffCss).toContain("body.app-staff .workspace-profile-footer");
    expect(staffCss).toContain("@media(max-width:640px)");
  });

  it("keeps both shared browser shell scripts syntactically valid", () => {
    expect(() => new Script(customerShell)).not.toThrow();
    expect(() => new Script(staffShell)).not.toThrow();
  });
});
