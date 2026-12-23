import { randomBytes } from "node:crypto";
import * as vscode from "vscode";
import { diffText } from "./diff";
import type { FromWebview, ToWebview } from "./protocol";
import { pageBody } from "./webview/page";

const VIEW_TYPE = "p5math.editor";
const FLUSH_TIMEOUT = 1000;

export function activate(context: vscode.ExtensionContext) {
    const openWith = (viewType: string) => (uri?: vscode.Uri) => {
        const target = uri ?? activeUri();
        if (!target) return;
        return vscode.commands.executeCommand(
            "vscode.openWith",
            target,
            viewType
        );
    };
    context.subscriptions.push(
        vscode.commands.registerCommand("p5math.open", openWith(VIEW_TYPE)),
        vscode.commands.registerCommand("p5math.openText", openWith("default")),
        vscode.window.registerCustomEditorProvider(
            VIEW_TYPE,
            new FractionEditorProvider(context.extensionUri),
            { webviewOptions: { retainContextWhenHidden: true } }
        )
    );
}

function activeUri(): vscode.Uri | undefined {
    const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    if (
        input instanceof vscode.TabInputText ||
        input instanceof vscode.TabInputCustom
    ) {
        return input.uri;
    }
    return undefined;
}

/** 画面側は改行を「\n」だけで扱う */
const readText = (document: vscode.TextDocument) =>
    document.getText().replace(/\r\n/g, "\n");

function positionAt(text: string, offset: number): vscode.Position {
    const before = text.slice(0, offset);
    const lineStart = before.lastIndexOf("\n") + 1;
    return new vscode.Position(
        before.split("\n").length - 1,
        offset - lineStart
    );
}

class FractionEditorProvider implements vscode.CustomTextEditorProvider {
    constructor(private readonly root: vscode.Uri) {}

    resolveCustomTextEditor(
        document: vscode.TextDocument,
        panel: vscode.WebviewPanel
    ) {
        const { webview } = panel;
        webview.options = {
            enableScripts: true,
            localResourceRoots: [vscode.Uri.joinPath(this.root, "dist")]
        };
        const post = (message: ToWebview) => webview.postMessage(message);

        let revision = 0;
        /** 画面に表示されているはずの本文 */
        let shown: string | null = null;
        let queue: Promise<unknown> = Promise.resolve();
        let flushId = 0;
        const flushes = new Map<number, () => void>();

        const sendUpdate = () => {
            shown = readText(document);
            post({ type: "update", text: shown, revision: ++revision });
        };

        const applyEdit = async (text: string, base: number) => {
            // 行き違いで古くなった編集は、外からの変更を消さないよう捨てる
            if (base !== revision) return;
            const current = readText(document);
            const change = diffText(current, text);
            shown = text;
            if (!change) return;
            const edit = new vscode.WorkspaceEdit();
            edit.replace(
                document.uri,
                new vscode.Range(
                    positionAt(current, change.from),
                    positionAt(current, change.to)
                ),
                change.insert
            );
            if (!(await vscode.workspace.applyEdit(edit))) sendUpdate();
        };

        const flush = () =>
            new Promise<void>((resolve) => {
                const id = ++flushId;
                const finish = () => {
                    clearTimeout(timer);
                    flushes.delete(id);
                    resolve(queue.then(() => undefined));
                };
                const timer = setTimeout(finish, FLUSH_TIMEOUT);
                flushes.set(id, finish);
                post({ type: "flush", id });
            });

        const subscriptions = [
            webview.onDidReceiveMessage((message: FromWebview) => {
                if (message.type === "ready") sendUpdate();
                if (message.type === "edit") {
                    queue = queue.then(() =>
                        applyEdit(message.text, message.revision)
                    );
                }
                if (message.type === "flushed") flushes.get(message.id)?.();
            }),
            vscode.workspace.onDidChangeTextDocument((event) => {
                if (event.document !== document || shown === null) return;
                if (readText(document) !== shown) sendUpdate();
            }),
            vscode.workspace.onWillSaveTextDocument((event) => {
                if (event.document !== document || !panel.visible) return;
                event.waitUntil(flush());
            })
        ];
        panel.onDidDispose(() => {
            for (const s of subscriptions) s.dispose();
        });
        webview.html = this.html(webview);
    }

    private html(webview: vscode.Webview): string {
        const nonce = randomBytes(16).toString("hex");
        const asset = (name: string) =>
            webview.asWebviewUri(vscode.Uri.joinPath(this.root, "dist", name));
        const source = webview.cspSource;
        // プレビューのiframeにも引き継がれる。スケッチから外部への通信は許可しない
        const csp = [
            "default-src 'none'",
            `script-src 'nonce-${nonce}' 'unsafe-eval'`,
            `style-src ${source} 'unsafe-inline'`,
            `font-src ${source} data:`,
            "img-src data: blob:",
            "media-src data: blob:",
            `connect-src ${source} data: blob:`
        ].join("; ");
        return `<!doctype html>
<html lang="ja"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<link rel="stylesheet" href="${asset("webview.css")}">
</head><body>
${pageBody(`data-p5="${asset("p5.min.js")}" data-nonce="${nonce}"`)}
<script nonce="${nonce}" src="${asset("webview.js")}"></script>
</body></html>`;
    }
}
