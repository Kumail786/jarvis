import { describe, expect, it } from "vitest";
import { AGENT_ROLES, AGENT_ROLE_IDS, isCapabilityAllowedForRole } from "./roles.js";

describe("AGENT_ROLES", () => {
  it("defines every role listed in AGENT_ROLE_IDS", () => {
    for (const id of AGENT_ROLE_IDS) {
      expect(AGENT_ROLES[id]).toBeDefined();
      expect(AGENT_ROLES[id].id).toBe(id);
    }
  });
});

describe("isCapabilityAllowedForRole", () => {
  it("general_worker (empty prefix list) can use any capability", () => {
    const role = AGENT_ROLES.general_worker;
    expect(isCapabilityAllowedForRole(role, "mac.app.launch")).toBe(true);
    expect(isCapabilityAllowedForRole(role, "anything.at.all")).toBe(true);
  });

  it("developer is restricted to claude/filesystem/shell prefixes", () => {
    const role = AGENT_ROLES.developer;
    expect(isCapabilityAllowedForRole(role, "claude.run_task")).toBe(true);
    expect(isCapabilityAllowedForRole(role, "filesystem.read")).toBe(true);
    expect(isCapabilityAllowedForRole(role, "shell.execute")).toBe(true);
    expect(isCapabilityAllowedForRole(role, "mac.app.launch")).toBe(false);
    expect(isCapabilityAllowedForRole(role, "browser.navigate")).toBe(false);
  });

  it("browser_operator is restricted to browser.* only", () => {
    const role = AGENT_ROLES.browser_operator;
    expect(isCapabilityAllowedForRole(role, "browser.click")).toBe(true);
    expect(isCapabilityAllowedForRole(role, "mac.app.launch")).toBe(false);
    expect(isCapabilityAllowedForRole(role, "claude.run_task")).toBe(false);
  });

  it("mac_operator is restricted to mac.* and filesystem.*", () => {
    const role = AGENT_ROLES.mac_operator;
    expect(isCapabilityAllowedForRole(role, "mac.window.focus")).toBe(true);
    expect(isCapabilityAllowedForRole(role, "filesystem.list")).toBe(true);
    expect(isCapabilityAllowedForRole(role, "browser.navigate")).toBe(false);
  });

  it("system_agent is restricted to process/system/shell prefixes", () => {
    const role = AGENT_ROLES.system_agent;
    expect(isCapabilityAllowedForRole(role, "process.list")).toBe(true);
    expect(isCapabilityAllowedForRole(role, "system.info")).toBe(true);
    expect(isCapabilityAllowedForRole(role, "shell.execute")).toBe(true);
    expect(isCapabilityAllowedForRole(role, "mac.app.launch")).toBe(false);
  });

  it("researcher's filesystem access is read-only, not filesystem.write", () => {
    const role = AGENT_ROLES.researcher;
    expect(isCapabilityAllowedForRole(role, "filesystem.read")).toBe(true);
    expect(isCapabilityAllowedForRole(role, "filesystem.list")).toBe(true);
    expect(isCapabilityAllowedForRole(role, "filesystem.search")).toBe(true);
    expect(isCapabilityAllowedForRole(role, "filesystem.write")).toBe(false);
    expect(isCapabilityAllowedForRole(role, "filesystem.delete_permanently")).toBe(false);
  });

  it("qa is restricted to browser/shell/process, not filesystem writes", () => {
    const role = AGENT_ROLES.qa;
    expect(isCapabilityAllowedForRole(role, "browser.click")).toBe(true);
    expect(isCapabilityAllowedForRole(role, "process.list")).toBe(true);
    expect(isCapabilityAllowedForRole(role, "filesystem.write")).toBe(false);
  });

  it("reviewer cannot use mac.* or browser.* capabilities", () => {
    const role = AGENT_ROLES.reviewer;
    expect(isCapabilityAllowedForRole(role, "claude.run_task")).toBe(true);
    expect(isCapabilityAllowedForRole(role, "mac.app.launch")).toBe(false);
    expect(isCapabilityAllowedForRole(role, "browser.navigate")).toBe(false);
  });
});
