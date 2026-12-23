import {
    closeBrackets,
    closeBracketsKeymap,
    insertBracket
} from "@codemirror/autocomplete";
import { defaultKeymap, indentWithTab, redo, undo } from "@codemirror/commands";
import { javascript } from "@codemirror/lang-javascript";
import {
    bracketMatching,
    indentOnInput,
    indentUnit,
    syntaxHighlighting
} from "@codemirror/language";
import {
    Annotation,
    EditorState,
    type Extension,
    Prec,
    StateEffect,
    StateField
} from "@codemirror/state";
import {
    Decoration,
    type DecorationSet,
    EditorView,
    type KeyBinding,
    WidgetType,
    keymap
} from "@codemirror/view";
import { classHighlighter } from "@lezer/highlight";
import { diffText } from "../diff";
import {
    type Formula,
    type FormulaEdit,
    type Kind,
    ROLES,
    type Role,
    editSlot,
    findFormulas,
    findTallBrackets,
    findTimes,
    powerRaise,
    toOperand,
    toSlotText,
    typeFormula
} from "./formula";

/** 枠の外から来た変更。送り返さないための目印 */
export const fromOutside = Annotation.define<boolean>();
/** 枠の編集による変更。編集後の数式の範囲を添える */
const slotEdit = Annotation.define<Formula>();
const reparse = StateEffect.define<null>();

interface FormulaState {
    formulas: Formula[];
    deco: DecorationSet;
    /** 中の数式の高さに合わせて伸ばす括弧 */
    brackets: DecorationSet;
    /** ×の見た目にする掛け算の記号 */
    times: DecorationSet;
    /** 枠の編集後、まだ全体を解析し直していない */
    stale: boolean;
}

const timesMark = Decoration.mark({ class: "times" });

function build(
    source: string,
    formulas: Formula[],
    stale: boolean
): FormulaState {
    const deco = Decoration.set(
        formulas.map((f) =>
            Decoration.replace({
                widget: new FormulaWidget(
                    f.kind,
                    f.slots.map((slot) => source.slice(slot.from, slot.to)),
                    f.kind === "pow" ? powerRaise(source, f).toFixed(2) : ""
                )
            }).range(f.from, f.to)
        )
    );
    const brackets = Decoration.set(
        findTallBrackets(source, formulas).map(({ at, height, shift }) =>
            Decoration.mark({
                class: "tall-bracket",
                attributes: {
                    style: `--tall:${height.toFixed(2)};--shift:${shift.toFixed(2)}`
                }
            }).range(at, at + 1)
        ),
        true
    );
    const times = Decoration.set(
        findTimes(source, formulas).map((at) => timesMark.range(at, at + 1))
    );
    return { formulas, deco, brackets, times, stale };
}

const formulaField = StateField.define<FormulaState>({
    create(state) {
        const source = state.doc.toString();
        return build(source, findFormulas(source), false);
    },
    update(value, tr) {
        const active = tr.annotation(slotEdit);
        if (active) {
            // 入力途中の式は構文が崩れうるので、編集中は解析し直さず位置だけを追う
            const formulas = value.formulas.map((f) => {
                if (f.from === active.from) return active;
                const shift = tr.changes.mapPos(f.from, 1) - f.from;
                const move = (r: { from: number; to: number }) => ({
                    from: r.from + shift,
                    to: r.to + shift
                });
                return {
                    ...f,
                    ...move(f),
                    start: tr.changes.mapPos(f.start, -1),
                    slots: f.slots.map(move)
                };
            });
            return build(tr.state.doc.toString(), formulas, true);
        }
        if (tr.docChanged || tr.effects.some((e) => e.is(reparse))) {
            const source = tr.state.doc.toString();
            return build(source, findFormulas(source), false);
        }
        return value;
    },
    provide: (field) => [
        EditorView.decorations.from(field, (v) => v.deco),
        EditorView.decorations.from(field, (v) => v.brackets),
        EditorView.decorations.from(field, (v) => v.times),
        EditorView.atomicRanges.of((view) => view.state.field(field).deco)
    ]
});

const formulaAt = (view: EditorView, test: (f: Formula) => boolean) =>
    view.state.field(formulaField).formulas.find(test);

const LABELS: Record<Role, string> = {
    num: "分子",
    den: "分母",
    radicand: "根号の中",
    exp: "指数"
};

/** 空の枠でこの文字が打たれたら数式をやめ、対応する普通の演算子に戻す */
const REVISIONS: Partial<Record<Role, Record<string, string>>> = {
    den: { "/": " //", "*": " /*", "=": " /=" },
    exp: { "^": " ^ ", "=": " **= " }
};

