import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type BrowserContext, type Page } from "playwright";

export interface TabInfo {
  id: string;
  url: string;
  title: string;
}

export interface PageContent {
  url: string;
  title: string;
  /** Truncated visible text — the planner reads this, not full DOM/HTML. */
  text: string;
  consoleErrors: string[];
}

const PROFILE_DIR = join(homedir(), ".jarvis", "browser-profile");
const MAX_TEXT_CHARS = 8000;

/**
 * BrowserController (PLAN.md §4/§19). Wraps Playwright behind a stable interface —
 * the rest of Jarvis never knows or cares that it's Playwright underneath. Uses a
 * persistent profile so logins/cookies survive across sessions (§19 — multi-step
 * web workflows, authentication) instead of relaunching to a blank slate every time.
 */
export class BrowserController {
  private context: BrowserContext | undefined;
  private readonly pages = new Map<string, Page>();
  private readonly consoleErrors = new Map<string, string[]>();
  private activePageId: string | undefined;

  private async ensureContext(): Promise<BrowserContext> {
    if (this.context) return this.context;
    this.context = await chromium.launchPersistentContext(PROFILE_DIR, {
      headless: false,
      viewport: { width: 1280, height: 800 },
    });
    return this.context;
  }

  private trackPage(page: Page): string {
    const id = randomUUID();
    this.pages.set(id, page);
    this.consoleErrors.set(id, []);
    page.on("console", (message) => {
      if (message.type() === "error") {
        this.consoleErrors.get(id)?.push(message.text());
      }
    });
    page.on("close", () => {
      this.pages.delete(id);
      this.consoleErrors.delete(id);
      if (this.activePageId === id) this.activePageId = undefined;
    });
    this.activePageId = id;
    return id;
  }

  private async activePage(pageId?: string): Promise<{ id: string; page: Page }> {
    const context = await this.ensureContext();
    const targetId = pageId ?? this.activePageId;
    if (targetId) {
      const page = this.pages.get(targetId);
      if (page && !page.isClosed()) return { id: targetId, page };
    }
    const existing = context.pages();
    if (existing.length > 0 && existing[0]) {
      const id = this.trackPage(existing[0]);
      return { id, page: existing[0] };
    }
    const page = await context.newPage();
    const id = this.trackPage(page);
    return { id, page };
  }

  async newTab(): Promise<TabInfo> {
    const context = await this.ensureContext();
    const page = await context.newPage();
    const id = this.trackPage(page);
    return { id, url: page.url(), title: await page.title() };
  }

  async closeTab(pageId: string): Promise<void> {
    const page = this.pages.get(pageId);
    await page?.close();
  }

  async listTabs(): Promise<TabInfo[]> {
    const context = await this.ensureContext();
    const tabs: TabInfo[] = [];
    for (const page of context.pages()) {
      let id = [...this.pages.entries()].find(([, p]) => p === page)?.[0];
      if (!id) id = this.trackPage(page);
      tabs.push({ id, url: page.url(), title: await page.title() });
    }
    return tabs;
  }

  async navigate(url: string, pageId?: string): Promise<PageContent> {
    const { id, page } = await this.activePage(pageId);
    const target = url.includes("://") ? url : `https://${url}`;
    await page.goto(target, { waitUntil: "domcontentloaded" });
    return this.readContent(id);
  }

  async back(pageId?: string): Promise<PageContent> {
    const { id, page } = await this.activePage(pageId);
    await page.goBack({ waitUntil: "domcontentloaded" });
    return this.readContent(id);
  }

  async forward(pageId?: string): Promise<PageContent> {
    const { id, page } = await this.activePage(pageId);
    await page.goForward({ waitUntil: "domcontentloaded" });
    return this.readContent(id);
  }

  async click(selectorOrText: string, pageId?: string): Promise<void> {
    const { page } = await this.activePage(pageId);
    const locator = page.getByText(selectorOrText, { exact: false }).first();
    const target = (await locator.count()) > 0 ? locator : page.locator(selectorOrText).first();
    await target.click({ timeout: 10_000 });
  }

  async type(selector: string, text: string, pageId?: string): Promise<void> {
    const { page } = await this.activePage(pageId);
    await page.locator(selector).first().fill(text, { timeout: 10_000 });
  }

  async readContent(pageId?: string): Promise<PageContent> {
    const { id, page } = await this.activePage(pageId);
    const text = await page.evaluate(() => document.body?.innerText ?? "");
    return {
      url: page.url(),
      title: await page.title(),
      text: text.length > MAX_TEXT_CHARS ? `${text.slice(0, MAX_TEXT_CHARS)}…` : text,
      consoleErrors: this.consoleErrors.get(id) ?? [],
    };
  }

  async screenshot(pageId?: string): Promise<{ path: string; base64: string }> {
    const { page } = await this.activePage(pageId);
    const path = join(mkdtempSync(join(tmpdir(), "jarvis-browser-")), "shot.png");
    await page.screenshot({ path });
    const buffer = await readFile(path);
    return { path, base64: buffer.toString("base64") };
  }

  async close(): Promise<void> {
    await this.context?.close();
    this.context = undefined;
    this.pages.clear();
    this.consoleErrors.clear();
    this.activePageId = undefined;
  }
}
