import { copyFile, mkdir } from "node:fs/promises";
import * as esbuild from "esbuild";

const mode = process.argv[2];
const develop = mode === "--serve" || mode === "--watch";
const common = {
    bundle: true,
    minify: !develop,
    sourcemap: develop ? "inline" : false,
    logLevel: "info"
};

await mkdir("dist", { recursive: true });
await copyFile("node_modules/p5/lib/p5.min.js", "dist/p5.min.js");

const extension = {
    ...common,
    entryPoints: { extension: "src/extension.ts" },
    outdir: "dist",
    platform: "node",
    format: "cjs",
    target: "node20",
    external: ["vscode"]
};
const webview = {
    ...common,
    entryPoints: { webview: "src/webview/main.ts" },
    outdir: "dist",
    format: "iife",
    target: "es2022"
};

if (mode === "--serve") {
    const context = await esbuild.context({
        ...webview,
        entryPoints: { ...webview.entryPoints, dev: "dev/dev.ts" }
    });
    await context.watch();
    const { port } = await context.serve({
        servedir: ".",
        // プロジェクト全体を配信するので、ほかの機器には公開しない
        host: "127.0.0.1",
        port: 5178
    });
    console.log(`http://localhost:${port}/dev/`);
} else if (mode === "--watch") {
    for (const options of [extension, webview]) {
        await (await esbuild.context(options)).watch();
    }
} else {
    await Promise.all([esbuild.build(extension), esbuild.build(webview)]);
}
