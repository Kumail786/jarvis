export interface SkillParameter {
  name: string;
  description: string;
  required?: boolean;
}

export interface Skill {
  name: string;
  description: string;
  triggerExamples: string[];
  steps: string[];
  parameters?: SkillParameter[];
  verification?: string;
  createdAt: string;
  updatedAt: string;
}
