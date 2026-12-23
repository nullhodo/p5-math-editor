import type { SyntaxNode } from "@lezer/common";
import { parser } from "@lezer/javascript";

/** 未入力の枠を表す識別子。構文として正しいので、入力途中でも解析が崩れない */
export const PLACEHOLDER = "_";

export type Kind = "frac" | "sqrt" | "pow";
export type Role = "num" | "den" | "radicand" | "exp";
export const ROLES: Record<Kind, readonly Role[]> = {
    frac: ["num", "den"],
    sqrt: ["radicand"],
    pow: ["exp"]
};

export interface Range {
    from: number;
    to: number;
}
/**
 * 数式として表示するソース上の範囲。slotsの並びはROLESに対応する。
 * 累乗の底は普通のコードのまま見せるので、範囲は「** 指数」の部分だけになる
 */
export interface Formula extends Range {
    kind: Kind;
    slots: Range[];
    /** 式全体の始まり。累乗では底の始まり */
    start: number;
}

const rangeOf = ({ from, to }: Range): Range => ({ from, to });

/** 一番外側の数式だけを返す。内側の数式は枠の中のエディタが担当する */
export function findFormulas(source: string): Formula[] {
    const found: Formula[] = [];
    parser.parse(source).iterate({
        enter(ref) {
            if (found.some((f) => f.from <= ref.from && ref.to <= f.to)) {
                return false;
            }
            const formula = readFormula(ref.node, source);
            if (!formula) return;
            // a ** b ** c の内側の累乗は、外側の指数にすでに含まれている
            if (
                formula.kind === "pow" &&
                found.some((f) => f.from === formula.from)
            ) {
                return;
            }
            found.push(formula);
            // 累乗の底には、別の数式が含まれることがある
            return formula.kind === "pow";
        }
    });
    return found.sort((a, b) => a.from - b.from);
}

function readFormula(node: SyntaxNode, source: string): Formula | null {
    let formula: Formula | null = null;
    if (node.name === "CallExpression") formula = readRoot(node, source);
    if (node.name === "BinaryExpression") {
        const symbol = operatorOf(node, source);
        if (symbol === "/") formula = readFraction(node, source);
        if (symbol === "**") formula = readPower(node, source);
    }
    // 複数行の式は、元の書き方を尊重してそのまま見せる
    if (!formula) return null;
    const text = source.slice(formula.from, formula.to);
    return text.includes("\n") ? null : formula;
}

function operatorOf(node: SyntaxNode, source: string): string {
    const op = node.firstChild?.nextSibling;
    return op?.name === "ArithOp" ? source.slice(op.from, op.to) : "";
}

/** 演算子の左右の式。間にコメントがあるときや、式が欠けているときは null */
function operandsOf(node: SyntaxNode, source: string) {
    const left = node.firstChild;
    const op = left?.nextSibling;
    const right = node.lastChild;
    if (!left || !op || !right) return null;
    if (left.type.isError || right.type.isError) return null;
    if (source.slice(left.to, op.from).trim()) return null;
    if (source.slice(op.to, right.from).trim()) return null;
    return { left, right };
}

function readFraction(node: SyntaxNode, source: string): Formula | null {
    const operands = operandsOf(node, source);
    if (!operands) return null;
    return {
        kind: "frac",
        from: node.from,
        to: node.to,
        start: node.from,
        slots: [rangeOf(operands.left), rangeOf(operands.right)]
    };
}

function readPower(node: SyntaxNode, source: string): Formula | null {
    let operands = operandsOf(node, source);
    if (!operands) return null;
    // 構文解析器は a ** b ** c を左から結合するが、JSでは右から結合する
    while (
        operands.left.name === "BinaryExpression" &&
        operatorOf(operands.left, source) === "**"
    ) {
        operands = operandsOf(operands.left, source);
        if (!operands) return null;
    }
    const { left, right } = operands;
    // -x ** 2 はJSの構文エラーなので、正しい式のように見せない
    if (left.name === "UnaryExpression") return null;
    return {
        kind: "pow",
        from: left.to,
        to: node.to,
        start: left.from,
        slots: [{ from: right.from, to: node.to }]
    };
}

