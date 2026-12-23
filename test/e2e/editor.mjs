// ブラウザ上で、実際のキー操作による分数の編集を確かめる
import assert from "node:assert/strict";
import * as esbuild from "esbuild";
import { chromium } from "playwright-core";

const context = await esbuild.context({
    entryPoints: { webview: "src/webview/main.ts", dev: "dev/dev.ts" },
    outdir: "dist",
    bundle: true,
    write: false,
    logLevel: "error"
});
const { port } = await context.serve({
    servedir: ".",
    host: "127.0.0.1",
    port: 0
});
const browser = await chromium.launch({
    channel: process.env.BROWSER ?? "msedge"
});
const page = await browser.newPage();
page.setDefaultTimeout(8000);
const errors = [];
// スケッチのエラーは意図して起こすので、エディタ側のものだけを集める
page.on("pageerror", (error) => {
    if (!error.stack?.includes("sketch.js")) errors.push(error.message);
});
await page.goto(`http://127.0.0.1:${port}/dev/`);
await page.waitForSelector(".frac");
if (process.env.SHOT) {
    await page.setViewportSize({ width: 960, height: 540 });
    await page.frameLocator("#stage iframe").locator("canvas").waitFor();
    await page.waitForTimeout(500);
    await page.screenshot({ path: process.env.SHOT });
}
/** 本文を差し替え、カーソルを末尾に置く */
async function start(text) {
    await page.evaluate(
        (t) => window.postMessage({ type: "update", text: t, revision: 1 }),
        text
    );
    await page.waitForTimeout(50);
    await page
        .locator("#editor > .cm-editor > .cm-scroller > .cm-content")
        .focus();
    await page.keyboard.press("Control+End");
}
async function saved() {
    await page.waitForTimeout(220);
    return page.evaluate(() => window.saved);
}
async function check(name, before, keys, expected) {
    await start(before);
    for (const key of keys) {
        if (key.startsWith("<")) await page.keyboard.press(key.slice(1, -1));
        else await page.keyboard.type(key);
    }
    const actual = await saved();
    const ok = actual === expected;
    console.log(`${ok ? "ok  " : "FAIL"} ${name}`);
    if (!ok) {
        console.log(`     期待: ${expected}\n     実際: ${actual}`);
        process.exitCode = 1;
    }
}

if (process.env.MATH_SHOT) {
    await start(
        [
            "let d = sqrt((x2 - x1) ** 2 + (y2 - y1) ** 2);",
            "let a = (-b + sqrt(b ** 2 - 4 * a * c)) / (2 * a);",
            "let e = (1 + 1 / n) ** n + 2 ** (1 / 2) + 2 ** 3 ** 2;",
            "let g = sqrt(1 / (2 * PI)) * exp(-(x ** 2) / 2);",
            "let h = f(sqrt(x), sqrt(sqrt(y)), x ** 2);",
            "let i = sqrt(_) + x ** _ + 1 / _;"
        ].join("\n")
    );
    await page.screenshot({ path: process.env.MATH_SHOT });
}

await check("/ で分母に移る", " ", ["x = 1/3"], " x = 1 / 3");
await check(
    "右矢印で分数を出る",
    " ",
    ["1/3", "<ArrowRight>", " + x"],
    " 1 / 3 + x"
);
await check("Enterで分数を出る", " ", ["1/3", "<Enter>", ";"], " 1 / 3;");
await check("分母の足し算に括弧を補う", " ", ["1/a + b"], " 1 / (a + b)");
await check(
    "分子の足し算に括弧を補う",
    " ",
    ["a/c", "<ArrowUp>", " + b"],
    " (a + b) / c"
);
await check("左矢印で分母に戻る", " 1 / 2", ["<ArrowLeft>", "0"], " 1 / 20");
await check(
    "分母から分子に戻る",
    " 1 / 2",
    ["<ArrowLeft>", "<ArrowLeft>", "<ArrowLeft>", "0"],
    " 10 / 2"
);
await check("分母の中に分数を作る", " ", ["1/2/3"], " 1 / (2 / 3)");
await check(
    "内側から外側へ順に出る",
    " ",
    ["1/2/3", "<Enter>", " + 4", "<Enter>", " + 5"],
    " 1 / (2 / 3 + 4) + 5"
);
await check("関数の括弧を打つ", " ", ["1/sin(x"], " 1 / sin(x)");
await check(
    "閉じていない括弧でも枠を保つ",
    " ",
    ["1/(", "<Delete>", "a", "<Backspace>", "<Backspace>", "7"],
    " 1 / 7"
);
await check("// はコメントになる", " 5", ["// memo"], " 5 // memo");
await check("/* はコメントになる", " 5", ["/* memo"], " 5 /* memo");
await check("/= は代入になる", " x", ["/= 2"], " x /= 2");
await check("空の分母で消すと分子が残る", " ", ["12/", "<Backspace>"], " 12");
await check(
    "中身を消すと未入力の枠になる",
    " ",
    ["12/3", "<Backspace>"],
    " 12 / _"
);
await check("文字列の中では分数にしない", " ", ['"a/b'], ' "a/b"');
await check("行頭の // はそのまま", "a;\n", ["// a/b"], "a;\n// a/b");
await check(
    "選択範囲を分子にする",
    " a + b",
    ["<Shift+Home>", "/2"],
    " (a + b) / 2"
);
await check(
    "隣の分数を巻き込まない",
    " 1 / 2 + 3 / 4",
    ["<ArrowLeft>", "5", "<ArrowUp>", "6"],
    " 1 / 2 + 36 / 45"
);
await check(
    "元に戻す",
    " 1 / 2",
    ["<ArrowLeft>", "0", "<Control+z>"],
    " 1 / 2"
);
await check(
    "枠の中の改行を防ぐ",
    " 1 / 2",
    ["<ArrowLeft>", "<Shift+Enter>", "+3"],
    " 1 / 2+3"
);

