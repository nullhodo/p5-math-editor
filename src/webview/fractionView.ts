import { closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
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
    type Fraction,
    type Side,
    editSlot,
    findFractions,
    findTallBrackets,
    slashToFraction,
    toOperand,
    toSlotText
} from "./fraction";

/** 枠の外から来た変更。送り返さないための目印 */
export const fromOutside = Annotation.define<boolean>();
/** 枠の編集による変更。編集後の分数の範囲を添える */
const slotEdit = Annotation.define<Fraction>();
const reparse = StateEffect.define<null>();

interface FractionState {
    fractions: Fraction[];
    deco: DecorationSet;
    /** 分数の高さに合わせて伸ばす括弧 */
    brackets: DecorationSet;
    /** 枠の編集後、まだ全体を解析し直していない */
    stale: boolean;
}

function build(source: string, fractions: Fraction[], stale: boolean) {
    const deco = Decoration.set(
        fractions.map((f) =>
            Decoration.replace({
                widget: new FractionWidget(
                    source.slice(f.num.from, f.num.to),
                    source.slice(f.den.from, f.den.to)
                )
            }).range(f.from, f.to)
        )
    );
    const brackets = Decoration.set(
        findTallBrackets(source, fractions).map(({ at, height }) =>
            Decoration.mark({
                class: "tall-bracket",
                attributes: { style: `--tall:${height.toFixed(2)}` }
            }).range(at, at + 1)
        ),
        true
    );
    return { fractions, deco, brackets, stale };
}

const fractionField = StateField.define<FractionState>({
    create(state) {
        const source = state.doc.toString();
        return build(source, findFractions(source), false);
    },
    update(value, tr) {
        const active = tr.annotation(slotEdit);
        if (active) {
            // 入力途中の式は構文が崩れうるので、編集中は解析し直さず位置だけを追う
            const fractions = value.fractions.map((f) => {
                if (f.from === active.from) return active;
                const shift = tr.changes.mapPos(f.from, 1) - f.from;
                const move = (r: { from: number; to: number }) => ({
                    from: r.from + shift,
                    to: r.to + shift
                });
                return { ...move(f), num: move(f.num), den: move(f.den) };
            });
            return build(tr.state.doc.toString(), fractions, true);
        }
        if (tr.docChanged || tr.effects.some((e) => e.is(reparse))) {
            const source = tr.state.doc.toString();
            return build(source, findFractions(source), false);
        }
        return value;
    },
    provide: (field) => [
        EditorView.decorations.from(field, (v) => v.deco),
        EditorView.decorations.from(field, (v) => v.brackets),
        EditorView.atomicRanges.of((view) => view.state.field(field).deco)
    ]
});

const fractionAt = (view: EditorView, test: (f: Fraction) => boolean) =>
    view.state.field(fractionField).fractions.find(test);

/** 画面上の1つの分数。分子と分母に小さなエディタを1つずつ持つ */
class FractionBox {
    readonly dom = document.createElement("span");
    readonly slots: Record<Side, EditorView>;

    constructor(
        readonly parent: EditorView,
        num: string,
        den: string
    ) {
        this.dom.className = "frac";
        this.slots = {
            num: this.createSlot("num", num),
            den: this.createSlot("den", den)
        };
        const bar = document.createElement("span");
        bar.className = "frac-bar";
        this.dom.append(this.slots.num.dom, bar, this.slots.den.dom);
        this.dom.addEventListener("focusout", (event) => {
            if (this.dom.contains(event.relatedTarget as Node | null)) return;
            queueMicrotask(() => this.settle());
        });
        this.dom.addEventListener("mousedown", (event) => {
            const target = event.target as HTMLElement;
            if (target.closest(".cm-content") !== parent.contentDOM) return;
            // 線や余白を押したときは、近い方の枠に入る
            event.preventDefault();
            const middle = bar.getBoundingClientRect().top;
            this.enter(event.clientY < middle ? "num" : "den", "end");
        });
    }

    get fraction(): Fraction | undefined {
        const pos = this.parent.posAtDOM(this.dom);
        return fractionAt(this.parent, (f) => f.from === pos);
    }

