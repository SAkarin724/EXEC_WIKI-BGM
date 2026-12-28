// 关联条目的一次性数据模型与导出契约，供界面、导入与打包共用。
// 关系类别码表来自官方定义，由 script/genSubjectRelation.ts 生成到 bangumiConstant/subjectRelation.ts。

import { SUBJECT_RELATION_KINDS } from './bangumiConstant/subjectRelation';

export type RelatedSubjectType = 1 | 2 | 3 | 4 | 6;

export interface RelatedSubjectItem {
	id: number;
	type: RelatedSubjectType;
	name: string;
	nameCn?: string;
	image?: string;
	/** 与当前条目的关系类别数值码，按目标条目类型取对应站内选项的值。 */
	relationType?: number;
	/** 关系类别名称或公开接口返回的关系名，用于展示与名称匹配。 */
	relationName?: string;
}

export interface SubjectRelationOption {
	value: number;
	label: string;
}

export const RELATED_SUBJECT_TYPES: readonly RelatedSubjectType[] = [3, 6, 2, 1, 4];

export const RELATED_SUBJECT_TYPE_LABELS: Record<RelatedSubjectType, string> = {
	1: '书籍',
	2: '动画',
	3: '音乐',
	4: '游戏',
	6: '三次元'
};

/** 音乐条目的「其他」码；仅在没有生成数据时作为兜底。 */
export const OTHER_RELATION_CODE = 3099;
export const OTHER_RELATION_NAME = '其他';

// 界面与导出统一使用「中文 / 英文」形式，英文缺失时只留中文。
const RELATION_OPTIONS: Record<RelatedSubjectType, readonly SubjectRelationOption[]> = {
	1: toOptions(1),
	2: toOptions(2),
	3: toOptions(3),
	4: toOptions(4),
	6: toOptions(6)
};

function toOptions(type: RelatedSubjectType): readonly SubjectRelationOption[] {
	return (SUBJECT_RELATION_KINDS[type] ?? []).map((kind) => ({
		value: kind.code,
		label: kind.en ? `${kind.cn} / ${kind.en}` : kind.cn
	}));
}

/** 各目标类型的「其他」关系码：认不出的关系名归入这里，原始名称另行保留。 */
const OTHER_RELATION_CODES: Record<RelatedSubjectType, number> = {
	1: findOtherCode(1),
	2: findOtherCode(2),
	3: findOtherCode(3),
	4: findOtherCode(4),
	6: findOtherCode(6)
};

function findOtherCode(type: RelatedSubjectType): number {
	const kinds = SUBJECT_RELATION_KINDS[type] ?? [];
	const other = kinds.find((kind) => kind.cn === OTHER_RELATION_NAME || kind.en === 'Other');
	if (other) return other.code;
	// 官方定义缺「其他」时，退回该类型最后一项，避免落到 undefined。
	const last = kinds[kinds.length - 1];
	return last ? last.code : OTHER_RELATION_CODE;
}

export function isRelatedSubjectType(value: unknown): value is RelatedSubjectType {
	return value === 1 || value === 2 || value === 3 || value === 4 || value === 6;
}

export function relatedSubjectKey(type: number, id: number): string {
	return `${type}:${id}`;
}

export function relationOptionsFor(type: RelatedSubjectType): readonly SubjectRelationOption[] {
	return RELATION_OPTIONS[type];
}

export function otherRelationCodeFor(type: RelatedSubjectType): number {
	return OTHER_RELATION_CODES[type];
}

export function relationLabelFor(
	type: RelatedSubjectType,
	code: number | undefined
): string | undefined {
	return relationOptionsFor(type).find((option) => option.value === code)?.label;
}

/** 音乐目标的关系类别标签；其余目标类型用 relationLabelFor。 */
export const MUSIC_RELATION_OPTIONS: readonly SubjectRelationOption[] = RELATION_OPTIONS[3];

export function musicRelationLabel(code: number | undefined): string | undefined {
	return relationLabelFor(3, code);
}

/** 仅导出对接维基端所需字段：条目 id、目标类型与关系类别。 */
export function toExportedSubjectRelation(
	item: RelatedSubjectItem
): Record<string, string | number> {
	const exported: Record<string, string | number> = { id: item.id, type: item.type };
	if (typeof item.relationType === 'number') {
		exported.relationType = item.relationType;
	}
	const relationName = item.relationName?.trim();
	if (relationName) exported.relationName = relationName;
	return exported;
}