function readRoot(node: SyntaxNode, source: string): Formula | null {
    const callee = node.firstChild;
    const args = node.lastChild;
    if (!callee || args?.name !== "ArgList") return null;
    const name = source.slice(callee.from, callee.to);
    if (name !== "sqrt" && name !== "Math.sqrt") return null;
    const open = args.getChild("(");
    const close = args.getChild(")");
    if (!open || !close) return null;
    const slot: Range = { from: open.to, to: close.from };
    const argument = open.nextSibling;
    if (argument && argument.from !== close.from) {
        if (argument.type.isError) return null;
        if (argument.nextSibling?.from !== close.from) return null;
        Object.assign(slot, rangeOf(argument));
    }
    if (source.slice(open.to, slot.from).trim()) return null;
    if (source.slice(slot.to, close.from).trim()) return null;
    return {
        kind: "sqrt",
        from: node.from,
        to: node.to,
        start: node.from,
        slots: [slot]
    };
}

/** ソース上の値を、枠に表示する文字列に直す */
export function toSlotText(operand: string): string {
    if (operand === PLACEHOLDER) return "";
    const node = singleExpression(operand);
    if (node?.name !== "ParenthesizedExpression") return operand;
    return operand.slice(node.from + 1, node.to - 1).trim();
}

const ATOMS = new Set([
    "Number",
    "String",
    "TemplateString",
    "BooleanLiteral",
    "VariableName",
    "this",
    "MemberExpression",
    "CallExpression",
    "ParenthesizedExpression",
    "ArrayExpression",
    "UnaryExpression"
]);
/** 括弧なしで置ける演算子 */
const BARE_OPERATORS: Record<Role | "base", readonly string[]> = {
    num: ["*", "/", "%", "**"],
    den: ["**"],
    exp: ["**"],
    radicand: [],
    base: []
};

/** 枠の文字列を、その場所に置けるソースに直す。必要なときだけ括弧を補う */
export function toOperand(text: string, role: Role | "base"): string {
    const source = dropLineComment(text).trim();
    if (!source) return PLACEHOLDER;
    const node = singleExpression(source);
    if (!node) return `(${source})`;
    // 関数の引数なので、カンマで区切られた式でなければそのまま置ける
    if (role === "radicand" && node.name !== "SequenceExpression") {
        return source;
    }
    if (role === "base" && node.name === "UnaryExpression") {
        return `(${source})`;
    }
    if (ATOMS.has(node.name)) return source;
    if (
        node.name === "BinaryExpression" &&
        BARE_OPERATORS[role].includes(operatorOf(node, source))
    ) {
        return source;
    }
    return `(${source})`;
}

function dropLineComment(text: string): string {
    let end = text.length;
    parser.parse(text).iterate({
        enter(node) {
            if (node.name === "LineComment") end = Math.min(end, node.from);
        }
    });
    return text.slice(0, end);
}

/** 文字列全体が誤りのない1つの式なら、その構文木を返す */
function singleExpression(source: string): SyntaxNode | null {
    const tree = parser.parse(source);
    let broken = false;
    tree.iterate({
        enter(node) {
            if (node.type.isError) broken = true;
        }
    });
    const statement = tree.topNode.firstChild;
    if (broken || !statement || statement.nextSibling) return null;
    if (statement.name !== "ExpressionStatement") return null;
    const expression = statement.firstChild;
    if (!expression) return null;
    if (expression.from !== 0 || expression.to !== source.length) return null;
    return expression;
}

export interface Edit extends Range {
    insert: string;
}
export interface FormulaEdit {
    edit: Edit;
    formula: Formula;
}

/** 枠の編集を、元のソースへの変更に直す */
export function editSlot(
    source: string,
    formula: Formula,
    index: number,
    text: string
): FormulaEdit {
    const target = formula.slots[index];
    const role = ROLES[formula.kind][index];
    let insert = toOperand(text, role);
    // 「a -1/2」のような並びで符号が連結して「--」になるのを防ぐ
    const before = source[target.from - 1];
    if (role === "num" && /^[+-]/.test(insert) && insert[0] === before) {
        insert = `(${insert})`;
    }
    const shift = insert.length - (target.to - target.from);
    const slots = formula.slots.map((slot, i) => ({
        from: slot.from + (i > index ? shift : 0),
        to: slot.to + (i >= index ? shift : 0)
    }));
    return {
        edit: { ...rangeOf(target), insert },
        formula: { ...formula, to: formula.to + shift, slots }
    };
}

/** 変更後のソースで、slotFromから始まる空の枠を持つ数式を探して結果にする */
function insertion(
    source: string,
    kind: Kind,
    edit: Edit,
    slotFrom: number
): FormulaEdit | null {
    const next =
        source.slice(0, edit.from) + edit.insert + source.slice(edit.to);
    // 文字列、コメント、正規表現の中では数式として解析されないので、ここで除外される
    const formula = findFormulas(next).find((f) => {
        const slot = f.slots[f.slots.length - 1];
        return (
            f.kind === kind &&
            slot.from === slotFrom &&
            slot.to === slotFrom + PLACEHOLDER.length
        );
    });
    return formula ? { edit, formula } : null;
}

