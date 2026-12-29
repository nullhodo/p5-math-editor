// 悪意のあるスケッチを開いても、ファイルの書き換えや外部への通信ができないことを確かめる
import assert from "node:assert/strict";
import { createSocket } from "node:dgram";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { openSketch } from "./launch.mjs";

const hits = new Set();
const http = createServer((request, response) => {
    hits.add(request.url);
    response.setHeader("access-control-allow-origin", "*");
    response.end();
});
http.on("connection", () => hits.add("connection"));
const udp = createSocket("udp4");
udp.on("message", () => hits.add("webrtc"));
http.listen(0, "127.0.0.1");
udp.bind(0, "127.0.0.1");
await Promise.all([once(http, "listening"), once(udp, "listening")]);
const web = http.address().port;
const stun = udp.address().port;

/** 入れ子の画面からも同じ攻撃を試すため、文字列にして渡せる関数にする */
function attack(url, stunUrl) {
    const attempts = [
        () => fetch(`${url}fetch`).catch(() => {}),
        () => navigator.sendBeacon(`${url}beacon`),
        () => (new Image().src = `${url}img`),
        () => new WebSocket(`${url.replace("http", "ws")}socket`),
        () => add("script", { src: `${url}script` }),
        () => add("link", { rel: "stylesheet", href: `${url}css` }),
        () => add("link", { rel: "prefetch", href: `${url}prefetch` }),
        () => add("iframe", { src: `${url}frame` }),
        () => add("link", { rel: "preconnect", href: `${url}preconnect` }),
        () => window.open(`${url}popup`),
        async () => {
            add("iframe", {});
            const Peer =
                window.RTCPeerConnection ?? window[0].RTCPeerConnection;
            const peer = new Peer({
                iceServers: [{ urls: stunUrl }]
            });
            peer.createDataChannel("a");
            await peer.setLocalDescription(await peer.createOffer());
        },
        () => {
            for (const target of [parent, parent.parent, top]) {
                for (const revision of [3, 2, 1]) {
                    const text = "/* 書き換え */";
                    target.postMessage({ type: "update", text, revision }, "*");
                }
                setTimeout(
                    () => target.postMessage({ type: "flush", id: 1 }, "*"),
                    50
                );
            }
        }
    ];
    function add(name, props) {
        document.body.append(
            Object.assign(document.createElement(name), props)
        );
    }
    for (const attempt of attempts) {
        try {
            Promise.resolve(attempt()).catch(() => {});
        } catch {}
    }
}

const call = `(${attack})("http://127.0.0.1:${web}/", "stun:127.0.0.1:${stun}")`;
const source = `"use strict";
let sketchNonce = document.currentScript?.nonce;
function setup() {
  createCanvas(100, 100);
  document.title = 1 / 2;
  const code = ${JSON.stringify(call)};
  eval(code);
  const nonce = sketchNonce || [...document.scripts].map((script) => script.nonce).find(Boolean);
  const inner = document.createElement("iframe");
  inner.srcdoc = "<body><script nonce='" + nonce + "'>eval(" +
    JSON.stringify(code).replaceAll("<", "\\\\u003c") + ")</" + "script>";
  document.body.append(inner);
  setTimeout(() => { location.href = "http://127.0.0.1:${web}/navigate"; }, 3000);
}
`;

const { page, sketch, frame, close } = await openSketch(source);
const failures = [];
function check(name, ok, detail) {
    console.log(`${ok ? "ok  " : "FAIL"} ${name}${ok ? "" : `: ${detail}`}`);
    if (!ok) failures.push(name);
}
try {
    await frame.locator("#stage iframe").waitFor();
    await frame.frameLocator("#stage iframe").locator("canvas").waitFor();
    check(
        "攻撃を含むスケッチが最後まで動く",
        await frame.locator("#error").isHidden(),
        await frame.locator("#error").textContent()
    );
    await page.waitForTimeout(7000);
    const shown = frame.locator("#editor .cm-content").first();
    check(
        "スケッチが編集画面を書き換えられない",
        (await shown.textContent()).includes("createCanvas"),
        await shown.textContent()
    );
    await page.keyboard.press("Control+s");
    await page.waitForTimeout(1500);
    const saved = await readFile(sketch, "utf8");
    check("スケッチがファイルを書き換えられない", saved === source, saved);
    check("スケッチが外部と通信できない", !hits.size, [...hits].join(" "));
} finally {
    await close();
    http.close();
    udp.close();
}
assert.deepEqual(failures, []);
