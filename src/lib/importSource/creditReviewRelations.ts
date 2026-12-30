import type { Staff } from '$lib/db';
import { orderedEntries } from '$lib/bangumiUtils';
import type { Credits } from './common';
import { creatorUnitNames, isComposedName } from '../../routes/artistJoiner';
import { circleHeadNames } from '../../routes/circleCredit';
import { groupMemberNames } from '../../routes/groupCredit';
import { starringCvNames } from '../../routes/starringCredit';
import { Match } from '../../routes/disambiguation';

export type RelationState = 'linked' | 'none' | 'conflict' | 'removed';
export const RELATION_STATES: RelationState[] = ['linked', 'none', 'conflict', 'removed'];

export interface RelationEntry {
	name: string;
	state: RelationState;
	match?: Match;
	staff?: Staff;
	candidates: Staff[];
}

export interface WikiPreviewRow {
	roleId: string;
	names: string[];
}

function asCreatorRecords(credits: Credits): Record<string, Record<string, unknown>> {
	return Object.fromEntries(
		Object.entries(credits).map(([role, names]) => [
			role,
			Object.fromEntries(names.map((name) => [name, {}]))
		])
	);
}

/** 与 Release.assignRelaMap 的人物池同源：原署名、连接词单元、角色曲声优、社团标注左边的人名。 */
export function collectRelationNames(credits: Credits, useArtistJoiners = true): string[] {
	const records = asCreatorRecords(credits);
	return Array.from(
		new Set(
			[
				...Object.values(credits).flat(),
				...creatorUnitNames(records, { artistRole: '艺术家', useArtistJoiners }),
				...starringCvNames(records),
				...circleHeadNames(records),
				...groupMemberNames(records)
			].filter((name) => name.trim() !== '')
		)
	);
}

/** 当前曲目人物带上真正显示的人名；组合写法由各单元单独出现，整体不重复显示。 */
export function collectTrackRelationNames(credits: Credits, useArtistJoiners = true): string[] {
	return collectRelationNames(credits, useArtistJoiners).filter((name) => !isComposedName(name));
}

export function resolveRelationState(
	name: string,
	candidates: readonly Staff[],
	removed: ReadonlySet<string>,
	dupResolution: ReadonlyMap<string, number>
): { state: RelationState; match?: Match; staff?: Staff } {
	if (removed.has(name)) return { state: 'removed' };
	if (!candidates.length) return { state: 'none', match: Match.None };
	if (candidates.length === 1) return { state: 'linked', match: Match.OK, staff: candidates[0] };
	const index = dupResolution.get(name);
	if (index !== undefined && candidates[index]) {
		return { state: 'linked', match: Match.ConflictResolved, staff: candidates[index] };
	}
	return { state: 'conflict', match: Match.Conflict };
}

export function buildRelationEntries(
	names: readonly string[],
	candidatesByName: ReadonlyMap<string, readonly Staff[]>,
	removed: ReadonlySet<string>,
	dupResolution: ReadonlyMap<string, number>
): RelationEntry[] {
	return names.map((name) => {
		const candidates = [...(candidatesByName.get(name) ?? [])];
		const resolved = resolveRelationState(name, candidates, removed, dupResolution);
		return { name, candidates, ...resolved };
	});
}

export function countRelationStates(entries: readonly RelationEntry[]): Record<RelationState, number> {
	const counts: Record<RelationState, number> = { linked: 0, none: 0, conflict: 0, removed: 0 };
	for (const entry of entries) counts[entry.state]++;
	return counts;
}

export function filterRelationEntries(
	entries: readonly RelationEntry[],
	filter: RelationState | null
): RelationEntry[] {
	return filter ? entries.filter((entry) => entry.state === filter) : [...entries];
}

/** 一条署名在关联池里实际对应哪些人名（社团只取左边，角色曲只取声优，连接词拆成单元）。 */
export function creditNameRelationKeys(name: string): string[] {
	return collectRelationNames({ 署名: [name] });
}

/** 拟写入的维基文本。按规范职位顺序排列；非空筛选只保留包含该状态姓名的行。 */
export function buildWikiPreviewRows(
	credits: Credits,
	entries: readonly RelationEntry[],
	filter: RelationState | null = null
): WikiPreviewRow[] {
	const byName = new Map(entries.map((entry) => [entry.name, entry]));
	const rows: WikiPreviewRow[] = [];
	for (const [roleId, names] of orderedEntries(credits)) {
		if (!names.length) continue;
		if (filter) {
			const hasMatch = names.some((name) =>
				creditNameRelationKeys(name).some((key) => byName.get(key)?.state === filter)
			);
			if (!hasMatch) continue;
		}
		rows.push({ roleId, names });
	}
	return rows;
}