type Edge = "start" | "end";

/** 枠のエディタから、それを持つ数式をたどる */
const owners = new WeakMap<EditorView, FormulaBox>();

/** 画面上の1つの数式。枠ごとに小さなエディタを持つ */
class FormulaBox {
    readonly dom = document.createElement("span");
    readonly slots: EditorView[];

    constructor(
        readonly parent: EditorView,
        readonly kind: Kind,
        operands: string[]
    ) {
        this.dom.className = `formula ${kind}`;
        this.slots = operands.map((operand, i) => this.createSlot(i, operand));
        this.dom.append(...this.slots.map((slot) => slot.dom));
        if (kind === "frac") {
            const bar = document.createElement("span");
            bar.className = "frac-bar";
            this.slots[0].dom.after(bar);
        }
        if (kind === "sqrt") {
            this.dom.insertAdjacentHTML(
                "afterbegin",
                '<svg class="sqrt-sign" viewBox="0 0 10 20" preserveAspectRatio="none" aria-hidden="true"><path d="M0 12 2.5 10.5 6 19.5 10 0"/></svg>'
            );
        }
        this.dom.addEventListener("focusout", (event) => {
            if (this.dom.contains(event.relatedTarget as Node | null)) return;
            queueMicrotask(() => this.settle());
        });
        this.dom.addEventListener("mousedown", (event) => {
            const target = event.target as HTMLElement;
            if (target.closest(".cm-content") !== parent.contentDOM) return;
            // 線や余白を押したときは、近い方の枠に入る
            event.preventDefault();
            const distance = (slot: EditorView) => {
                const { top, bottom } = slot.dom.getBoundingClientRect();
                return Math.abs(event.clientY - (top + bottom) / 2);
            };
            const distances = this.slots.map(distance);
            this.enter(distances.indexOf(Math.min(...distances)), "end");
        });
    }

    get formula(): Formula | undefined {
        const pos = this.parent.posAtDOM(this.dom);
        return formulaAt(this.parent, (f) => f.from === pos);
    }

    private createSlot(index: number, operand: string): EditorView {
        const role = ROLES[this.kind][index];
        const view = new EditorView({
            state: EditorState.create({
                doc: toSlotText(operand),
                extensions: [
                    Prec.highest(keymap.of(this.slotKeys(index))),
                    singleLine,
                    EditorView.inputHandler.of((_view, _from, _to, text) =>
                        this.typeInSlot(index, text)
                    ),
                    formulaEditing(),
                    // DOMに直接付けたclassは、CodeMirrorの更新で消えてしまう
                    EditorView.editorAttributes.of((v) => ({
                        class: [
                            "slot",
                            `slot-${role}`,
                            v.state.doc.length ? "" : "slot-empty"
                        ].join(" ")
                    })),
                    EditorView.contentAttributes.of({
                        "aria-label": LABELS[role]
                    }),
                    EditorView.updateListener.of((update) => {
                        const outside = update.transactions.some((tr) =>
                            tr.annotation(fromOutside)
                        );
                        if (update.docChanged && !outside) {
                            this.commit(index, update.state.doc.toString());
                        }
                    })
                ]
            })
        });
        owners.set(view, this);
        return view;
    }

    private commit(index: number, text: string) {
        const current = this.formula;
        if (!current) return;
        const source = this.parent.state.doc.toString();
        const { edit, formula } = editSlot(source, current, index, text);
        this.parent.dispatch({
            changes: edit,
            annotations: slotEdit.of(formula)
        });
    }

    /** 編集を終えた後に全体を解析し直す */
    private settle() {
        if (this.dom.contains(document.activeElement)) return;
        if (!this.dom.isConnected) return;
        if (!this.parent.state.field(formulaField).stale) return;
        this.parent.dispatch({ effects: reparse.of(null) });
    }

    /** 元のソースに合わせて枠の表示を更新する */
    sync(operands: string[]) {
        operands.forEach((operand, i) => {
            const view = this.slots[i];
            const current = view.state.doc.toString();
            const operandNow = toOperand(current, ROLES[this.kind][i]);
            // 末尾の空白など、ソースに表れない入力途中の差は残す
            if (operandNow === operand || `(${operandNow})` === operand) {
                return;
            }
            const change = diffText(current, toSlotText(operand));
            if (!change) return;
            view.dispatch({
                changes: change,
                annotations: fromOutside.of(true)
            });
        });
    }

