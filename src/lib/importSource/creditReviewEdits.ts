/** 确认窗口的全局字面片段查找。只返回拟修改，真实草稿仅在用户执行替换时更新。 */

export interface LiteralSourceTrack {
	key: string | number;
	title: string;
	text: string;
	isAlbum?: boolean;
}

export interface LiteralLineHit {
	line: number;
	before: string;
	after: string;
	occurrences: number;
}

export interface LiteralTrackChange {
	key: string | number;
	title: string;
	before: string;
	after: string;
	hits: LiteralLineHit[];
	totalAfter: string;
}

export interface LiteralReplacePreview {
	find: string;
	replace: string;
	caseSensitive: boolean;
	tracks: LiteralTrackChange[];
	hitLines: number;
	hitOccurrences: number;
}

function escapeLiteral(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function replaceLiteralInText(
	text: string,
	find: string,
	replace: string,
	caseSensitive = false
): { text: string; hits: LiteralLineHit[] } {
	if (!find) return { text, hits: [] };
	const pattern = new RegExp(escapeLiteral(find), caseSensitive ? 'g' : 'gi');
	const lines = text.split('\n');
	const hits: LiteralLineHit[] = [];
	const next = lines.map((before, line) => {
		let occurrences = 0;
		const after = before.replace(pattern, () => {
			occurrences++;
			return replace;
		});
		if (occurrences === 0 || after === before) return before;
		hits.push({ line, before, after, occurrences });
		return after;
	});
	return { text: occurrencesChanged(next, lines) ? next.join('\n') : text, hits };
}

function occurrencesChanged(next: string[], lines: string[]): boolean {
	return next.some((line, i) => line !== lines[i]);
}

/** 仅拟预览：跳过专辑节，不改传入的草稿。同一行多处命中按一行计。 */
export function previewLiteralReplace(
	tracks: readonly LiteralSourceTrack[],
	find: string,
	replace: string,
	caseSensitive = false
): LiteralReplacePreview {
	const preview: LiteralReplacePreview = {
		find,
		replace,
		caseSensitive,
		tracks: [],
		hitLines: 0,
		hitOccurrences: 0
	};
	if (!find) return preview;
	for (const track of tracks) {
		if (track.isAlbum) continue;
		const { text: totalAfter, hits } = replaceLiteralInText(track.text, find, replace, caseSensitive);
		if (hits.length === 0) continue;
		preview.tracks.push({
			key: track.key,
			title: track.title,
			before: track.text,
			after: totalAfter,
			hits,
			totalAfter
		});
		preview.hitLines += hits.length;
		preview.hitOccurrences += hits.reduce((sum, hit) => sum + hit.occurrences, 0);
	}
	return preview;
}

export type LiteralReplaceUndo = Map<string | number, { before: string; after: string }>;

/** 只提交指定曲目的拟值；若草稿在预览后被别处改过，不覆盖新内容。 */
export function applyLiteralReplace(
	drafts: Map<string | number, string>,
	plan: Pick<LiteralTrackChange, 'key' | 'before' | 'after'>[],
	keys?: ReadonlySet<string | number>
): LiteralReplaceUndo {
	const undo: LiteralReplaceUndo = new Map();
	for (const change of plan) {
		if (keys && !keys.has(change.key)) continue;
		if (drafts.get(change.key) !== change.before) continue;
		drafts.set(change.key, change.after);
		undo.set(change.key, { before: change.before, after: change.after });
	}
	return undo;
}

export function undoLiteralReplace(drafts: Map<string | number, string>, undo: LiteralReplaceUndo): void {
	for (const [key, change] of undo) {
		if (drafts.get(key) === change.after) drafts.set(key, change.before);
	}
}