export interface TextChange {
    from: number;
    to: number;
    insert: string;
}

/** 前後の共通部分を除いた、最小の1か所の変更を返す */
export function diffText(before: string, after: string): TextChange | null {
    if (before === after) return null;
    const max = Math.min(before.length, after.length);
    let start = 0;
    while (start < max && before[start] === after[start]) start++;
    let end = 0;
    while (
        end < max - start &&
        before[before.length - 1 - end] === after[after.length - 1 - end]
    ) {
        end++;
    }
    return {
        from: start,
        to: before.length - end,
        insert: after.slice(start, after.length - end)
    };
}
