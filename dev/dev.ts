import file from "../examples/ripple.js" with { type: "text" };
import type { FromWebview } from "../src/protocol";
import { pageBody } from "../src/webview/page";

// 拡張機能と同じく、改行を「\n」にそろえて渡す
const sample = file.replace(/\r\n/g, "\n");

/** VS Codeの代わりをする最小限の相手役 */
document.body.innerHTML = pageBody(
    'data-p5="/dist/p5.min.js" data-history="true"'
);
Object.assign(window, {
    saved: sample,
    acquireVsCodeApi: () => ({
        postMessage(message: FromWebview) {
            if (message.type === "ready") {
                window.postMessage({
                    type: "update",
                    text: sample,
                    revision: 1
                });
            }
            if (message.type === "edit") {
                Object.assign(window, { saved: message.text });
            }
        }
    })
});
new EventSource("/esbuild").addEventListener("change", () => location.reload());
