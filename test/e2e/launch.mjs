// 普段の設定とは切り離したVS Codeで、1つのスケッチを開く
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { _electron } from "playwright-core";

const executablePath =
    process.env.VSCODE_PATH ??
    join(process.env.LOCALAPPDATA ?? "", "Programs/Microsoft VS Code/Code.exe");

export async function openSketch(source) {
    const work = await mkdtemp(join(tmpdir(), "p5-math-"));
    const sketch = join(work, "sketch.js");
    await writeFile(sketch, source);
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
    const close = async () => {
        await app.close();
        await rm(work, { recursive: true, force: true, maxRetries: 5 }).catch(
            () => {}
        );
    };
    try {
        const page = await app.firstWindow();
        page.setDefaultTimeout(25000);
        await page.locator(".tab", { hasText: "sketch.js" }).waitFor();
        await page
            .getByRole("button", { name: "p5 Math Editorで開く" })
            .click();
        return { page, sketch, frame: await findEditor(page), close };
    } catch (error) {
        await close();
        throw error;
    }
}

/** 分数を表示している画面を探す。サンプルには分数を1つ以上入れておく */
async function findEditor(page) {
    for (let i = 0; i < 100; i++) {
        for (const frame of page.frames()) {
            const count = await frame
                .locator(".frac")
                .count()
                .catch(() => 0);
            if (count) return frame;
        }
        await page.waitForTimeout(150);
    }
    throw new Error("p5 Math Editorが開かない");
}
