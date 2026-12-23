export type ToWebview =
    /** 画面の外で変わった本文。revisionはこの種の変更の通し番号 */
    | { type: "update"; text: string; revision: number }
    /** 保存の前に、未送信の編集を送るよう求める */
    | { type: "flush"; id: number };

export type FromWebview =
    | { type: "ready" }
    | { type: "edit"; text: string; revision: number }
    | { type: "flushed"; id: number };
