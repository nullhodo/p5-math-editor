/** VS Codeの中と開発用ページで共通の画面の骨組み */
export function pageBody(attributes: string): string {
    return `<main id="app" ${attributes}>
<div id="editor"></div>
<div id="divider" role="separator" tabindex="0" aria-label="コードとプレビューの境界" aria-valuemin="20" aria-valuemax="80" aria-valuenow="58"></div>
<section id="preview" aria-label="プレビュー">
<div id="stage"></div>
<button id="restart" type="button" aria-label="最初から実行" title="最初から実行"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="square" aria-hidden="true"><path d="M19 12a7 7 0 1 1-2.1-5"/><path d="M19 3v5h-5"/></svg></button>
<button id="error" type="button" hidden aria-live="polite"></button>
</section>
</main>`;
}
