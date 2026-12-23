/** 确认窗口的整行批量修改。只比较当前文本，不推测相近的人名或职位。 */

export interface GlobalEditRow {
	id: number;
	text: string;
	auto: string | null;
	raw: string | null;
}

export interface GlobalEditDeletedRow {
	id: number;
	text: string;
	raw: string | null;
	pos: number;
}

export interface GlobalEditSection {
	title: string;
	isAlbum?: boolean;
	rows: GlobalEditRow[];
	deleted: GlobalEditDeletedRow[];
}

export interface GlobalReplaceChange {
	sectionIndex: number;
	rowId: number;
	before: string;
	after: string;
}

export interface GlobalReplaceDeletedChange {
	sectionIndex: number;
	deletedId: number;
	before: string;
	after: string;
}

export interface GlobalReplaceSkip {
	sectionIndex: number;
	rowId: number;
	text: string;
}

export interface GlobalReplacePlan {
	find: string;
	replace: string;
	changes: GlobalReplaceChange[];
	deletedChanges: GlobalReplaceDeletedChange[];
	skipped: GlobalReplaceSkip[];
	affectedTracks: string[];
}

export interface GlobalReplaceUndo {
	rows: GlobalReplaceChange[];
	deleted: GlobalReplaceDeletedChange[];
}

function activeTrackSections(sections: readonly GlobalEditSection[]): [GlobalEditSection, number][] {
	return sections.flatMap((section, index) => (section.isAlbum ? [] : [[section, index] as [GlobalEditSection, number]]));
}

function findSourceBaseline(sections: readonly GlobalEditSection[], sourceRowId: number | undefined): string | null {
	if (sourceRowId === undefined) return null;
	for (const [section] of activeTrackSections(sections)) {
		const source = section.rows.find((row) => row.id === sourceRowId);
		if (source) return source.auto === null ? null : source.auto.trim();
	}
	return null;
}

export function previewGlobalReplace(
	sections: readonly GlobalEditSection[],
	findText: string,
	replaceText: string,
	sourceRowId?: number
): GlobalReplacePlan {
	const find = findText.trim();
	const replace = replaceText.trim();
	const plan: GlobalReplacePlan = {
		find,
		replace,
		changes: [],
		deletedChanges: [],
		skipped: [],
		affectedTracks: []
	};
	if (!find || !replace || find === replace) return plan;

	const baseline = findSourceBaseline(sections, sourceRowId);
	const affected = new Set<number>();
	for (const [section, sectionIndex] of activeTrackSections(sections)) {
		for (const row of section.rows) {
			const current = row.text.trim();
			if (row.auto !== null && current === find) {
				plan.changes.push({ sectionIndex, rowId: row.id, before: row.text, after: replace });
				affected.add(sectionIndex);
				continue;
			}
			if (
				row.auto !== null &&
				row.id !== sourceRowId &&
				baseline !== null &&
				row.auto.trim() === baseline &&
				current !== replace
			) {
				plan.skipped.push({ sectionIndex, rowId: row.id, text: row.text });
			}
		}
		for (const entry of section.deleted) {
			if (entry.text.trim() === find) {
				plan.deletedChanges.push({
					sectionIndex,
					deletedId: entry.id,
					before: entry.text,
					after: replace
				});
			}
		}
	}
	plan.affectedTracks = [...affected].map((index) => sections[index].title);
	return plan;
}

export function applyGlobalReplace(
	sections: GlobalEditSection[],
	plan: GlobalReplacePlan
): GlobalReplaceUndo | null {
	if (plan.changes.length === 0 && plan.deletedChanges.length === 0) return null;

	for (const change of plan.changes) {
		const row = sections[change.sectionIndex]?.rows.find((item) => item.id === change.rowId);
		if (row && row.text.trim() === plan.find) row.text = change.after;
	}
	for (const change of plan.deletedChanges) {
		const entry = sections[change.sectionIndex]?.deleted.find((item) => item.id === change.deletedId);
		if (entry && entry.text.trim() === plan.find) entry.text = change.after;
	}
	return { rows: plan.changes.map((change) => ({ ...change })), deleted: plan.deletedChanges.map((change) => ({ ...change })) };
}

export function undoGlobalReplace(sections: GlobalEditSection[], undo: GlobalReplaceUndo): void {
	for (const change of undo.rows) {
		const row = sections[change.sectionIndex]?.rows.find((item) => item.id === change.rowId);
		if (row && row.text.trim() === change.after.trim()) row.text = change.before;
	}
	for (const change of undo.deleted) {
		const entry = sections[change.sectionIndex]?.deleted.find((item) => item.id === change.deletedId);
		if (entry && entry.text.trim() === change.after.trim()) entry.text = change.before;
	}
}