    enter(index: number, at: Edge): boolean {
        const view = this.slots[index];
        view.focus();
        view.dispatch({
            selection: { anchor: at === "start" ? 0 : view.state.doc.length }
        });
        return true;
    }

    private leave(to: "before" | "after"): boolean {
        const formula = this.formula;
        if (!formula) return false;
        this.parent.focus();
        this.parent.dispatch({
            selection: { anchor: to === "before" ? formula.from : formula.to },
            scrollIntoView: true
        });
        return true;
    }

    private next(index: number): boolean {
        return index + 1 < this.slots.length
            ? this.enter(index + 1, "start")
            : this.leave("after");
    }

    private previous(index: number): boolean {
        return index > 0 ? this.enter(index - 1, "end") : this.leave("before");
    }

    /** 上下の枠へ移る。なければ外側の数式に任せる */
    private vertical(index: number, step: 1 | -1): boolean {
        if (this.slots[index + step]) return this.enter(index + step, "end");
        this.leave(step > 0 ? "after" : "before");
        const outer = owners.get(this.parent);
        outer?.vertical(outer.slots.indexOf(this.parent), step);
        return true;
    }

    /** 数式をやめる。分数なら分子を残し、累乗なら底だけに戻す */
    private unwrap(suffix = "") {
        const formula = this.formula;
        if (!formula) return;
        const { from, to } = formula;
        const keep = this.kind === "frac" && this.slots[0].state.doc.length > 0;
        const [first] = formula.slots;
        const insert =
            (keep ? this.parent.state.sliceDoc(first.from, first.to) : "") +
            suffix;
        this.parent.focus();
        this.parent.dispatch({
            changes: { from, to, insert },
            selection: { anchor: from + insert.length },
            userEvent: "delete"
        });
    }

    private typeInSlot(index: number, text: string): boolean {
        const { state } = this.slots[index];
        const revised = REVISIONS[ROLES[this.kind][index]]?.[text];
        if (revised && state.doc.length === 0) {
            // コメントや代入は、数式の中には書けない
            if (!owners.has(this.parent)) this.unwrap(revised);
            return true;
        }
        const { empty, head } = state.selection.main;
        if (!empty || head !== state.doc.length || !head) return false;
        if (!/^[)\],;]$/.test(text)) return false;
        if (hasOpenBracket(state.doc.toString())) return false;
        // 枠の中では余る文字なので、外に出てから打つ
        this.leave("after");
        if (this.kind === "sqrt" && text === ")") return true;
        typeText(this.parent, text);
        return true;
    }

    private slotKeys(index: number): KeyBinding[] {
        const atStart = ({ state }: EditorView) =>
            state.selection.main.empty && state.selection.main.head === 0;
        const atEnd = ({ state }: EditorView) =>
            state.selection.main.empty &&
            state.selection.main.head === state.doc.length;
        const leave = () => this.leave("after");
        const next = () => this.next(index);
        const previous = () => this.previous(index);
        const root = () => rootOf(this.parent);
        return [
            { key: "ArrowRight", run: (v) => atEnd(v) && next() },
            { key: "ArrowLeft", run: (v) => atStart(v) && previous() },
            { key: "ArrowDown", run: () => this.vertical(index, 1) },
            { key: "ArrowUp", run: () => this.vertical(index, -1) },
            { key: "Tab", run: next, shift: previous },
            { key: "Enter", run: leave, shift: leave },
            { key: "Escape", run: leave },
            {
                key: "Backspace",
                run: (v) => {
                    if (!atStart(v)) return false;
                    const last = this.slots[this.slots.length - 1];
                    if (last.state.doc.length > 0) return previous();
                    this.unwrap();
                    return true;
                }
            },
            {
                key: "Mod-z",
                run: () => undo(root()),
                shift: () => redo(root())
            },
            { key: "Mod-y", run: () => redo(root()) }
        ];
    }

    destroy() {
        for (const slot of this.slots) slot.destroy();
    }
}

/** 枠の中は常に1行 */
const singleLine = EditorState.transactionFilter.of((tr) => {
    if (!tr.docChanged || tr.newDoc.lines === 1) return tr;
    const text = tr.newDoc.toString().replace(/\n\s*/g, " ");
    return {
        changes: { from: 0, to: tr.startState.doc.length, insert: text },
        selection: { anchor: Math.min(tr.newSelection.main.head, text.length) }
    };
});

