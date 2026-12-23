import { history, historyKeymap } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import { EditorView, keymap, lineNumbers } from "@codemirror/view";
import { diffText } from "../diff";
import type { FromWebview, ToWebview } from "../protocol";
import { hasPlaceholder } from "./fraction";
import { fractionEditing, fromOutside } from "./fractionView";
import { Preview, type SketchError } from "./preview";
import "./style.css";

declare function acquireVsCodeApi(): { postMessage(m: FromWebview): void };

const SEND_DELAY = 150;
const RUN_DELAY = 500;

const host = acquireVsCodeApi();
const app = document.getElementById("app")!;
const { p5, nonce, history: ownHistory } = app.dataset;

const editorPane = app.querySelector<HTMLElement>("#editor")!;
const divider = app.querySelector<HTMLElement>("#divider")!;
const errorButton = app.querySelector<HTMLButtonElement>("#error")!;
const restart = app.querySelector<HTMLButtonElement>("#restart")!;

let revision = 0;
let sendTimer: number | undefined;
let runTimer: number | undefined;
let preview: Preview | undefined;

const view = new EditorView({
    parent: editorPane,
    state: EditorState.create({
        extensions: [
            lineNumbers(),
            // VS Codeの中では、元に戻す操作はVS Code側の履歴に任せる
            ownHistory ? [history(), keymap.of(historyKeymap)] : [],
            fractionEditing(),
            EditorView.contentAttributes.of({ "aria-label": "コード" }),
            EditorView.updateListener.of((update) => {
                if (!update.docChanged) return;
                scheduleRun();
                const outside = update.transactions.some((tr) =>
                    tr.annotation(fromOutside)
                );
                if (outside) return;
                window.clearTimeout(sendTimer);
                sendTimer = window.setTimeout(send, SEND_DELAY);
            })
        ]
    })
});

function send() {
    window.clearTimeout(sendTimer);
    sendTimer = undefined;
    host.postMessage({
        type: "edit",
        text: view.state.doc.toString(),
        revision
    });
}

function receive(text: string) {
    window.clearTimeout(sendTimer);
    sendTimer = undefined;
    const change = diffText(view.state.doc.toString(), text);
    if (!change) return;
    const focused = view.dom.contains(document.activeElement);
    const inSlot = focused && !view.hasFocus;
    view.dispatch({
        changes: change,
        selection:
            focused && !inSlot
                ? { anchor: change.from + change.insert.length }
                : undefined,
        annotations: fromOutside.of(true)
    });
    // 編集中の枠が消えたときは、本文にカーソルを戻す
    if (inSlot && !view.dom.contains(document.activeElement)) {
        view.focus();
        view.dispatch({
            selection: { anchor: change.from + change.insert.length }
        });
    }
}

window.addEventListener("message", (event: MessageEvent<ToWebview>) => {
    // スケッチ (iframe) からのメッセージを、VS Codeからのものと取り違えない
    const frame = app.querySelector("iframe");
    if (frame && event.source === frame.contentWindow) return;
    const message = event.data;
    if (message.type === "update") {
        revision = message.revision;
        receive(message.text);
    } else if (message.type === "flush") {
        send();
        host.postMessage({ type: "flushed", id: message.id });
    }
});

function scheduleRun() {
    window.clearTimeout(runTimer);
    runTimer = window.setTimeout(run, RUN_DELAY);
}

function run() {
    window.clearTimeout(runTimer);
    const source = view.state.doc.toString();
    // 入力途中は、最後に動いた絵を残す
    if (!preview || hasPlaceholder(source)) return;
    try {
        new Function(source);
    } catch (error) {
        showError({ message: String(error), line: null });
        return;
    }
    preview.run(source);
}

let errorLine: number | null = null;
function showError(error: SketchError | null) {
    errorLine = error?.line ?? null;
    errorButton.hidden = !error;
    errorButton.disabled = errorLine === null;
    errorButton.textContent = error
        ? (errorLine ? `${errorLine}行目  ` : "") + error.message
        : "";
}

errorButton.addEventListener("click", () => {
    if (!errorLine || errorLine > view.state.doc.lines) return;
    view.focus();
    view.dispatch({
        selection: { anchor: view.state.doc.line(errorLine).from },
        scrollIntoView: true
    });
});
restart.addEventListener("click", run);

function resize(ratio: number) {
    const value = Math.round(Math.min(80, Math.max(20, ratio)));
    app.style.setProperty("--split", `${value}%`);
    divider.setAttribute("aria-valuenow", String(value));
}
divider.addEventListener("pointerdown", (event) => {
    divider.setPointerCapture(event.pointerId);
    app.classList.add("resizing");
});
divider.addEventListener("pointermove", (event) => {
    if (!divider.hasPointerCapture(event.pointerId)) return;
    const box = app.getBoundingClientRect();
    const stacked = box.width <= 640;
    resize(
        stacked
            ? ((event.clientY - box.top) / box.height) * 100
            : ((event.clientX - box.left) / box.width) * 100
    );
});
divider.addEventListener("lostpointercapture", () =>
    app.classList.remove("resizing")
);
divider.addEventListener("keydown", (event) => {
    const step = { ArrowLeft: -5, ArrowUp: -5, ArrowRight: 5, ArrowDown: 5 }[
        event.key
    ];
    if (!step) return;
    event.preventDefault();
    resize(Number(divider.getAttribute("aria-valuenow")) + step);
});

host.postMessage({ type: "ready" });
view.focus();

fetch(p5!)
    .then((response) => {
        if (!response.ok) throw new Error(String(response.status));
        return response.text();
    })
    .then((library) => {
        preview = new Preview(
            app.querySelector<HTMLElement>("#stage")!,
            library,
            nonce ?? "",
            showError
        );
        run();
    })
    .catch((error) =>
        showError({
            message: `p5.jsを読み込めませんでした: ${error}`,
            line: null
        })
    );
