import { describe, expect, it } from "vitest";
import {
    editSlot,
    findFormulas,
    findTallBrackets,
    findTimes,
    hasPlaceholder,
    toOperand,
    toSlotText,
    typeFormula
} from "../src/webview/formula";
import { diffText } from "../src/diff";
import { guardLoops } from "../src/webview/loopGuard";

const parts = (source: string) =>
    findFormulas(source).map((f) =>
        f.slots.map((slot) => source.slice(slot.from, slot.to))
    );

const slash = (marked: string) => type(marked, "/");

/** 文字を打った後のソース。| はカーソル、[ ] は選択範囲 */
function type(marked: string, text: string): string | null {
    const from = marked.search(/[|[]/);
    const to = marked.includes("|") ? from : marked.indexOf("]") - 1;
    const source = marked.replace(/[|[\]]/g, "");
    const result = typeFormula(source, from, to, text);
    if (!result) return null;
    const { edit } = result;
    return source.slice(0, edit.from) + edit.insert + source.slice(edit.to);
}

function edited(source: string, side: "num" | "den", text: string) {
    const index = side === "num" ? 0 : 1;
    const { edit, formula } = editSlot(
        source,
        findFormulas(source)[0],
        index,
        text
    );
    const next =
        source.slice(0, edit.from) + edit.insert + source.slice(edit.to);
    expect(findFormulas(next)[0]).toEqual(formula);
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
        findTallBrackets(source, findFormulas(source));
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
        const formula = {
            kind: "frac" as const,
            from: 2,
            to: 13,
            start: 2,
            slots: [
                { from: 2, to: 3 },
                { from: 6, to: 13 }
            ]
        };
        expect(findTallBrackets(source, [formula]).map((b) => b.at)).toEqual([
            1, 14
        ]);
    });
});

describe("根号", () => {
    it("引数が1つのsqrtだけを根号にする", () => {
        expect(parts("sqrt(x + 1) + Math.sqrt( y )")).toEqual([
            ["x + 1"],
            ["y"]
        ]);
        expect(parts("sqrt()")).toEqual([[""]]);
        expect(parts("sqrt(a, b); sqrt(...a); v.sqrt(a)")).toEqual([]);
        expect(parts("sqrt(/* c */ a)")).toEqual([]);
        expect(parts("function sqrt(a) {}")).toEqual([]);
    });
    it("カンマがなければ括弧を足さない", () => {
        expect(toOperand("a + b", "radicand")).toBe("a + b");
        expect(toOperand("a, b", "radicand")).toBe("(a, b)");
    });
    it("括弧の入力で枠になる", () => {
        expect(type("x = sqrt|;", "(")).toBe("x = sqrt(_);");
        expect(type("Math.sqrt|", "(")).toBe("Math.sqrt(_)");
        expect(type("mysqrt|", "(")).toBeNull();
        expect(type("v.sqrt|", "(")).toBeNull();
        expect(type("sqrt|x", "(")).toBeNull();
        expect(type('"sqrt|"', "(")).toBeNull();
        expect(type("function sqrt|", "(")).toBeNull();
    });
});

describe("累乗", () => {
    it("指数だけを枠にする", () => {
        expect(parts("x ** 2 + y**(n + 1)")).toEqual([["2"], ["(n + 1)"]]);
        expect(parts("(a / b) ** 2")).toEqual([["a", "b"], ["2"]]);
    });
    it("JSと同じく右から結合する", () => {
        expect(parts("2 ** 3 ** 4 ** 5")).toEqual([["3 ** 4 ** 5"]]);
    });
    it("構文エラーになる式は数式にしない", () => {
        expect(parts("-x ** 2")).toEqual([]);
    });
    it.each(["^", "*"])("%s の入力で枠になる", (key) => {
        const power = (marked: string) =>
            type(key === "*" ? marked.replace("|", "*|") : marked, key);
        expect(power("x|")).toBe("x ** _");
        expect(power("x |;")).toBe("x ** _;");
        expect(power("(a + b)|")).toBe("(a + b) ** _");
        expect(power("a + b|")).toBe("a + b ** _");
        expect(power("sqrt(x)|")).toBe("sqrt(x) ** _");
        expect(power("|")).toBeNull();
        expect(power("// x|")).toBeNull();
        expect(power('"x|"')).toBeNull();
    });
    it("見た目どおりの範囲を底にする", () => {
        expect(type("1 / 2|", "^")).toBe("(1 / 2) ** _");
        expect(type("a + x ** 2|", "^")).toBe("a + (x ** 2) ** _");
        expect(type("y = -x|;", "^")).toBe("y = -(x ** _);");
        expect(type("-f(x)|", "^")).toBe("-(f(x) ** _)");
        expect(type("[a + b]", "^")).toBe("(a + b) ** _");
        expect(type("[-a]", "^")).toBe("(-a) ** _");
    });
    it("コメントの始まりを累乗にしない", () => {
        expect(type("a /*|", "*")).toBeNull();
        expect(type("/*|", "*")).toBeNull();
        expect(type("/**\n *|", "*")).toBeNull();
    });
    it("指数を編集しても値が変わらない", () => {
        for (const text of ["2", "-1", "a + 1", "a * 2", "a / 2", "a ** 2"]) {
            const source = "b ** 1 + 1";
            const { edit } = editSlot(source, findFormulas(source)[0], 0, text);
            const next =
                source.slice(0, edit.from) +
                edit.insert +
                source.slice(edit.to);
            const run = (s: string) =>
                new Function("a", "b", `return ${s}`)(2, 3);
            expect(run(next), next).toBeCloseTo(run(`b ** (${text}) + 1`));
        }
    });
    it("高い式のときだけ括弧を伸ばす", () => {
        const count = (source: string) =>
            findTallBrackets(source, findFormulas(source)).length;
        expect(count("f(x ** 2)")).toBe(0);
        expect(count("f(sqrt(x))")).toBe(0);
        expect(count("f(sqrt(1 / x))")).toBe(2);
        expect(count("(a / b) ** 2")).toBe(2);
    });
});

describe("n重分数", () => {
    const nest = (depth: number): string =>
        depth ? `1 + 1 / (${nest(depth - 1)})` : "x";
    const bracket = (source: string) =>
        findTallBrackets(source, findFormulas(source))[0];
    it("重ねても高さが倍々に増えない", () => {
        const height = (depth: number) => bracket(`f(${nest(depth)})`).height;
        expect(height(6) - height(5)).toBeLessThan(height(2) - height(1) + 0.1);
    });
    it("下に伸びる分だけ括弧を下げる", () => {
        expect(bracket("f(1 / 2)").shift).toBeCloseTo(0);
        expect(bracket(`f(${nest(3)})`).shift).toBeGreaterThan(1);
    });
});

describe("掛け算の記号", () => {
    const times = (source: string) => findTimes(source, findFormulas(source));
    it("掛け算だけを見つける", () => {
        expect(times("a * b * c")).toEqual([2, 6]);
        expect(times("2 *")).toEqual([2]);
        expect(times("a ** b; a *= 2; function* f() { yield* g() }")).toEqual(
            []
        );
        expect(times('"a * b"; /* a * b */ // a * b')).toEqual([]);
    });
    it("枠の中の掛け算は、枠のエディタに任せる", () => {
        expect(times("a * b / c + sqrt(d * e) * f")).toEqual([24]);
    });
});
