import { parser } from "@lezer/javascript";

/**
 * 終わらないループで画面が固まらないよう、繰り返しの条件に監視を挟む。
 * 改行は足さないので、エラーの行番号は元のコードと一致する
 */
export function guardLoops(source: string): string {
    const inserts: { at: number; text: string }[] = [];
    parser.parse(source).iterate({
        enter(ref) {
            const node = ref.node;
            if (ref.name === "WhileStatement" || ref.name === "DoStatement") {
                const condition = node.getChild("ParenthesizedExpression");
                if (!condition) return;
                inserts.push({ at: condition.from + 1, text: "__loop()&&(" });
                inserts.push({ at: condition.to - 1, text: ")" });
            }
            if (ref.name === "ForSpec") {
                const range = forCondition(source, node.from, node.to);
                if (!range) return;
                if (!source.slice(range.from, range.to).trim()) {
                    inserts.push({ at: range.from, text: "__loop()" });
                } else {
                    inserts.push({ at: range.from, text: "__loop()&&(" });
                    inserts.push({ at: range.to, text: ")" });
                }
            }
        }
    });
    let result = source;
    // 同じ位置への挿入は起きないため、後ろから順に入れるだけでよい
    for (const { at, text } of inserts.sort((a, b) => b.at - a.at)) {
        result = result.slice(0, at) + text + result.slice(at);
    }
    return result;
}

/** for (初期化; 条件; 更新) の条件の範囲。for-of と for-in は null */
function forCondition(source: string, from: number, to: number) {
    const semicolons: number[] = [];
    parser.parse(source).iterate({
        from,
        to,
        enter(node) {
            if (node.name !== ";") return;
            if (node.from < from || node.to > to) return;
            const parent = node.node.parent;
            const owner = parent?.name === "ForSpec" ? parent : parent?.parent;
            if (owner?.name === "ForSpec" && owner.from === from) {
                semicolons.push(node.from);
            }
        }
    });
    if (semicolons.length !== 2) return null;
    return { from: semicolons[0] + 1, to: semicolons[1] };
}
