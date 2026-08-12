import { z } from "zod";
import type { Capability } from "@jarvis/core";
import { BrowserController } from "./controller.js";

function capability<TInput, TOutput>(def: Capability<TInput, TOutput>): Capability<TInput, TOutput> {
  return def;
}

export function createBrowserCapabilities(controller: BrowserController): Capability[] {
  return [
    capability({
      id: "browser.navigate",
      name: "Navigate browser",
      description: "Opens a URL in the browser and returns the resulting page's visible text.",
      provider: "playwright",
      riskLevel: "read_safe",
      inputSchema: z.object({ url: z.string(), pageId: z.string().optional() }),
      outputSchema: z.unknown(),
      execute: ({ url, pageId }) => controller.navigate(url, pageId),
    }),
    capability({
      id: "browser.back",
      name: "Browser back",
      description: "Navigates the browser back one page in history.",
      provider: "playwright",
      riskLevel: "read_safe",
      inputSchema: z.object({ pageId: z.string().optional() }),
      outputSchema: z.unknown(),
      execute: ({ pageId }) => controller.back(pageId),
    }),
    capability({
      id: "browser.forward",
      name: "Browser forward",
      description: "Navigates the browser forward one page in history.",
      provider: "playwright",
      riskLevel: "read_safe",
      inputSchema: z.object({ pageId: z.string().optional() }),
      outputSchema: z.unknown(),
      execute: ({ pageId }) => controller.forward(pageId),
    }),
    capability({
      id: "browser.read_content",
      name: "Read page content",
      description: "Returns the current page's URL, title, visible text, and console errors.",
      provider: "playwright",
      riskLevel: "read_safe",
      inputSchema: z.object({ pageId: z.string().optional() }),
      outputSchema: z.unknown(),
      execute: ({ pageId }) => controller.readContent(pageId),
    }),
    capability({
      id: "browser.click",
      name: "Click in browser",
      description: "Clicks an element matched by visible text or a CSS selector.",
      provider: "playwright",
      riskLevel: "local_modification",
      inputSchema: z.object({ target: z.string(), pageId: z.string().optional() }),
      outputSchema: z.unknown(),
      execute: ({ target, pageId }) => controller.click(target, pageId),
    }),
    capability({
      id: "browser.type",
      name: "Type in browser field",
      description: "Types text into a form field matched by a CSS selector.",
      provider: "playwright",
      riskLevel: "local_modification",
      inputSchema: z.object({ selector: z.string(), text: z.string(), pageId: z.string().optional() }),
      outputSchema: z.unknown(),
      execute: ({ selector, text, pageId }) => controller.type(selector, text, pageId),
    }),
    capability({
      id: "browser.screenshot",
      name: "Screenshot browser page",
      description: "Captures a screenshot of the current browser page.",
      provider: "playwright",
      riskLevel: "read_safe",
      inputSchema: z.object({ pageId: z.string().optional() }),
      outputSchema: z.unknown(),
      execute: ({ pageId }) => controller.screenshot(pageId),
    }),
    capability({
      id: "browser.new_tab",
      name: "Open new tab",
      description: "Opens a new browser tab.",
      provider: "playwright",
      riskLevel: "local_modification",
      inputSchema: z.object({}),
      outputSchema: z.unknown(),
      execute: () => controller.newTab(),
    }),
    capability({
      id: "browser.close_tab",
      name: "Close tab",
      description: "Closes a browser tab by id.",
      provider: "playwright",
      riskLevel: "local_modification",
      inputSchema: z.object({ pageId: z.string() }),
      outputSchema: z.unknown(),
      execute: ({ pageId }) => controller.closeTab(pageId),
    }),
    capability({
      id: "browser.list_tabs",
      name: "List tabs",
      description: "Lists open browser tabs with their URLs and titles.",
      provider: "playwright",
      riskLevel: "read_safe",
      inputSchema: z.object({}),
      outputSchema: z.array(z.unknown()),
      execute: () => controller.listTabs(),
    }),
  ];
}