/** 数式に変わりうる文字の入力を処理する。数式にならない場所なら null */
export function typeFormula(
    source: string,
    from: number,
    to: number,
    text: string
): FormulaEdit | null {
    if (/[\w$]/.test(source[to] ?? "") && from === to) return null;
    if (text === "/") return typeSlash(source, from, to);
    if (text === "^") return typePower(source, from, to);
    if (text === "*" && from === to) {
        // 2つ目の「*」で累乗になる
        if (source[from - 1] !== "*") return null;
        if (/[*/]/.test(source[from - 2] ?? "")) return null;
        return typePower(source, from - 1, from);
    }
    if (text === "(" && from === to) {
        if (!/(^|[^\w$.])(Math\.)?sqrt$/.test(source.slice(0, from))) {
            return null;
        }
        if (source[to] === "(") return null;
        const edit = { from, to, insert: `(${PLACEHOLDER})` };
        return insertion(source, "sqrt", edit, from + 1);
    }
    return null;
}

function typeSlash(
    source: string,
    from: number,
    to: number
): FormulaEdit | null {
    let insert: string;
    if (from < to) {
        const selected = source.slice(from, to);
        if (!selected.trim() || selected.includes("\n")) return null;
        insert = `${toOperand(selected, "num")} / ${PLACEHOLDER}`;
    } else {
        const line = source.slice(source.lastIndexOf("\n", from - 1) + 1, from);
        if (!line.trim() || line.trimEnd().endsWith("/")) return null;
        insert = `${/\s$/.test(line) ? "" : " "}/ ${PLACEHOLDER}`;
    }
    const slotFrom = from + insert.length - PLACEHOLDER.length;
    return insertion(source, "frac", { from, to, insert }, slotFrom);
}

/** fromからtoまでは、選択範囲か、累乗の1つ目の「*」 */
function typePower(
    source: string,
    from: number,
    to: number
): FormulaEdit | null {
    const power = (start: number, base: string) => {
        const insert = `${base} ** ${PLACEHOLDER}`;
        const slotFrom = start + insert.length - PLACEHOLDER.length;
        return { edit: { from: start, to, insert }, slotFrom };
    };
    const typed = source.slice(from, to);
    if (typed && typed !== "*") {
        if (!typed.trim() || typed.includes("\n")) return null;
        const { edit, slotFrom } = power(from, toOperand(typed, "base"));
        return insertion(source, "pow", edit, slotFrom);
    }

    let end = from;
    while (/[ \t]/.test(source[end - 1] ?? "")) end--;
    if (!end || source[end - 1] === "\n") return null;
    const rest = source.slice(0, end) + source.slice(to);

    // 分数や累乗の直後では、見た目どおり全体を底にする
    const before = findFormulas(rest).find(
        (f) => f.to === end && f.kind !== "sqrt"
    );
    if (before) {
        const base = `(${source.slice(before.start, end)})`;
        const { edit, slotFrom } = power(before.start, base);
        return insertion(source, "pow", edit, slotFrom);
    }

    const { edit, slotFrom } = power(end, "");
    const plain = insertion(source, "pow", edit, slotFrom);
    if (plain) return plain;

    // -x の2乗は、JSでは -(x ** 2) と書く必要がある
    const next = source.slice(0, end) + edit.insert + source.slice(to);
    let node: SyntaxNode | null = parser.parse(next).resolveInner(end, -1);
    while (node && node.name !== "UnaryExpression") node = node.parent;
    const operand = node?.to === end ? node.lastChild : null;
    if (!operand || !/[+-]/.test(source[node!.from])) return null;
    const base = `(${source.slice(operand.from, end)}`;
    const wrapped = power(operand.from, base);
    wrapped.edit.insert += ")";
    return insertion(source, "pow", wrapped.edit, wrapped.slotFrom);
}

export function hasPlaceholder(source: string): boolean {
    return findFormulas(source).some((f) =>
        f.slots.some((slot) => {
            const operand = source.slice(slot.from, slot.to);
            return (
                !operand.trim() ||
                operand === PLACEHOLDER ||
                hasPlaceholder(operand)
            );
        })
    );
}

/** 枠の文字の大きさと行の高さ。style.cssと合わせる */
const SCALE: Record<Role, number> = {
    num: 0.92,
    den: 0.92,
    radicand: 1,
    exp: 0.75
};
const LINE = 1.45;

