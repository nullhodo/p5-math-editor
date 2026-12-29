import {
    copyFile,
    mkdir,
    readdir,
    readFile,
    writeFile
} from "node:fs/promises";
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
    const results = await Promise.all(
        [extension, webview].map((options) =>
            esbuild.build({ ...options, metafile: true })
        )
    );
    await writeFile("dist/licenses.txt", await collectLicenses(results));
}

/** 出力に含まれるパッケージを調べ、ライセンスの全文を1つにまとめる */
async function collectLicenses(results) {
    const folders = new Set();
    for (const { metafile } of results) {
        for (const file of Object.keys(metafile.inputs)) {
            const match = /^.*node_modules\/(@[^/]+\/)?[^/]+/.exec(file);
            if (match) folders.add(match[0]);
        }
    }
    const texts = [];
    for (const folder of folders) {
        const info = JSON.parse(
            await readFile(`${folder}/package.json`, "utf8")
        );
        const file = (await readdir(folder)).find((f) =>
            /^licen[cs]e/i.test(f)
        );
        if (!file) throw new Error(`${info.name} のライセンスが見つからない`);
        const text = await readFile(`${folder}/${file}`, "utf8");
        texts.push(`${info.name} ${info.version}\n\n${text.trim()}\n`);
    }
    return texts.sort().join(`\n${"-".repeat(72)}\n\n`);
}
