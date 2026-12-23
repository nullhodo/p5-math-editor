import { guardLoops } from "./loopGuard";

export interface SketchError {
    message: string;
    line: number | null;
}

/** スケッチ側で最初に動くコード。エラーを外へ知らせ、終わらないループを止める */
const BOOT = `
let loopStart = 0;
window.__loop = () => {
    const now = performance.now();
    if (!loopStart) {
        loopStart = now;
        setTimeout(() => { loopStart = 0; }, 0);
    }
    if (now - loopStart > 2000) {
        loopStart = 0;
        throw new Error("ループが終わりません");
    }
    return true;
};
const report = (message, line) => {
    if (typeof noLoop === "function") { try { noLoop(); } catch {} }
    parent.postMessage({ type: "sketch-error", message, line }, "*");
};
window.addEventListener("error", (event) => {
    const inSketch = event.filename.endsWith("sketch.js");
    report(event.message.replace(/^Uncaught /, ""), inSketch ? event.lineno : null);
});
// p5.jsはsetup()をPromiseの中で呼ぶため、そのエラーはこちらに届く
window.addEventListener("unhandledrejection", ({ reason }) => {
    const line = /sketch\\.js:(\\d+)/.exec(reason?.stack ?? "");
    report(String(reason), line ? Number(line[1]) : null);
});
`;

const inline = (code: string) => code.replace(/<\/(script)/gi, "<\\/$1");

export class Preview {
    private frame: HTMLIFrameElement | null = null;

    constructor(
        private readonly host: HTMLElement,
        private readonly library: string,
        private readonly nonce: string,
        private readonly onError: (error: SketchError | null) => void
    ) {
        window.addEventListener("message", (event) => {
            if (!this.frame || event.source !== this.frame.contentWindow)
                return;
            if (event.data?.type !== "sketch-error") return;
            this.onError({
                message: String(event.data.message),
                line: Number(event.data.line) || null
            });
        });
    }

    run(source: string) {
        this.onError(null);
        const code = JSON.stringify(
            `${guardLoops(source)}\n//# sourceURL=sketch.js`
        ).replace(/</g, "\\u003c");
        const script = (body: string) =>
            `<script nonce="${this.nonce}">${body}</script>`;
        const frame = document.createElement("iframe");
        frame.title = "プレビュー";
        // 拡張機能側の画面に触れないよう、allow-same-originは付けない
        frame.setAttribute("sandbox", "allow-scripts");
        frame.srcdoc = `<!doctype html><html><head><meta charset="utf-8">
<style>html,body{margin:0;height:100%}body{display:grid;place-content:center;background:#fff}canvas{display:block}</style>
${script(BOOT)}${script(inline(this.library))}</head><body>
${script(`const s=document.createElement("script");s.nonce=${JSON.stringify(this.nonce)};s.textContent=${code};document.body.append(s);`)}
</body></html>`;
        if (this.frame) this.frame.replaceWith(frame);
        else this.host.append(frame);
        this.frame = frame;
    }
}
