export type WikiSourceFieldValue = string | [string, string][];

export interface WikiSourceFieldEdit {
    text: string;
    found: boolean;
    changed: boolean;
}

function fieldKey(line: string): string | null {
    const plain = line.endsWith('\r') ? line.slice(0, -1) : line;
    const match = /^\|([^=]+)=/.exec(plain);
    return match ? match[1].trim() : null;
}

function fieldBlockEnd(lines: string[], start: number): number {
    const header = lines[start].replace(/\r$/, '');
    const value = header.slice(header.indexOf('=') + 1).trim();
    if (value !== '{') return start;

    // 按字段语法找收尾行，不数项目值里的括号，也不把模板最后的 }} 当成数组结尾。
    for (let i = start + 1; i < lines.length - 1; i++) {
        if (lines[i].trimStart().startsWith('}')) return i;
    }
    return start;
}

function fieldLines(key: string, value: WikiSourceFieldValue, eol: string): string[] {
    if (typeof value === 'string') return [`|${key}= ${value}${eol}`];
    return [
        `|${key}= {${eol}`,
        ...value.map(([label, item]) => `[${label}|${item}]${eol}`),
        `}${eol}`,
    ];
}

function localEol(lines: string[]): string {
    return lines.some((line) => line.endsWith('\r')) ? '\r' : '';
}

function replaceLines(lines: string[], key: string, value: WikiSourceFieldValue): boolean {
    const eol = localEol(lines);
    const replacement = fieldLines(key, value, eol);
    const index = lines.findIndex((line) => fieldKey(line) === key);
    if (index === -1) {
        lines.splice(Math.max(0, lines.length - 1), 0, ...replacement);
        return true;
    }

    const end = fieldBlockEnd(lines, index);
    if (end === index && lines[index] === replacement[0]) return false;
    lines.splice(index, end - index + 1, ...replacement);
    return true;
}

/** 只改源码中的目标字段块；不解析模板，也不格式化其他字段。 */
export function editWikiSourceField(
    text: string,
    key: string,
    value: WikiSourceFieldValue,
    { editOnly = false }: { editOnly?: boolean } = {}
): WikiSourceFieldEdit {
    const lines = text.split('\n');
    const found = lines.some((line) => fieldKey(line) === key);
    if (!found && editOnly) return { text, found, changed: false };
    const changed = replaceLines(lines, key, value);
    return { text: changed ? lines.join('\n') : text, found, changed };
}

/**
 * 源码模式的批量字段同步：已有字段整块替换，缺失字段写在模板收尾前；
 * 已取消的自定义行连同它的多行数组块一起移除。
 */
export function editWikiSourceFields(
    text: string,
    entries: ReadonlyArray<readonly [string, string]>,
    removeKeys: Iterable<string> = []
): string {
    const lines = text.split('\n');
    let changed = false;

    for (const key of [...removeKeys]) {
        for (let i = 0; i < lines.length; ) {
            if (fieldKey(lines[i]) !== key) {
                i++;
                continue;
            }
            const end = fieldBlockEnd(lines, i);
            lines.splice(i, end - i + 1);
            changed = true;
        }
    }

    for (const [key, value] of entries) {
        if (!value && !lines.some((line) => fieldKey(line) === key)) continue;
        changed = replaceLines(lines, key, value) || changed;
    }

    return changed ? lines.join('\n') : text;
}
