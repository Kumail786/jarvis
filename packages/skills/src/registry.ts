import { existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Skill, SkillParameter } from "./types.js";

function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .trim()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/(^-|-$)/g, "") || "skill"
  );
}

export interface CreateSkillInput {
  name: string;
  description: string;
  triggerExamples: string[];
  steps: string[];
  parameters?: SkillParameter[];
  verification?: string;
}

/**
 * Skills/procedures system (PLAN.md §30-31). Skills are data (JSON files), never
 * code — teaching Jarvis a new skill can never grant it a new capability or bypass
 * the permission gateway, since skill.run just re-runs a normal scoped Worker over
 * the same gated CapabilityRegistry.
 */
export class SkillRegistry {
  private readonly skills = new Map<string, Skill>();

  constructor(private readonly skillsDir: string) {
    mkdirSync(skillsDir, { recursive: true });
    this.reload();
  }

  reload(): void {
    this.skills.clear();
    const files = existsSync(this.skillsDir) ? readdirSync(this.skillsDir).filter((f) => f.endsWith(".json")) : [];
    for (const file of files) {
      try {
        const skill = JSON.parse(readFileSync(join(this.skillsDir, file), "utf8")) as Skill;
        this.skills.set(skill.name, skill);
      } catch {
        // skip malformed skill files rather than crashing startup
      }
    }
  }

  list(): Skill[] {
    return [...this.skills.values()];
  }

  get(name: string): Skill | undefined {
    return this.skills.get(name);
  }

  create(input: CreateSkillInput): Skill {
    const now = new Date().toISOString();
    const skill: Skill = { ...input, createdAt: now, updatedAt: now };
    this.skills.set(skill.name, skill);
    writeFileSync(join(this.skillsDir, `${slugify(skill.name)}.json`), JSON.stringify(skill, null, 2), "utf8");
    return skill;
  }

  delete(name: string): boolean {
    if (!this.skills.has(name)) return false;
    this.skills.delete(name);
    const path = join(this.skillsDir, `${slugify(name)}.json`);
    if (existsSync(path)) unlinkSync(path);
    return true;
  }
}