await check(
    "閉じ括弧で分数を出る",
    " ",
    ["circle(1/2, x/3)", ";"],
    " circle(1 / 2, x / 3);"
);
await check("sqrt( で根号になる", " ", ["sqrt(x + 1) * 2"], " sqrt(x + 1) * 2");
await check("関数の引数の中の根号", " ", ["f(sqrt(x), 1)"], " f(sqrt(x), 1)");
await check("根号の中の関数", " ", ["sqrt(abs(x) + 1)"], " sqrt(abs(x) + 1)");
await check("Math.sqrt も根号になる", " ", ["Math.sqrt(2)"], " Math.sqrt(2)");
await check("空の根号を消す", " ", ["1 + sqrt(", "<Backspace>"], " 1 + ");
await check(
    "根号の中に分数を作る",
    " ",
    ["sqrt(1/2)", " + 3"],
    " sqrt(1 / 2) + 3"
);
await check(
    "** で累乗になる",
    " ",
    ["x**2", "<ArrowRight>", " + 1"],
    " x ** 2 + 1"
);
await check("^ で累乗になる", " ", ["x^2", "<Enter>", " + 1"], " x ** 2 + 1");
await check("指数の足し算に括弧を補う", " ", ["x^n+1"], " x ** (n+1)");
await check(
    "空の指数で消すと底が残る",
    " ",
    ["x^", "<Backspace>", "+1"],
    " x+1"
);
await check("^^ は普通の ^ に戻る", " a", ["^^b"], " a ^ b");
await check("**= は代入になる", " x", ["**=2"], " x **= 2");
await check(
    "分数全体を2乗する",
    " ",
    ["1/2", "<Enter>", "^2"],
    " (1 / 2) ** 2"
);
await check("負の数を2乗する", " ", ["y = -x^2"], " y = -(x ** 2)");
await check("分子に累乗を書く", " ", ["x^2", "<Enter>", "/2"], " x ** 2 / 2");
await check(
    "底を書き換える",
    " x ** 2",
    ["<ArrowLeft>", "<ArrowLeft>", "<ArrowLeft>", "1"],
    " x1 ** 2"
);
await check(
    "三平方の定理",
    " ",
    ["sqrt(a^2", "<ArrowRight>", " + b^2)", ";"],
    " sqrt(a ** 2 + b ** 2);"
);
await check(
    "内側の根号から分母へ下りる",
    " ",
    ["1/3", "<ArrowUp>", " + sqrt(2", "<ArrowDown>", "0"],
    " (1 + sqrt(2)) / 30"
);
await check("複数行コメントを邪魔しない", " ", ["/** x"], " /** x");

const lineHeight = (n) =>
    page
        .locator("#editor > .cm-editor > .cm-scroller > .cm-content > .cm-line")
        .nth(n)
        .evaluate((line) => line.getBoundingClientRect().height);
await start(
    [
        "1 / 2",
        "1 / (1 + 1 / 2)",
        "1 / (1 + 1 / (1 + 1 / (1 + 1 / (1 + 1 / 2))))"
    ].join("\n")
);
const [one, two, five] = [
    await lineHeight(0),
    await lineHeight(1),
    await lineHeight(2)
];
assert.ok(five < one + (two - one) * 4 + 1, `${one}, ${two}, ${five}`);
console.log("ok   n重分数が必要以上に高くならない");

await start(" a * b * c / d");
assert.equal(await page.locator(".times").count(), 2);
await start(" a * b");
await page.keyboard.press("Control+a");
await page.keyboard.press("Control+c");
await page.keyboard.press("End");
await page.keyboard.press("Control+v");
assert.equal(await saved(), " a * b a * b");
console.log("ok   ×の見た目でも、保存とコピーは * のまま");

await start(" 1 / 2 + 3 / 4");
await page.locator(".slot-num .cm-content").nth(1).click();
await page.keyboard.press("End");
await page.keyboard.type("0");
await page.locator(".slot-den .cm-content").nth(0).click();
await page.keyboard.press("End");
await page.keyboard.type("0");
assert.equal(await saved(), " 1 / 20 + 30 / 4");
console.log("ok   クリックで枠を行き来する");

await start(" 1 / 2 + 3");
await page.keyboard.press("Control+a");
await page.keyboard.press("Control+c");
await page.keyboard.press("End");
await page.keyboard.press("Control+v");
assert.equal(await saved(), " 1 / 2 + 3 1 / 2 + 3");
console.log("ok   コピーすると普通のコードになる");

const errorText = () => page.locator("#error").textContent();
await start("function setup() {\n  createCanvas(100, 100);\n  foo();\n}\n");
await page.waitForFunction(() => !document.querySelector("#error").hidden);
assert.match(await errorText(), /^3行目 .*foo is not defined/);
console.log("ok   エラーの行番号を示す");

await start("function setup() {\n  while (true) {\n  }\n}\n");
await page.waitForFunction(
    () => /ループ/.test(document.querySelector("#error").textContent),
    null,
    { timeout: 8000 }
);
console.log("ok   終わらないループを止める");

await start("function setup() {\n  createCanvas(100, 100);\n}\n");
await page.waitForFunction(() => document.querySelector("#error").hidden);
await page.frameLocator("#stage iframe").locator("canvas").waitFor();
console.log("ok   直すとまた動く");

assert.deepEqual(errors, []);
await browser.close();
await context.dispose();
