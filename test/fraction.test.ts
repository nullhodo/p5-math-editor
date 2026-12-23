import { describe, expect, it } from "vitest";
import {
    editSlot,
    findFractions,
    findTallBrackets,
    hasPlaceholder,
    slashToFraction,
    toOperand,
    toSlotText
} from "../src/webview/fraction";
import { diffText } from "../src/diff";
import { guardLoops } from "../src/webview/loopGuard";

const parts = (source: string) =>
    findFractions(source).map((f) => [
        source.slice(f.num.from, f.num.to),
        source.slice(f.den.from, f.den.to)
    ]);

/** 「/」を打った後のソース。| はカーソル、[ ] は選択範囲 */
function slash(marked: string): string | null {
    const from = marked.search(/[|[]/);
    const to = marked.includes("|") ? from : marked.indexOf("]") - 1;
    const source = marked.replace(/[|[\]]/g, "");
    const result = slashToFraction(source, from, to);
    if (!result) return null;
    const { edit } = result;
    return source.slice(0, edit.from) + edit.insert + source.slice(edit.to);
}

function edited(source: string, side: "num" | "den", text: string) {
    const { edit, fraction } = editSlot(
        source,
        findFractions(source)[0],
        side,
        text
    );
    const next =
        source.slice(0, edit.from) + edit.insert + source.slice(edit.to);
    expect(findFractions(next)[0]).toEqual(fraction);
    return next;
}

describe("割り算の検出", () => {
    it("JSの優先順位どおりに分子と分母を分ける", () => {
        expect(parts("a + b / c * d")).toEqual([["b", "c"]]);
        expect(parts("(a + b) / c")).toEqual([["(a + b)", "c"]]);
        expect(parts("a / b / c")).toEqual([["a / b", "c"]]);
        expect(parts("circle(width / 2, height / 2, 10);")).toEqual([
            ["width", "2"],
            ["height", "2"]
        ]);
    });
    it("割り算ではない / を無視する", () => {
        expect(parts('"a / b"; // a / b\n/a/.test(x); x /= 2;')).toEqual([]);
        expect(parts("a /* c */ / b")).toEqual([]);
        expect(parts("a /\n b")).toEqual([]);
    });
});

describe("括弧の補完", () => {
    it("必要なときだけ括弧を付ける", () => {
        expect(toOperand("a + b", "num")).toBe("(a + b)");
        expect(toOperand("a * b", "num")).toBe("a * b");
        expect(toOperand("a * b", "den")).toBe("(a * b)");
        expect(toOperand("a / b", "den")).toBe("(a / b)");
        expect(toOperand("sin(x)", "den")).toBe("sin(x)");
        expect(toOperand("a ? b : c", "num")).toBe("(a ? b : c)");
        expect(toOperand("a // b", "num")).toBe("a");
        expect(toOperand(" ", "num")).toBe("_");
    });
    it("枠の中では外側の括弧を見せない", () => {
        expect(toSlotText("(a + b)")).toBe("a + b");
        expect(toSlotText("(a) * (b)")).toBe("(a) * (b)");
        expect(toSlotText("_")).toBe("");
    });
    it("編集しても式の値が変わらない", () => {
        const env = { a: 7, b: 3, c: 5 };
        const run = (s: string) =>
            new Function(...Object.keys(env), `return ${s}`)(
                ...Object.values(env)
            );
        const slots = ["a", "a + b", "a - b", "a * b", "a / b", "a % b", "-a"];
        for (const num of slots) {
            for (const den of slots) {
                const source = edited(
                    edited("c -1 / 2", "num", num),
                    "den",
                    den
                );
                expect(run(source), source).toBeCloseTo(
                    5 - run(`(${num}) / (${den})`)
                );
            }
        }
    });
});

describe("/ の入力", () => {
    it("直前の項を分子にする", () => {
        expect(slash("let x = 1|;")).toBe("let x = 1 / _;");
        expect(slash("circle(width|, 2)")).toBe("circle(width / _, 2)");
        expect(slash("a |")).toBe("a / _");
        expect(slash("x = [a + b];")).toBe("x = (a + b) / _;");
    });
    it("割り算にならない場所では何もしない", () => {
        expect(slash("|")).toBeNull();
        expect(slash("a;\n|")).toBeNull();
        expect(slash("circle(1); |")).toBeNull();
        expect(slash('"a|"')).toBeNull();
        expect(slash("// a|")).toBeNull();
        expect(slash("a|b")).toBeNull();
        expect(slash("/|")).toBeNull();
    });
    it("未入力の枠を見つける", () => {
        expect(hasPlaceholder("f(1 / (2 / _))")).toBe(true);
        expect(hasPlaceholder("_ + 1 / 2")).toBe(false);
    });
});

describe("差分", () => {
    it.each([
        ["abc", "abXc"],
        ["aaa", "aa"],
        ["", "x"],
        ["x", ""],
        ["abab", "ab"]
    ])("%s を %s に変える", (before, after) => {
        const c = diffText(before, after)!;
        expect(before.slice(0, c.from) + c.insert + before.slice(c.to)).toBe(
            after
        );
    });
});

describe("ループの監視", () => {
    it.each([
        ["while(a)b()", "while(__loop()&&(a))b()"],
        ["do {x()} while(a)", "do {x()} while(__loop()&&(a))"],
        ["for(;;){}", "for(;__loop();){}"],
        ["for(let i=0;i<3;i++){}", "for(let i=0;__loop()&&(i<3);i++){}"],
        ["for(const a of b){}", "for(const a of b){}"]
    ])("%s", (before, after) => {
        expect(guardLoops(before)).toBe(after);
    });
    it("入れ子でも動く", () => {
        const code = guardLoops(
            "let n=0;for(let i=0;i<3;i++){for(let j=0;j<2;j++){n++}} return n"
        );
        expect(new Function("__loop", code)(() => true)).toBe(6);
    });
});

describe("括弧の高さ", () => {
    const tall = (source: string) =>
        findTallBrackets(source, findFractions(source));
    it("分数を含む括弧だけを伸ばす", () => {
        expect(tall("f(a) + g(1 / 2)").map((b) => b.at)).toEqual([8, 14]);
        expect(tall("[1 / 2]").map((b) => b.at)).toEqual([0, 6]);
        expect(tall("f(\n1 / 2\n)")).toEqual([]);
        // 分数の外側の括弧は枠になって見えないので対象外
        expect(tall("(a + b) / 2")).toEqual([]);
    });
    it("入れ子の分数ほど高くする", () => {
        const height = (source: string) => tall(source)[0].height;
        expect(height("f(1 / (2 / 3))")).toBeGreaterThan(height("f(1 / 2)"));
    });
    it("枠の中が入力途中でも保つ", () => {
        const source = "f(1 / (sin()) )";
        const fraction = {
            from: 2,
            to: 13,
            num: { from: 2, to: 3 },
            den: { from: 6, to: 13 }
        };
        expect(findTallBrackets(source, [fraction]).map((b) => b.at)).toEqual([
            1, 14
        ]);
    });
});
