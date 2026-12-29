// 普段の設定とは切り離したVS Codeを起動し、保存と元に戻す操作を確かめる
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron } from "playwright-core";

const executablePath =
    process.env.VSCODE_PATH ??
    join(process.env.LOCALAPPDATA ?? "", "Programs/Microsoft VS Code/Code.exe");
const work = await mkdtemp(join(tmpdir(), "p5-math-"));
const sketch = join(work, "sketch.js");
await writeFile(
    sketch,
    "function setup() {\r\n  createCanvas(100, 100);\r\n}\r\nlet x = 1 / 2;\r\n"
);
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
for (const key of Object.keys(env)) {
    if (key.startsWith("VSCODE_")) delete env[key];
}
const app = await _electron.launch({
    executablePath,
    env,
    args: [
        `--extensionDevelopmentPath=${resolve(".")}`,
        `--user-data-dir=${join(work, "user")}`,
        `--extensions-dir=${join(work, "extensions")}`,
        "--disable-workspace-trust",
        "--skip-welcome",
        "--skip-release-notes",
        "--disable-updates",
        sketch
    ]
});
try {
    const page = await app.firstWindow();
    page.setDefaultTimeout(25000);
    await page.locator(".tab", { hasText: "sketch.js" }).waitFor();
    await page.getByRole("button", { name: "p5 Math Editorで開く" }).click();

    let frame;
    for (let i = 0; i < 100 && !frame; i++) {
        for (const f of page.frames()) {
            if (
                await f
                    .locator(".frac")
                    .count()
                    .catch(() => 0)
            )
                frame = f;
        }
        await page.waitForTimeout(150);
    }
    assert.ok(frame, "p5 Math Editorが開かない");
    console.log("ok   ボタンからp5 Math Editorを開く");

    await frame.frameLocator("#stage iframe").locator("canvas").waitFor();
    console.log("ok   VS Codeの中でスケッチが動く");
    if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });

    const den = frame.locator(".slot-den .cm-content");
    await den.click();
    await page.keyboard.press("End");
    await page.keyboard.type(" + 3");
    await page.keyboard.press("Control+s");
    const expected = (den) =>
        `function setup() {\r\n  createCanvas(100, 100);\r\n}\r\nlet x = 1 / ${den};\r\n`;
    const waitFile = async (text) => {
        for (let i = 0; i < 40; i++) {
            if ((await readFile(sketch, "utf8")) === text) return;
            await page.waitForTimeout(100);
        }
        assert.equal(await readFile(sketch, "utf8"), text);
    };
    await waitFile(expected("(2 + 3)"));
    console.log("ok   入力直後の保存で、最後の文字まで書き込む");

    for (let i = 0; i < 6; i++) {
        await page.keyboard.press("Control+z");
        await page.waitForTimeout(150);
        if ((await den.textContent()) === "2") break;
    }
    assert.equal(await den.textContent(), "2");
    await page.keyboard.press("Control+s");
    await waitFile(expected("2"));
    console.log("ok   VS Codeの履歴で元に戻す");
} catch (error) {
    const page = await app.firstWindow();
    await page.screenshot({ path: join(tmpdir(), "p5-math-fail.png") });
    throw error;
} finally {
    await app.close();
    await rm(work, { recursive: true, force: true, maxRetries: 5 }).catch(
        () => {}
    );
}