    private createSlot(side: Side, operand: string): EditorView {
        const view = new EditorView({
            state: EditorState.create({
                doc: toSlotText(operand),
                extensions: [
                    Prec.highest(keymap.of(this.slotKeys(side))),
                    // 分数の中は常に1行
                    EditorState.transactionFilter.of((tr) => {
                        if (!tr.docChanged || tr.newDoc.lines === 1) return tr;
                        const text = tr.newDoc
                            .toString()
                            .replace(/\n\s*/g, " ");
                        return {
                            changes: {
                                from: 0,
                                to: tr.startState.doc.length,
                                insert: text
                            },
                            selection: {
                                anchor: Math.min(
                                    tr.newSelection.main.head,
                                    text.length
                                )
                            }
                        };
                    }),
                    EditorView.inputHandler.of((_view, _from, _to, text) =>
                        this.reviseOperator(side, text)
                    ),
                    fractionEditing(),
                    // DOMに直接付けたclassは、CodeMirrorの更新で消えてしまう
                    EditorView.editorAttributes.of((v) => ({
                        class: [
                            "frac-slot",
                            `frac-${side}`,
                            v.state.doc.length ? "" : "frac-empty"
                        ].join(" ")
                    })),
                    EditorView.contentAttributes.of({
                        "aria-label": side === "num" ? "分子" : "分母"
                    }),
                    EditorView.updateListener.of((update) => {
                        const outside = update.transactions.some((tr) =>
                            tr.annotation(fromOutside)
                        );
                        if (update.docChanged && !outside) {
                            this.commit(side, update.state.doc.toString());
                        }
                    })
                ]
            })
        });
        return view;
    }

    private commit(side: Side, text: string) {
        const fraction = this.fraction;
        if (!fraction) return;
        const result = editSlot(
            this.parent.state.doc.toString(),
            fraction,
            side,
            text
        );
        this.parent.dispatch({
            changes: result.edit,
            annotations: slotEdit.of(result.fraction)
        });
    }

    /** 編集を終えた後に全体を解析し直す */
    private settle() {
        if (this.dom.contains(document.activeElement)) return;
        if (!this.dom.isConnected) return;
        if (!this.parent.state.field(fractionField).stale) return;
        this.parent.dispatch({ effects: reparse.of(null) });
    }

    /** 元のソースに合わせて枠の表示を更新する */
    sync(num: string, den: string) {
        for (const [side, operand] of [
            ["num", num],
            ["den", den]
        ] as const) {
            const view = this.slots[side];
            const current = view.state.doc.toString();
            const operandNow = toOperand(current, side);
            // 末尾の空白など、ソースに表れない入力途中の差は残す
            if (operandNow === operand || `(${operandNow})` === operand) {
                continue;
            }
            const change = diffText(current, toSlotText(operand));
            if (!change) continue;
            view.dispatch({
                changes: change,
                annotations: fromOutside.of(true)
            });
        }
    }

    enter(side: Side, at: "start" | "end") {
        const view = this.slots[side];
        view.focus();
        view.dispatch({
            selection: { anchor: at === "start" ? 0 : view.state.doc.length }
        });
    }

    private leave(to: "before" | "after"): boolean {
        const fraction = this.fraction;
        if (!fraction) return false;
        this.parent.focus();
        this.parent.dispatch({
            selection: {
                anchor: to === "before" ? fraction.from : fraction.to
            },
            scrollIntoView: true
        });
        return true;
    }

    /** 分数をやめて、分子だけを残す */
    private unwrap(suffix = "") {
        const fraction = this.fraction;
        if (!fraction) return;
        const { num, from, to } = fraction;
        const empty = this.slots.num.state.doc.length === 0;
        const insert =
            (empty ? "" : this.parent.state.sliceDoc(num.from, num.to)) +
            suffix;
        this.parent.focus();
        this.parent.dispatch({
            changes: { from, to, insert },
            selection: { anchor: from + insert.length },
            userEvent: "delete"
        });
    }

    /** 「/」の直後に打たれた文字で、コメントや「/=」だったと分かったら戻す */
    private reviseOperator(side: Side, text: string): boolean {
        if (side !== "den" || this.slots.den.state.doc.length) return false;
        if (!["/", "*", "="].includes(text)) return false;
        const nested = this.parent.dom.classList.contains("frac-slot");
        if (nested) return true;
        this.unwrap(` /${text}`);
        return true;
    }

