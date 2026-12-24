import { orderedEntries } from '$lib/bangumiUtils';
import { parseRow, rowMatchesLyric, splitNames } from './creditText';
import type { Credits } from './common';

/** rkgk 的参与标记 `(1)` / `(Tr 1,2)`，只属于编辑器写法，不进入单曲署名。 */
const PART_ANNOTATION = /\((?:Tr|tr|M|m)?\.? ?[0-9,.\- ]+\)\s*$/;

export interface DraftBaselineRow {
	text: string;
	raw: string | null;
}

export interface ParsedDraftRow {
	/** 文档内从 0 起的非空行序号。 */
	ordinal: number;
	/** CodeMirror 使用的从 0 起的物理行号。 */
	line: number;
	text: string;
	roleId: string;
	names: string[];
}

export interface DraftOrigin {
	baselineIndex: number;
	rowIndex: number | null;
	state: 'matched' | 'edited' | 'deleted';
}

export interface DraftAnalysis {
	rows: ParsedDraftRow[];
	origins: DraftOrigin[];
	/** 与当前非空行一一对应，供确认窗口标出改写或新增的行。 */
	rowStates: ('matched' | 'modified' | 'new')[];
	deleted: number[];
	changed: number;
	written: number;
	custom: number;
	nameless: number;
	flagged: number;
}

/** 一个职位行去掉参与标记后的规范署名。 */
export function parseDraftLine(text: string): { roleId: string; names: string[] } {
	const parsed = parseRow(text);
	return {
		roleId: parsed.roleId,
		names: parsed.names.flatMap((name) => splitNames(name.replace(PART_ANNOTATION, '')))
	};
}

export function parseDraftRows(text: string): ParsedDraftRow[] {
	const rows: ParsedDraftRow[] = [];
	text.split(/\r?\n/).forEach((source, line) => {
		const trimmed = source.trim();
		if (!trimmed) return;
		rows.push({ ordinal: rows.length, line, text: trimmed, ...parseDraftLine(trimmed) });
	});
	return rows;
}

export function draftDocumentFromTexts(lines: readonly string[]): string {
	return lines.map((line) => line.trim()).filter(Boolean).join('\n');
}

function signature(row: { roleId: string; names: string[] }): string {
	return `${row.roleId}\u0000${row.names.join('\u0001')}`;
}

/**
 * 对齐自动行与当前行：相同内容不算改动；夹在两段相同内容之间的不同行两两配成“修改”，
 * 多出来的自动行是删除，多出来的当前行是新增。这样把一行改成另一行只计一处改动。
 */
export function analyzeDraft(
	text: string,
	baseline: readonly DraftBaselineRow[],
	flags: readonly (string | null | undefined)[] = []
): DraftAnalysis {
	const rows = parseDraftRows(text);
	const baseSigs = baseline.map((row) => signature(parseDraftLine(row.text)));
	const rowSigs = rows.map(signature);
	const n = baseline.length;
	const m = rows.length;
	const lcs = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
	for (let i = n - 1; i >= 0; i--) {
		for (let j = m - 1; j >= 0; j--) {
			lcs[i][j] =
				baseSigs[i] === rowSigs[j]
					? Number(lcs[i + 1][j + 1]) + 1
					: Math.max(Number(lcs[i + 1][j]), Number(lcs[i][j + 1]));
		}
	}

	const origins = new Map<number, DraftOrigin>();
	const deleted: number[] = [];
	let changed = 0;
	const pairGap = (b0: number, b1: number, r0: number, r1: number) => {
		const paired = Math.min(b1 - b0, r1 - r0);
		for (let k = 0; k < paired; k++) {
			origins.set(b0 + k, { baselineIndex: b0 + k, rowIndex: r0 + k, state: 'edited' });
			changed++;
		}
		for (let k = paired; k < b1 - b0; k++) {
			const b = b0 + k;
			origins.set(b, { baselineIndex: b, rowIndex: null, state: 'deleted' });
			deleted.push(b);
			changed++;
		}
		changed += Math.max(0, r1 - r0 - paired);
	};

	const anchors: [number, number][] = [];
	let bi = 0;
	let ri = 0;
	while (bi < n && ri < m) {
		if (baseSigs[bi] === rowSigs[ri]) {
			anchors.push([bi, ri]);
			bi++;
			ri++;
		} else if (Number(lcs[bi + 1][ri]) >= Number(lcs[bi][ri + 1])) {
			bi++;
		} else {
			ri++;
		}
	}
	anchors.push([n, m]);

	let pb = 0;
	let pr = 0;
	for (const [ab, ar] of anchors) {
		pairGap(pb, ab, pr, ar);
		if (ab < n) {
			origins.set(ab, { baselineIndex: ab, rowIndex: ar, state: 'matched' });
			pb = ab + 1;
			pr = ar + 1;
		}
	}

	const ordered = [...origins.values()].sort((a, b) => a.baselineIndex - b.baselineIndex);
	const byRow = new Map(ordered.filter((origin) => origin.rowIndex != null).map((origin) => [origin.rowIndex!, origin]));
	const rowStates = rows.map((_, index) => {
		const origin = byRow.get(index);
		if (!origin) return 'new' as const;
		return origin.state === 'matched' ? ('matched' as const) : ('modified' as const);
	});
	return {
		rows,
		origins: ordered,
		rowStates,
		deleted,
		changed,
		written: rows.filter((row) => row.roleId && row.names.length > 0).length,
		custom: rows.filter((row) => row.roleId.startsWith('custom-') && row.names.length > 0).length,
		nameless: rows.filter((row) => row.names.length === 0).length,
		flagged: ordered.filter(
			(origin) => origin.state === 'matched' && Boolean(flags[origin.baselineIndex])
		).length
	};
}

