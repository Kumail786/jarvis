import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SkillRegistry } from "./registry.js";

describe("SkillRegistry", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "jarvis-skills-test-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("starts empty in a fresh directory", () => {
    const registry = new SkillRegistry(dir);
    expect(registry.list()).toEqual([]);
  });

  it("create() persists a skill to a slugified JSON file and returns it", () => {
    const registry = new SkillRegistry(dir);
    const skill = registry.create({
      name: "Deploy Staging",
      description: "Deploys the app to staging",
      triggerExamples: ["deploy staging"],
      steps: ["run the deploy script"],
    });
    expect(skill.createdAt).toBeDefined();
    expect(registry.get("Deploy Staging")).toEqual(skill);

    const files = readdirSync(dir);
    expect(files).toContain("deploy-staging.json");
  });

  it("a new SkillRegistry instance loads skills persisted by a previous one", () => {
    const first = new SkillRegistry(dir);
    first.create({
      name: "Check Calculator",
      description: "Opens calculator",
      triggerExamples: ["check calculator"],
      steps: ["launch calculator"],
    });

    const second = new SkillRegistry(dir);
    expect(second.list()).toHaveLength(1);
    expect(second.get("Check Calculator")?.description).toBe("Opens calculator");
  });

  it("reload() picks up a skill file added externally on disk", () => {
    const registry = new SkillRegistry(dir);
    expect(registry.list()).toHaveLength(0);

    writeFileSync(
      join(dir, "manual-skill.json"),
      JSON.stringify({
        name: "Manual Skill",
        description: "added by hand",
        triggerExamples: ["manual"],
        steps: ["do the thing"],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      }),
    );

    registry.reload();
    expect(registry.get("Manual Skill")).toBeDefined();
  });

  it("skips malformed skill files instead of crashing", () => {
    writeFileSync(join(dir, "broken.json"), "{ not valid json");
    expect(() => new SkillRegistry(dir)).not.toThrow();
    const registry = new SkillRegistry(dir);
    expect(registry.list()).toEqual([]);
  });

  it("delete() removes a skill from the registry and disk", () => {
    const registry = new SkillRegistry(dir);
    registry.create({
      name: "Temp Skill",
      description: "temporary",
      triggerExamples: ["temp"],
      steps: ["noop"],
    });
    expect(registry.delete("Temp Skill")).toBe(true);
    expect(registry.get("Temp Skill")).toBeUndefined();
    expect(readdirSync(dir)).not.toContain("temp-skill.json");
  });

  it("delete() returns false for an unknown skill name", () => {
    const registry = new SkillRegistry(dir);
    expect(registry.delete("nope")).toBe(false);
  });
});