    private slotKeys(side: Side): KeyBinding[] {
        const other: Side = side === "num" ? "den" : "num";
        const atStart = (view: EditorView) =>
            view.state.selection.main.empty &&
            view.state.selection.main.head === 0;
        const atEnd = (view: EditorView) =>
            view.state.selection.main.empty &&
            view.state.selection.main.head === view.state.doc.length;
        const enter = (to: Side, at: "start" | "end") => {
            this.enter(to, at);
            return true;
        };
        const next = () =>
            side === "num" ? enter("den", "start") : this.leave("after");
        const previous = () =>
            side === "den" ? enter("num", "end") : this.leave("before");
        return [
            { key: "ArrowRight", run: (v) => atEnd(v) && next() },
            { key: "ArrowLeft", run: (v) => atStart(v) && previous() },
            {
                key: "ArrowDown",
                run: () => (side === "num" ? enter(other, "end") : next())
            },
            {
                key: "ArrowUp",
                run: () => (side === "den" ? enter(other, "end") : previous())
            },
            { key: "Tab", run: next, shift: previous },
            {
                key: "Enter",
                run: () => this.leave("after"),
                shift: () => this.leave("after")
            },
            { key: "Escape", run: () => this.leave("after") },
            {
                key: "Backspace",
                run: (v) => {
                    if (!atStart(v)) return false;
                    const { num, den } = this.slots;
                    if (den.state.doc.length === 0) {
                        this.unwrap();
                        return true;
                    }
                    return previous();
                }
            },
            {
                key: "Mod-z",
                run: () => undo(rootOf(this.parent)),
                shift: () => redo(rootOf(this.parent))
            },
            { key: "Mod-y", run: () => redo(rootOf(this.parent)) }
        ];
    }

    destroy() {
        this.slots.num.destroy();
        this.slots.den.destroy();
    }
}

const boxes = new WeakMap<HTMLElement, FractionBox>();

class FractionWidget extends WidgetType {
    constructor(
        readonly num: string,
        readonly den: string
    ) {
        super();
    }
    eq(other: FractionWidget) {
        return this.num === other.num && this.den === other.den;
    }
    toDOM(view: EditorView) {
        const box = new FractionBox(view, this.num, this.den);
        boxes.set(box.dom, box);
        return box.dom;
    }
    updateDOM(dom: HTMLElement, view: EditorView) {
        const box = boxes.get(dom);
        if (!box || box.parent !== view) return false;
        box.sync(this.num, this.den);
        return true;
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
    let root = view;
    for (;;) {
        const outer = root.dom.parentElement?.closest<HTMLElement>(".frac");
        const box = outer && boxes.get(outer);
        if (!box) return root;
        root = box.parent;
    }
}

function enterFraction(
    view: EditorView,
    fraction: Fraction | undefined,
    side: Side,
    at: "start" | "end"
): boolean {
    if (!fraction) return false;
    for (const dom of view.contentDOM.querySelectorAll<HTMLElement>(".frac")) {
        const box = boxes.get(dom);
        if (box?.parent !== view || view.posAtDOM(dom) !== fraction.from) {
            continue;
        }
        box.enter(side, at);
        return true;
    }
    return false;
}

/** カーソルが分数に接しているとき、飛び越えずに枠の中へ入る */
function stepInto(direction: "left" | "right") {
    return (view: EditorView): boolean => {
        const { empty, head } = view.state.selection.main;
        if (!empty) return false;
        return direction === "right"
            ? enterFraction(
                  view,
                  fractionAt(view, (f) => f.from === head),
                  "num",
                  "start"
              )
            : enterFraction(
                  view,
                  fractionAt(view, (f) => f.to === head),
                  "den",
                  "end"
              );
    };
}

const slashInput = EditorView.inputHandler.of((view, from, to, text) => {
    if (text !== "/" || view.state.selection.ranges.length > 1) return false;
    const result = slashToFraction(view.state.doc.toString(), from, to);
    if (!result) return false;
    view.dispatch({
        changes: result.edit,
        selection: { anchor: result.fraction.to },
        userEvent: "input.type"
    });
    enterFraction(
        view,
        fractionAt(view, (f) => f.den.to === result.fraction.den.to),
        "den",
        "start"
    );
    return true;
});

/** 本文と枠の両方で使う、分数編集の機能一式 */
export function fractionEditing(): Extension {
    return [
        fractionField,
        slashInput,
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
