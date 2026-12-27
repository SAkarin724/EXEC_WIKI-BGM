// 关联条目的一次性数据模型与导出契约，供界面、导入与打包共用。

export type RelatedSubjectType = 1 | 2 | 3 | 4 | 6;

export interface RelatedSubjectItem {
	id: number;
	type: RelatedSubjectType;
	name: string;
	nameCn?: string;
	image?: string;
	/** 与当前条目的关系类别数值码；非音乐目标类型可省略，由维基端按页面选项解析。 */
	relationType?: number;
	/** 关系类别名称或公开接口返回的关系名，用于展示与非音乐目标类型匹配。 */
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

/** 音乐类目标条目的站内关系类别；数值必须原样提交给 relation_type。 */
export const MUSIC_RELATION_OPTIONS: readonly SubjectRelationOption[] = [
	{ value: 3001, label: '原声集 / OST' },
	{ value: 3002, label: '角色歌 / Character Song' },
	{ value: 3003, label: '片头曲 / Opening Song' },
	{ value: 3004, label: '片尾曲 / Ending Song' },
	{ value: 3005, label: '插入歌 / Insert Song' },
	{ value: 3006, label: '印象曲 / Image Song' },
	{ value: 3007, label: '广播剧 / Drama' },
	{ value: 3099, label: '其他 / Other' }
];

export const OTHER_RELATION_CODE = 3099;
export const OTHER_RELATION_NAME = '其他';

export function isRelatedSubjectType(value: unknown): value is RelatedSubjectType {
	return value === 1 || value === 2 || value === 3 || value === 4 || value === 6;
}

export function relatedSubjectKey(type: number, id: number): string {
	return `${type}:${id}`;
}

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