export function creditsFromDraftText(text: string): Credits {
	const buckets: Credits = {};
	for (const row of parseDraftRows(text)) {
		if (!row.roleId || row.names.length === 0) continue;
		buckets[row.roleId] = Array.from(new Set([...(buckets[row.roleId] ?? []), ...row.names]));
	}
	const ordered: Credits = {};
	for (const [role, names] of orderedEntries(buckets)) ordered[role] = names;
	return ordered;
}

export function lyricToneForBaseline(analysis: DraftAnalysis, baselineIndex: number): 'matched' | 'edited' | 'deleted' {
	return (
		analysis.origins.find((origin) => origin.baselineIndex === baselineIndex)?.state ?? 'deleted'
	);
}

/** 当前编辑行对应的原歌词行；改写仍跟随原句，新增、空行或无对应歌词返回 null。 */
export function lyricIndexForEditorLine(
	analysis: DraftAnalysis,
	baseline: readonly DraftBaselineRow[],
	lyric: readonly string[],
	editorLine: number
): number | null {
	const row = analysis.rows.find((item) => item.line === editorLine);
	if (!row) return null;
	const origin = analysis.origins.find((item) => item.rowIndex === row.ordinal);
	if (!origin) return null;
	const raw = baseline[origin.baselineIndex]?.raw;
	if (!raw) return null;
	const index = lyric.findIndex((line) => rowMatchesLyric(raw, line));
	return index < 0 ? null : index;
}

/**
 * 恢复缺失的自动行：插回它原来前后相邻自动行之间；若两侧都已没有对应行，放到文档末尾。
 * 返回新的完整文本与插入后的从 0 起行号。
 */
export function restoreDraftLine(
	text: string,
	baselineIndex: number,
	baseline: readonly DraftBaselineRow[],
	analysis: DraftAnalysis = analyzeDraft(text, baseline)
): { text: string; line: number } {
	const source = text.split(/\r?\n/);
	const origin = analysis.origins.find((item) => item.baselineIndex === baselineIndex);
	if (origin?.rowIndex != null) return { text, line: analysis.rows[origin.rowIndex].line };

	let anchor: ParsedDraftRow | undefined;
	let after = true;
	for (const other of analysis.origins) {
		if (other.rowIndex == null) continue;
		if (other.baselineIndex < baselineIndex) {
			anchor = analysis.rows[other.rowIndex];
			after = true;
		} else if (other.baselineIndex > baselineIndex && !anchor) {
			anchor = analysis.rows[other.rowIndex];
			after = false;
			break;
		}
	}

	let line: number;
	if (anchor) {
		line = anchor.line + (after ? 1 : 0);
	} else {
		while (source.length > 1 && source[source.length - 1] === '') source.pop();
		line = source.length === 1 && source[0] === '' ? 0 : source.length;
	}
	if (source.length === 1 && source[0] === '' && line === 0) source.splice(0, 1);
	source.splice(line, 0, baseline[baselineIndex].text.trim());
	return { text: source.join('\n'), line };
}

export function applyDraftLineEdit(text: string, line: number, next: string): string {
	const source = text.split(/\r?\n/);
	while (source.length <= line) source.push('');
	source[line] = next;
	return source.join('\n');
}

/** 把一份规则草稿写成带当前曲目参与标记的 rkgk 文本。 */
export function annotateDraftText(text: string, trackNumber: number): string {
	return parseDraftRows(text)
		.map(
			(row) =>
				`${row.roleId}：${row.names.map((name) => `${name}(${trackNumber})`).join('、')}`
		)
		.join('\n');
}