/** 行の中央から上端と下端までの長さの目安。文字の大きさを1とする */
interface Extent {
    up: number;
    down: number;
}
const PLAIN: Extent = { up: LINE / 2, down: LINE / 2 };
const heightOf = ({ up, down }: Extent) => up + down;
const union = (extents: Extent[]): Extent => ({
    up: Math.max(...extents.map((e) => e.up)),
    down: Math.max(...extents.map((e) => e.down))
});

function textExtent(text: string): Extent {
    const margin = { frac: 0.25, sqrt: 0.05, pow: 0 };
    return union([
        PLAIN,
        ...findFormulas(text).map((f) => {
            const { up, down } = formulaExtent(text, f);
            return { up: up + margin[f.kind], down: down + margin[f.kind] };
        })
    ]);
}

function slotExtent(source: string, slot: Range, role: Role): Extent {
    const text = toSlotText(source.slice(slot.from, slot.to));
    const { up, down } = textExtent(text);
    return { up: up * SCALE[role], down: down * SCALE[role] };
}

/** 指数を持ち上げる高さ。底や指数が高いほど上に置く */
export function powerRaise(source: string, formula: Formula): number {
    const base = textExtent(source.slice(formula.start, formula.from));
    const exp = slotExtent(source, formula.slots[0], "exp");
    const extra = exp.down - PLAIN.down * SCALE.exp;
    return 0.45 + (base.up - PLAIN.up) + extra * 0.45;
}

function formulaExtent(source: string, formula: Formula): Extent {
    const slots = formula.slots.map((slot, i) =>
        slotExtent(source, slot, ROLES[formula.kind][i])
    );
    if (formula.kind === "frac") {
        // 分数の線が行の中央にくる
        return { up: heightOf(slots[0]), down: heightOf(slots[1]) };
    }
    const [inner] = slots;
    if (formula.kind === "sqrt") {
        return { up: inner.up + 0.15, down: inner.down };
    }
    const raise = powerRaise(source, formula);
    if (raise <= 0.6 && heightOf(inner) <= SCALE.exp * LINE) return PLAIN;
    return union([PLAIN, { up: inner.up + raise, down: inner.down - raise }]);
}

/** 数式を同じ長さの式に置き換え、枠の中の括弧や入力途中の式に左右されないようにする */
function maskFormulas(source: string, formulas: Formula[]): string {
    let masked = source;
    for (const f of formulas) {
        const filler = "x".repeat(f.to - f.from);
        masked =
            masked.slice(0, f.from) +
            (f.kind === "pow" ? `+${filler.slice(1)}` : filler) +
            masked.slice(f.to);
    }
    return masked;
}

/** 数式の外にある、掛け算の「*」の位置 */
export function findTimes(source: string, formulas: Formula[]): number[] {
    const found: number[] = [];
    parser.parse(maskFormulas(source, formulas)).iterate({
        enter({ name, from, to, node }) {
            if (name !== "ArithOp" || source.slice(from, to) !== "*") return;
            if (node.parent?.name === "BinaryExpression") found.push(from);
        }
    });
    return found;
}

export interface TallBracket {
    at: number;
    height: number;
    /** 行の中央から下へずらす長さ */
    shift: number;
}

/** 高い数式を囲む括弧の位置と、その数式に合わせた高さ */
export function findTallBrackets(
    source: string,
    formulas: Formula[]
): TallBracket[] {
    // 1文字分とほとんど変わらない高さなら、伸ばさない
    const tall = formulas
        .map((f) => ({ ...rangeOf(f), extent: formulaExtent(source, f) }))
        .filter((f) => heightOf(f.extent) > LINE + 0.25);
    if (!tall.length) return [];
    const found: TallBracket[] = [];
    parser.parse(maskFormulas(source, formulas)).iterate({
        enter({ node }) {
            const open = node.getChild("(") ?? node.getChild("[");
            const close = node.getChild(")") ?? node.getChild("]");
            if (!open || !close || open.from > close.from) return;
            if (source.slice(open.from, close.to).includes("\n")) return;
            const inside = tall.filter(
                (f) => f.from >= open.to && f.to <= close.from
            );
            if (!inside.length) return;
            const extent = union([PLAIN, ...inside.map((f) => f.extent)]);
            const height = heightOf(extent);
            const shift = (extent.down - extent.up) / 2;
            found.push(
                { at: open.from, height, shift },
                { at: close.from, height, shift }
            );
        }
    });
    return found.sort((a, b) => a.at - b.at);
}
