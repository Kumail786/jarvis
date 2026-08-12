import { zodToJsonSchema } from "zod-to-json-schema";
import type { Capability, CapabilityDescriptor, ExecutionContext, RiskLevel } from "@jarvis/core";

export class CapabilityNotFoundError extends Error {
  constructor(readonly capabilityId: string) {
    super(`Unknown capability: ${capabilityId}`);
    this.name = "CapabilityNotFoundError";
  }
}

export class CapabilityInputError extends Error {
  constructor(
    readonly capabilityId: string,
    readonly issues: string,
  ) {
    super(`Invalid input for ${capabilityId}: ${issues}`);
    this.name = "CapabilityInputError";
  }
}

/**
 * Central capability registry (PLAN.md §21). This is how Jarvis discovers what it
 * can and cannot currently do (§49) — the Supervisor never hard-codes which provider
 * handles a request, it reasons over what's registered here.
 */
export class CapabilityRegistry {
  private readonly capabilities = new Map<string, Capability>();

  register(capability: Capability): void {
    if (this.capabilities.has(capability.id)) {
      throw new Error(`Capability already registered: ${capability.id}`);
    }
    this.capabilities.set(capability.id, capability);
  }

  registerAll(capabilities: Capability[]): void {
    for (const capability of capabilities) {
      this.register(capability);
    }
  }

  get(id: string): Capability | undefined {
    return this.capabilities.get(id);
  }

  has(id: string): boolean {
    return this.capabilities.has(id);
  }

  list(): Capability[] {
    return [...this.capabilities.values()];
  }

  listByRisk(riskLevel: RiskLevel): Capability[] {
    return this.list().filter((c) => c.riskLevel === riskLevel);
  }

  /** Metadata view suitable for handing to the LLM planner — no handlers, JSON Schema instead of zod. */
  describeAll(): CapabilityDescriptor[] {
    return this.list().map((capability) => this.describe(capability));
  }

  private describe(capability: Capability): CapabilityDescriptor {
    const { execute: _execute, inputSchema, outputSchema, ...meta } = capability;
    return {
      ...meta,
      inputJsonSchema: zodToJsonSchema(inputSchema),
      outputJsonSchema: zodToJsonSchema(outputSchema),
    };
  }

  async execute(id: string, rawInput: unknown, ctx: ExecutionContext): Promise<unknown> {
    const capability = this.capabilities.get(id);
    if (!capability) {
      throw new CapabilityNotFoundError(id);
    }
    const parsed = capability.inputSchema.safeParse(rawInput);
    if (!parsed.success) {
      throw new CapabilityInputError(id, parsed.error.message);
    }
    return capability.execute(parsed.data, ctx);
  }
}
