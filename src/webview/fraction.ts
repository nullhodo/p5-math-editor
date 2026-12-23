import type { SyntaxNode } from "@lezer/common";
import { parser } from "@lezer/javascript";

/** 未入力の枠を表す識別子。構文として正しいので、入力途中でも解析が崩れない */
export const PLACEHOLDER = "_";

export type Side = "num" | "den";
export interface Range {
    from: number;
    to: number;
}
/** num / den は外側の括弧も含めた、ソース上の範囲 */
export interface Fraction extends Range {
    num: Range;
    den: Range;
}

/** 一番外側の割り算だけを返す。内側の割り算は枠の中のエディタが担当する */
export function findFractions(source: string): Fraction[] {
    const found: Fraction[] = [];
    parser.parse(source).iterate({
        enter(ref) {
            if (ref.name !== "BinaryExpression") return;
            const fraction = readFraction(ref.node, source);
            if (!fraction) return;
            found.push(fraction);
            return false;
        }
    });
    return found;
}

function readFraction(node: SyntaxNode, source: string): Fraction | null {
    const num = node.firstChild;
    const den = node.lastChild;
    const op = num?.nextSibling;
    if (!num || !den || !op || op.name !== "ArithOp") return null;
    if (source.slice(op.from, op.to) !== "/") return null;
    if (num.type.isError || den.type.isError) return null;
    // 複数行の式や、演算子の前後にコメントがある式は、元の書き方を尊重してそのまま見せる
    if (source.slice(node.from, node.to).includes("\n")) return null;
    if (source.slice(num.to, op.from).trim()) return null;
    if (source.slice(op.to, den.from).trim()) return null;
    return {
        from: node.from,
        to: node.to,
        num: { from: num.from, to: num.to },
        den: { from: den.from, to: den.to }
    };
}

/** ソース上の分子・分母を、枠に表示する文字列に直す */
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

/** 枠の文字列を、割り算の片側に置けるソースに直す。必要なときだけ括弧を補う */
export function toOperand(text: string, side: Side): string {
    const source = dropLineComment(text).trim();
    if (!source) return PLACEHOLDER;
    const node = singleExpression(source);
    if (!node) return `(${source})`;
    if (ATOMS.has(node.name)) return source;
    if (node.name === "BinaryExpression") {
        const op = node.firstChild?.nextSibling;
        const symbol = op ? source.slice(op.from, op.to) : "";
        const bare = side === "num" ? ["*", "/", "%", "**"] : ["**"];
        if (bare.includes(symbol)) return source;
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

/** 枠の編集を、元のソースへの変更に直す */
export function editSlot(
    source: string,
    fraction: Fraction,
    side: Side,
    text: string
): { edit: Edit; fraction: Fraction } {
    const target = fraction[side];
    let insert = toOperand(text, side);
    // 「a -1/2」のような並びで符号が連結して「--」になるのを防ぐ
    const before = source[target.from - 1];
    if (side === "num" && /^[+-]/.test(insert) && insert[0] === before) {
        insert = `(${insert})`;
    }
    const shift = insert.length - (target.to - target.from);
    const num = { ...fraction.num };
    const den = { ...fraction.den };
    den.to += shift;
    if (side === "num") {
        num.to += shift;
        den.from += shift;
    }
    return {
        edit: { from: target.from, to: target.to, insert },
        fraction: { from: fraction.from, to: den.to, num, den }
    };
}

/** 「/」の入力を分数の枠に変える。割り算にならない場所なら null */
export function slashToFraction(
    source: string,
    from: number,
    to: number
): { edit: Edit; fraction: Fraction } | null {
    let insert: string;
    if (from < to) {
        const selected = source.slice(from, to);
        if (!selected.trim() || selected.includes("\n")) return null;
        insert = `${toOperand(selected, "num")} / ${PLACEHOLDER}`;
    } else {
        if (/[\w$]/.test(source[to] ?? "")) return null;
        if (/^$|[\s/]/.test(source[from - 1] ?? "")) {
            const line = source.slice(
                source.lastIndexOf("\n", from - 1) + 1,
                from
            );
            if (!line.trim() || line.trimEnd().endsWith("/")) return null;
            insert = `/ ${PLACEHOLDER}`;
        } else {
            insert = ` / ${PLACEHOLDER}`;
        }
    }
    const next = source.slice(0, from) + insert + source.slice(to);
    const end = from + insert.length;
    // 文字列、コメント、正規表現の中では割り算として解析されないので、ここで除外される
    const fraction = findFractions(next).find(
        (f) => f.den.to === end && f.den.from === end - PLACEHOLDER.length
    );
    return fraction ? { edit: { from, to, insert }, fraction } : null;
}

export function hasPlaceholder(source: string): boolean {
    return findFractions(source).some((f) =>
        [f.num, f.den].some((r) => {
            const operand = source.slice(r.from, r.to);
            return operand === PLACEHOLDER || hasPlaceholder(operand);
        })
    );
}

/** 枠の文字の大きさと行の高さ。style.cssの.frac-slotと合わせる */
const SLOT_SCALE = 0.92;
const SLOT_LINE = 1.45;
const FRACTION_MARGIN = 0.5;

/** 分数の高さの目安。周りの文字の大きさを1とする */
function fractionHeight(source: string, fraction: Fraction): number {
    const slot = (range: Range) => {
        const text = toSlotText(source.slice(range.from, range.to));
        const inner = findFractions(text).map(
            (f) => fractionHeight(text, f) + FRACTION_MARGIN
        );
        return Math.max(SLOT_LINE, ...inner);
    };
    return 2 * SLOT_SCALE * Math.max(slot(fraction.num), slot(fraction.den));
}

/** 中に分数がある括弧の位置と、その分数の高さ */
export function findTallBrackets(
    source: string,
    fractions: Fraction[]
): { at: number; height: number }[] {
    if (!fractions.length) return [];
    // 分数を同じ長さの名前に置き換え、枠の中の括弧や入力途中の式に左右されないようにする
    let masked = source;
    for (const f of fractions) {
        masked =
            masked.slice(0, f.from) +
            "x".repeat(f.to - f.from) +
            masked.slice(f.to);
    }
    const found: { at: number; height: number }[] = [];
    parser.parse(masked).iterate({
        enter({ node }) {
            const open = node.getChild("(") ?? node.getChild("[");
            const close = node.getChild(")") ?? node.getChild("]");
            if (!open || !close || open.from > close.from) return;
            if (source.slice(open.from, close.to).includes("\n")) return;
            const inside = fractions.filter(
                (f) => f.from >= open.to && f.to <= close.from
            );
            if (!inside.length) return;
            const height = Math.max(
                ...inside.map((f) => fractionHeight(source, f))
            );
            found.push({ at: open.from, height }, { at: close.from, height });
        }
    });
    return found.sort((a, b) => a.at - b.at);
}
