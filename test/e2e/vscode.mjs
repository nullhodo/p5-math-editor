// 普段の設定とは切り離したVS Codeを起動し、保存と元に戻す操作を確かめる
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openSketch } from "./launch.mjs";

const { page, sketch, frame, close } = await openSketch(
    "function setup() {\r\n  createCanvas(100, 100);\r\n}\r\nlet x = 1 / 2;\r\n"
);
console.log("ok   ボタンからp5 Math Editorを開く");
try {
    await frame.frameLocator("#stage iframe").locator("canvas").waitFor();
    console.log("ok   VS Codeの中でスケッチが動く");
    if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });

    const den = frame.locator(".slot-den .cm-content");
    // 起動直後はVS Codeがフォーカスを移すことがあるので、入るまで繰り返す
    for (let i = 0; i < 20; i++) {
        await den.click();
        await page.waitForTimeout(200);
        if (
            await den.evaluate(
                (el) => el.matches(":focus") && document.hasFocus()
            )
        )
            break;
    }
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
    await page.screenshot({ path: join(tmpdir(), "p5-math-fail.png") });
    throw error;
} finally {
    await close();
}
