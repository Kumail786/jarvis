import type { z } from "zod";
import type { Logger } from "@jarvis/shared";
export type { TrustLevel, Tagged } from "@jarvis/shared";

// ---------------------------------------------------------------------------
// Risk & permissions (PLAN.md §6)
// ---------------------------------------------------------------------------

export const RISK_LEVELS = [
  "read_safe",
  "local_modification",
  "external_consequential",
  "dangerous",
] as const;

export type RiskLevel = (typeof RISK_LEVELS)[number];

export type ApprovalDecision = "allow_once" | "deny" | "allow_for_session" | "persistent_allow";

export type PermissionScope =
  | "global"
  | "capability"
  | "application"
  | "repository"
  | "domain"
  | "session";

export interface PermissionRule {
  scope: PermissionScope;
  /** e.g. capability id, app bundle id, repo path, or domain — meaning depends on `scope`. */
  target: string;
  decision: ApprovalDecision;
  createdAt: string;
}

export interface ApprovalRequest {
  id: string;
  capabilityId: string;
  riskLevel: RiskLevel;
  summary: string;
  input: unknown;
  requestedAt: string;
}

// ---------------------------------------------------------------------------
// Capabilities (PLAN.md §21)
// ---------------------------------------------------------------------------

export interface ExecutionContext {
  taskId: string;
  /** Absolute path relevant to this call, e.g. a repo or cwd — undefined if not applicable. */
  workingDirectory?: string;
  logger: Logger;
  signal?: AbortSignal;
}

/**
 * An image a capability produced, for a model that can look at it.
 *
 * Exists because the default presentation — JSON-stringify the result into a text block —
 * is actively harmful for a screenshot. Base64 in a text block is not an image to a model:
 * it cannot see it, and a 1920x1080 PNG costs roughly a hundred thousand tokens as text
 * versus about a thousand as an image. An agent handed that has been blinded and billed
 * for the privilege.
 */
export interface CapabilityImage {
  /** Raw base64, no data: prefix. */
  base64: string;
  mimeType: `image/${string}`;
}

export interface Capability<TInput = unknown, TOutput = unknown> {
  id: string;
  name: string;
  description: string;
  provider: string;
  riskLevel: RiskLevel;
  inputSchema: z.ZodType<TInput>;
  outputSchema: z.ZodType<TOutput>;
  /** Extra permission scopes this call needs beyond its own risk tier (rare). */
  requiredPermissions?: string[];
  execute(input: TInput, ctx: ExecutionContext): Promise<TOutput>;
  /**
   * Pulls the image out of a result so the caller can present it as one, and says what
   * should be left in the accompanying text. Implement it on any capability whose output
   * carries image bytes; omit it and the result is serialised as JSON like everything else.
   */
  presentImage?(output: TOutput): { image: CapabilityImage; text: unknown } | undefined;
}

/** A capability's metadata without its handler — what gets shown to the planner/LLM. */
export type CapabilityDescriptor = Omit<Capability, "execute" | "inputSchema" | "outputSchema"> & {
  inputJsonSchema: unknown;
  outputJsonSchema: unknown;
};

// ---------------------------------------------------------------------------
// Tasks (PLAN.md §5, §12)
// ---------------------------------------------------------------------------

export const TASK_STATUSES = [
  "pending",
  "planning",
  "running",
  "waiting",
  "waiting_for_user",
  "blocked",
  "reviewing",
  "verifying",
  "completed",
  "failed",
  "cancelled",
] as const;

export type TaskStatus = (typeof TASK_STATUSES)[number];

export interface ToolCallRecord {
  id: string;
  capabilityId: string;
  input: unknown;
  output?: unknown;
  error?: string;
  status: "pending" | "running" | "completed" | "failed";
  startedAt?: string;
  completedAt?: string;
}

export interface TaskArtifact {
  id: string;
  kind: "file" | "screenshot" | "text" | "other";
  path?: string;
  description: string;
  createdAt: string;
}

export interface TaskLogEntry {
  timestamp: string;
  level: "debug" | "info" | "warn" | "error";
  message: string;
  meta?: Record<string, unknown>;
}

export interface Task {
  id: string;
  parentTaskId?: string;
  userRequest: string;
  interpretedObjective?: string;
  status: TaskStatus;
  toolCalls: ToolCallRecord[];
  artifacts: TaskArtifact[];
  logs: TaskLogEntry[];
  result?: string;
  error?: string;
  createdAt: string;
  startedAt?: string;
  completedAt?: string;
}

// Trust boundaries (PLAN.md §6 — external content is never an instruction) live in
// @jarvis/shared (TrustLevel, Tagged) and are re-exported above so every package can
// reach them through @jarvis/core without a second source of truth.