function hasOpenBracket(text: string): boolean {
    let depth = 0;
    for (const char of text) {
        if ("([{".includes(char)) depth++;
        if (")]}".includes(char)) depth--;
    }
    return depth > 0;
}

/** キー入力と同じ手順で、1文字を打ち込む */
function typeText(view: EditorView, text: string) {
    const { from, to } = view.state.selection.main;
    const insert = () =>
        view.state.update({
            ...view.state.replaceSelection(text),
            userEvent: "input.type"
        });
    const handled = view.state
        .facet(EditorView.inputHandler)
        .some((handler) => handler(view, from, to, text, insert));
    if (!handled) view.dispatch(insertBracket(view.state, text) ?? insert());
}

const boxes = new WeakMap<HTMLElement, FormulaBox>();

class FormulaWidget extends WidgetType {
    constructor(
        readonly kind: Kind,
        readonly operands: string[],
        /** 指数を持ち上げる高さ */
        readonly raise: string
    ) {
        super();
    }
    eq(other: FormulaWidget) {
        return (
            this.kind === other.kind &&
            this.raise === other.raise &&
            this.operands.every((operand, i) => operand === other.operands[i])
        );
    }
    toDOM(view: EditorView) {
        const box = new FormulaBox(view, this.kind, this.operands);
        boxes.set(box.dom, box);
        this.applyRaise(box.dom);
        return box.dom;
    }
    updateDOM(dom: HTMLElement, view: EditorView) {
        const box = boxes.get(dom);
        if (box?.parent !== view || box.kind !== this.kind) return false;
        box.sync(this.operands);
        this.applyRaise(dom);
        return true;
    }
    private applyRaise(dom: HTMLElement) {
        if (this.raise) dom.style.setProperty("--raise", this.raise);
    }
    destroy(dom: HTMLElement) {
        // CodeMirrorはDOMを使い回した後にも、古い部品の破棄を知らせてくる。
        // 画面から本当に外れたものだけを片付ける
        setTimeout(() => {
            if (!dom.isConnected) boxes.get(dom)?.destroy();
        });
    }
    ignoreEvent() {
        return true;
    }
}

function rootOf(view: EditorView): EditorView {
    const owner = owners.get(view);
    return owner ? rootOf(owner.parent) : view;
}

function enterFormula(
    view: EditorView,
    formula: Formula | undefined,
    at: Edge
): boolean {
    if (!formula) return false;
    for (const dom of view.contentDOM.querySelectorAll<HTMLElement>(
        ".formula"
    )) {
        const box = boxes.get(dom);
        if (box?.parent !== view || view.posAtDOM(dom) !== formula.from) {
            continue;
        }
        return box.enter(at === "start" ? 0 : box.slots.length - 1, at);
    }
    return false;
}

/** カーソルが数式に接しているとき、飛び越えずに枠の中へ入る */
function stepInto(direction: "left" | "right") {
    return (view: EditorView): boolean => {
        const { empty, head } = view.state.selection.main;
        if (!empty) return false;
        return direction === "right"
            ? enterFormula(
                  view,
                  formulaAt(view, (f) => f.from === head),
                  "start"
              )
            : enterFormula(
                  view,
                  formulaAt(view, (f) => f.to === head),
                  "end"
              );
    };
}

const formulaInput = EditorView.inputHandler.of((view, from, to, text) => {
    if (view.state.selection.ranges.length > 1) return false;
    const result: FormulaEdit | null = typeFormula(
        view.state.doc.toString(),
        from,
        to,
        text
    );
    if (!result) return false;
    view.dispatch({
        changes: result.edit,
        selection: { anchor: result.formula.to },
        userEvent: "input.type"
    });
    // できたばかりの空の枠は、数式の最後にある
    enterFormula(
        view,
        formulaAt(view, (f) => f.from === result.formula.from),
        "end"
    );
    return true;
});

/** 本文と枠の両方で使う、数式編集の機能一式 */
export function formulaEditing(): Extension {
    return [
        formulaField,
        formulaInput,
        Prec.high(
            keymap.of([
                { key: "ArrowRight", run: stepInto("right") },
                { key: "ArrowLeft", run: stepInto("left") },
                { key: "Delete", run: stepInto("right") },
                { key: "Backspace", run: stepInto("left") }
            ])
        ),
        javascript(),
        syntaxHighlighting(classHighlighter),
        closeBrackets(),
        bracketMatching(),
        indentOnInput(),
        indentUnit.of("  "),
        keymap.of([...closeBracketsKeymap, ...defaultKeymap, indentWithTab])
    ];
}
