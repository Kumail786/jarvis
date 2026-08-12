export const MEMORY_TYPES = [
  "preference",
  "person",
  "application",
  "repository",
  "website",
  "account",
  "workspace",
  "device",
  "environment",
  "procedure",
  "task",
  "decision",
  "activity",
  "file",
  "habit",
  "terminology",
  "episode",
] as const;

export type MemoryType = (typeof MEMORY_TYPES)[number];

export interface MemoryRecord {
  id: string;
  type: MemoryType;
  content: string;
  source: string;
  confidence: number;
  createdAt: string;
  updatedAt: string;
  lastUsedAt?: string;
  associations: string[];
}
