import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { z } from "zod";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import type { Capability } from "@jarvis/core";
import type { EventBus } from "@jarvis/events";

export interface MCPServerConfig {
  name: string;
  command: string;
  args?: string[];
  env?: Record<string, string>;
  /** Trusted servers' tools default to read_safe; everything else defaults to external_consequential (PLAN.md §22). */
  trusted?: boolean;
}

interface MCPConfigFile {
  servers: MCPServerConfig[];
}

export type MCPServerStatus = "pending" | "connected" | "failed";

interface ConnectedServer {
  config: MCPServerConfig;
  client?: Client;
  status: MCPServerStatus;
  error?: string;
  tools: Tool[];
}

export interface MCPServerSummary {
  name: string;
  status: MCPServerStatus;
  error?: string;
  toolCount: number;
}

/**
 * MCP Registry (PLAN.md §20). Installing/configuring an MCP server should expand
 * Jarvis's capabilities without any core orchestration changes — this class is the
 * only place that knows MCP exists; everything downstream just sees Capabilities.
 */
export class MCPRegistry {
  private readonly servers = new Map<string, ConnectedServer>();

  constructor(private readonly events: EventBus) {}

  private async loadConfig(configPath: string): Promise<MCPServerConfig[]> {
    if (!existsSync(configPath)) return [];
    const raw = await readFile(configPath, "utf8");
    const parsed = JSON.parse(raw) as MCPConfigFile;
    return parsed.servers ?? [];
  }

  async connectAll(configPath: string): Promise<void> {
    const configs = await this.loadConfig(configPath);
    await Promise.all(configs.map((config) => this.connect(config)));
  }

  async connect(config: MCPServerConfig): Promise<void> {
    const entry: ConnectedServer = { config, status: "pending", tools: [] };
    this.servers.set(config.name, entry);
    try {
      const transport = new StdioClientTransport({
        command: config.command,
        args: config.args ?? [],
        env: config.env,
      });
      const client = new Client({ name: "jarvis", version: "0.1.0" }, { capabilities: {} });
      await client.connect(transport);
      const { tools } = await client.listTools();
      entry.client = client;
      entry.tools = tools;
      entry.status = "connected";
      this.events.emit("integration.connected", { name: config.name });
    } catch (error) {
      entry.status = "failed";
      entry.error = error instanceof Error ? error.message : String(error);
      this.events.emit("integration.failed", { name: config.name, error: entry.error });
    }
  }

  listServers(): MCPServerSummary[] {
    return [...this.servers.values()].map((s) => ({
      name: s.config.name,
      status: s.status,
      ...(s.error ? { error: s.error } : {}),
      toolCount: s.tools.length,
    }));
  }

  /** Every connected server's tools, exposed as ordinary Capabilities. */
  getCapabilities(): Capability[] {
    const capabilities: Capability[] = [];
    for (const server of this.servers.values()) {
      if (server.status !== "connected" || !server.client) continue;
      const client = server.client;
      for (const tool of server.tools) {
        capabilities.push({
          id: `mcp.${server.config.name}.${tool.name}`,
          name: tool.name,
          description: `[MCP:${server.config.name}] ${tool.description ?? "no description"} — parameters: ${JSON.stringify(tool.inputSchema)}`,
          provider: `mcp:${server.config.name}`,
          riskLevel: server.config.trusted ? "read_safe" : "external_consequential",
          // MCP tool schemas arrive as raw JSON Schema, not zod — the real schema is
          // embedded in the description above for the planner; we pass calls through
          // unvalidated here and let the MCP server enforce its own contract.
          inputSchema: z.unknown(),
          outputSchema: z.unknown(),
          execute: async (input) => client.callTool({ name: tool.name, arguments: input as Record<string, unknown> }),
        });
      }
    }
    return capabilities;
  }

  async disconnectAll(): Promise<void> {
    await Promise.all([...this.servers.values()].map((s) => s.client?.close()));
  }
}
