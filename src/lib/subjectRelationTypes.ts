// 关联条目的一次性数据模型与导出契约，供界面、导入与打包共用。
// 关系类别码表来自官方定义，由 script/genSubjectRelation.ts 生成到 bangumiConstant/subjectRelation.ts。
// 本工具只维护音乐条目，因此只使用该文件里的音乐（type 3）那张表。

import { SUBJECT_RELATION_KINDS } from './bangumiConstant/subjectRelation';

export type RelatedSubjectType = 1 | 2 | 3 | 4 | 6;

export interface RelatedSubjectItem {
	id: number;
	type: RelatedSubjectType;
	name: string;
	nameCn?: string;
	image?: string;
	/** 与当前条目的关系类别数值码；本工具只使用音乐表里的码。 */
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

export const OTHER_RELATION_NAME = '其他';

// 音乐（type 3）的关系类别；界面与导出统一使用「中文 / 英文」形式，英文缺失时只留中文。
const MUSIC_KINDS = SUBJECT_RELATION_KINDS[3] ?? [];

export const MUSIC_RELATION_OPTIONS: readonly SubjectRelationOption[] = MUSIC_KINDS.map(
	(kind) => ({
		value: kind.code,
		label: kind.en ? `${kind.cn} / ${kind.en}` : kind.cn
	})
);

/** 音乐表的「其他」码；认不出的关系名归入这里，原始名称另行保留。 */
export const OTHER_RELATION_CODE =
	MUSIC_KINDS.find((kind) => kind.cn === OTHER_RELATION_NAME || kind.en === 'Other')?.code ??
	MUSIC_KINDS[MUSIC_KINDS.length - 1]?.code ??
	3099;

export function isRelatedSubjectType(value: unknown): value is RelatedSubjectType {
	return value === 1 || value === 2 || value === 3 || value === 4 || value === 6;
}

export function relatedSubjectKey(type: number, id: number): string {
	return `${type}:${id}`;
}

/** 音乐关系码对应的标签；码不在音乐表里时返回 undefined。 */
export function musicRelationLabel(code: number | undefined): string | undefined {
	return MUSIC_RELATION_OPTIONS.find((option) => option.value === code)?.label;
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
