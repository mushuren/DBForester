import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { MongoClient, type Document } from "mongodb";
import type { Browser, Page, Locator, Response } from "playwright";
import { until } from "./harness.js";
export type TestDocument = Document & {
    _id: number;
};
export class BrowserJourney {
    password = randomBytes(18).toString("base64url");
    readerPassword = "";
    connectionName = "实际流程 · 单机";
    connectionId = "";
    replicaConnectionId = "";
    db = "journey_browser";
    coll = "documents";
    exportPath = "";
    archivePath = "";
    lastJob = "";
    pageErrors: string[] = [];
    apiErrors: {
        path: string;
        status: number;
        code: string;
    }[] = [];
    responses: Promise<void>[] = [];
    authenticated = new WeakSet<Page>();
    toolsPane: Locator;
    toolForm: Locator;
    sessionPane: Locator;
    constructor(readonly browser: Pick<Browser, 'newPage'>, public page: Page, public url: string, readonly client: MongoClient, readonly replica: MongoClient, readonly fixture: {
        folder: string;
        standalone: string;
        replica: string;
    }, readonly desktopDownload?: (action: () => Promise<unknown>, target: string) => Promise<void>) {
        page.setDefaultTimeout(20000);
        this.monitor(page);
        this.toolsPane = page.locator('[data-workspace-page="tools"]:not([hidden])');
        this.toolForm = page.getByRole("dialog", { name: "新建任务", exact: true });
        this.sessionPane = page.locator('[data-workspace-page="sessions"]:not([hidden])');
    }
    monitor(page: Page) {
        page.on("pageerror", error => this.pageErrors.push(error.message));
        page.on("response", response => {
            if (!response.url().includes("/api/"))
                return;
            const route = new URL(response.url()).pathname;
            if (response.ok() && ["/api/auth/setup", "/api/auth/login"].includes(route))
                this.authenticated.add(page);
            if (response.ok() && route === "/api/auth/logout")
                this.authenticated.delete(page);
            if (response.status() < 400)
                return;
            const unauthenticated = !this.authenticated.has(page);
            this.responses.push((async () => {
                const route = new URL(response.url()).pathname;
                const body = await response.json().catch(() => ({}));
                const code = String(body.error?.code ?? "");
                const action = response.request().postDataJSON()?.action;
                const expected = (response.status() === 401 && route === "/api/auth/me" && code === "AUTH_REQUIRED" && unauthenticated) ||
                    (response.status() === 401 && route === "/api/auth/login" && code === "LOGIN_FAILED") ||
                    (response.status() === 409 && route.endsWith("/execute") && code === "CONFIRMATION_REQUIRED") ||
                    (response.status() === 409 && route.startsWith("/api/members/") && code === "LAST_ADMIN") ||
                    (response.status() === 404 && route.includes("/contexts/") && action === "close" && code === "CONTEXT_NOT_FOUND");
                if (!expected)
                    this.apiErrors.push({ path: route, status: response.status(), code });
            })().catch(error => { this.pageErrors.push(String(error)); }));
        });
    }
    attach(page: Page, url: string) {
        this.page = page;
        this.url = url;
        page.setDefaultTimeout(20000);
        this.monitor(page);
        this.toolsPane = page.locator('[data-workspace-page="tools"]:not([hidden])');
        this.toolForm = page.getByRole("dialog", { name: "新建任务", exact: true });
        this.sessionPane = page.locator('[data-workspace-page="sessions"]:not([hidden])');
    }
    async nav(label: string, key?: string) {
        const toggle=this.page.getByRole("button",{name:"展开导航",exact:true});
        if(await toggle.isVisible())await toggle.click();
        await this.page.getByRole("menuitem", { name: label, exact: false }).click();
        if (key)
            await this.page.locator('[data-workspace-page="' + key + '"]:not([hidden])').waitFor();
    }
    async edit(label: string, value: string, container: Page | Locator = this.page) {
        if (label === "筛选条件") {
            const json = container.locator('.dq-panel:visible .dq-filter-mode').getByRole('button', { name:"JSON", exact:true });
            const active = this.page.locator('.dq-panel:visible .dq-filter-mode').getByRole('button', {name:"JSON", exact:true});
            await (await json.count() ? json : active).click();
        }
        const textarea = container.getByRole("group", { name: label, exact: true }).locator("textarea").first();
        await textarea.focus();
        await this.page.keyboard.press("ControlOrMeta+A");
        await this.page.keyboard.press("Backspace");
        await this.page.keyboard.insertText(value);
    }
    async selectResource(id: string, value: string, page = this.page) {
        await page.locator(".ant-select").filter({ has: page.locator("#" + id) }).locator(".ant-select-selector").click();
        await page.locator("#" + id).fill(value);
        // Ant Select also renders an off-screen accessibility mirror of each option.
        const options = page.locator(".ant-select-dropdown:visible .ant-select-item-option:visible");
        await options.filter({ has: page.getByText(value, { exact: true }) }).last().click();
    }
    async confirm() {
        const d = this.page.getByRole('dialog').filter({has:this.page.locator('.confirm-content')});
        await d.waitFor();
        if (await d.locator('.confirm-token').count()) await d.getByRole('textbox').fill(await d.locator('.confirm-token').innerText());
        const scope = d.getByRole("checkbox", { name: "我已确认上述删除范围及不可撤销的后果" });
        if (await scope.count()) await scope.check();
        const [response] = await Promise.all([
            this.page.waitForResponse(r => r.url().endsWith("/execute") && r.request().method() === "POST" && r.request().postDataJSON()?.confirmation?.target),
            d.locator('.ant-modal-confirm-btns button').last().click()
        ]);
        assert.equal(response.status(), 200, await response.text());
        await d.waitFor({ state: "hidden" });
    }
    async chooseTool(name: string) {
        if(!await this.toolForm.isVisible())await this.page.getByRole("button",{name:"新建任务",exact:false}).click();
        await this.toolForm.waitFor();
        await this.toolForm.locator(".field-stack > .ant-select").first().locator(".ant-select-selector").click();
        await this.page.locator(".ant-select-dropdown:not(.ant-select-dropdown-hidden):visible .ant-select-item-option-content").filter({ hasText: new RegExp("^" + name + " ·") }).click();
        await this.page.locator(".ant-select-dropdown:not(.ant-select-dropdown-hidden):visible").waitFor({state:"hidden"});
    }
    async submitTool(name: string) {
        const [response] = await Promise.all([
            this.page.waitForResponse(r => r.url().endsWith("/jobs") && r.request().method() === "POST"),
            (async () => {
                const direct = ['mongostat','mongotop','bsondump'].includes(name);
                await this.toolForm.getByRole('button',{ name:direct?'开始任务':'预览并运行', exact:true }).click();
                if(direct)return;
                const d = this.page.getByRole('dialog').filter({has:this.page.locator('.confirm-content')});
                await d.waitFor();
                if(await d.locator('.confirm-token').count())await d.locator('input').fill(this.connectionName);
                await d.locator('.ant-modal-confirm-btns button').last().click();
            })()
        ]);
        assert.equal(response.status(), 200, await response.text());
        const body = await response.json();
        this.lastJob = (body.job ?? body).id;
        await this.page.locator(".confirm-content").waitFor({state:"hidden"});
        return this.toolsPane.locator(".ant-card").filter({ has: this.page.getByText("任务详情 · " + this.lastJob, { exact: true }) });
    }
    async terminalTool(state: string) {
        const detail = this.toolsPane.locator(".ant-card").filter({ has: this.page.getByText("任务详情 · " + this.lastJob, { exact: true }) });
        await detail.locator('.ant-descriptions .ant-tag[data-state="' + state + '"]').waitFor({ timeout: 45000 });
        const row = this.toolsPane.getByRole("row").filter({ hasText: this.lastJob });
        await row.locator('.ant-tag[data-state="' + state + '"]').waitFor();
        const target = path.join(this.fixture.folder, "job-" + this.lastJob + ".json");
        await this.saveDownload(() => this.toolsPane.getByRole("button", { name: "下载 EJSON", exact: false }).click(), target);
        assert.equal(JSON.parse(fs.readFileSync(target, "utf8")).state, state, "列表、详情与下载结果必须使用同一状态");
        return detail;
    }
    async startTool(name: string) { await this.submitTool(name); return this.terminalTool("succeeded"); }
    async createContext(kind: string) {
        await this.sessionPane.locator(".control-row .ant-select-selector").first().click();
        await this.page.locator(".ant-select-dropdown:not(.ant-select-dropdown-hidden):visible").getByText(kind, { exact: true }).click();
        const [response] = await Promise.all([
            this.page.waitForResponse(r => r.url().endsWith("/contexts") && r.request().method() === "POST"),
            this.page.getByRole("button", { name: "创建上下文", exact: false }).click()
        ]);
        assert.equal(response.status(), 200, await response.text());
        const body = await response.json();
        await until(async () => await this.sessionPane.locator(".context-selector input").first().inputValue() === body.context_id);
        return body.context_id as string;
    }
    async contextAction(label: string, action: string) {
        const [response] = await Promise.all([
            this.page.waitForResponse(r => r.url().endsWith("/action") && r.request().postDataJSON()?.action === action),
            (async () => {
                await this.sessionPane.getByRole("button", { name: label, exact: false }).click();
                if (["commit", "abort"].includes(action)) {
                    const dialog = this.page.getByRole("dialog", {name: action === "commit" ? "提交事务" : "回滚事务"});
                    await dialog.getByRole("button", { name: action === "commit" ? "提交事务" : "回滚事务", exact: true }).click();
                }
            })()
        ]);
        assert.equal(response.status(), 200, await response.text());
        return response.json() as Promise<Document>;
    }
    async response(action: () => Promise<unknown>, match: (response: Response) => boolean) {
        const [response] = await Promise.all([this.page.waitForResponse(match), Promise.resolve().then(action)]);
        assert.equal(response.status(), 200, await response.text());
        return response;
    }
    async readResult(container: Locator) {
        const target = path.join(this.fixture.folder, "result-" + Date.now() + ".json");
        await this.saveDownload(() => container.getByRole("button", { name: "下载 EJSON", exact: false }).click(), target);
        return JSON.parse(fs.readFileSync(target, "utf8")) as Document;
    }
    async switchConnection(name: string) {
        await this.page.locator(".connection-selector .ant-select-selector").click();
        await this.page.locator(".ant-select-dropdown:not(.ant-select-dropdown-hidden):visible").getByText(name, { exact: true }).click();
        await this.page.waitForFunction(expected => document.querySelector(".workspace-title")?.textContent === expected, name);
        this.connectionName = name;
    }
    async saveDownload(action: () => Promise<unknown>, target: string) {
        if (this.desktopDownload) return this.desktopDownload(action, target);
        const [download] = await Promise.all([this.page.waitForEvent('download'), action()]);
        await download.saveAs(target);
    }
    async login(page: Page, username: string, password: string) {
        await page.goto(this.url);
        await page.getByLabel("用户名", { exact: true }).fill(username);
        await page.getByLabel("密码", { exact: true }).fill(password);
        await page.getByRole("button", { name: /登\s*录$/ }).click();
    }
}
