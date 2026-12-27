// 公开 API 的关系名称与站内音乐关系码之间的映射，供导入与测试共用。

import {
	OTHER_RELATION_CODE,
	OTHER_RELATION_NAME,
	isRelatedSubjectType,
	musicRelationLabel,
	type RelatedSubjectItem,
	type RelatedSubjectType
} from './subjectRelationTypes';

/** 每个音乐关系码可识别的公开关系名称；比较前会去掉空白并转小写。 */
const MUSIC_RELATION_ALIASES: ReadonlyArray<readonly [number, readonly string[]]> = [
	[3001, ['原声集', 'OST', 'Original Soundtrack']],
	[3002, ['角色歌', 'Character Song']],
	[3003, ['片头曲', 'Opening Song']],
	[3004, ['片尾曲', 'Ending Song']],
	[3005, ['插入歌', 'Insert Song']],
	[3006, ['印象曲', 'Image Song']],
	[3007, ['广播剧', 'Drama']],
	[OTHER_RELATION_CODE, ['其他', 'Other']]
];

function normalizeRelationName(value: string): string {
	return value.replace(/\s+/g, '').toLowerCase();
}

const MUSIC_RELATION_LOOKUP = new Map<string, number>();
for (const [code, aliases] of MUSIC_RELATION_ALIASES) {
	for (const alias of aliases) MUSIC_RELATION_LOOKUP.set(normalizeRelationName(alias), code);
}

/** 把公开 API 的 relation 名称解析为音乐关系码；认不出来时返回 null。 */
export function musicRelationCode(relation: string | null | undefined): number | null {
	if (typeof relation !== 'string') return null;
	// 同时兼容「原声集 / OST」这类中英文合并写法。
	for (const part of relation.split(/[\/／、]/)) {
		const code = MUSIC_RELATION_LOOKUP.get(normalizeRelationName(part));
		if (code !== undefined) return code;
	}
	return null;
}

/**
 * 将公开 API 的关系名落成一次性关联条目的字段。
 * 音乐目标映射为站内数值码；未知音乐关系归入「其他」并保留原名称。
 * 非音乐目标类型（含游戏 type=4）没有音乐关系码，只保留接口返回的关系名称。
 */
export function resolveSubjectRelation(
	targetType: RelatedSubjectType,
	relation: string | null | undefined
): Pick<RelatedSubjectItem, 'relationType' | 'relationName'> {
	const relationName = typeof relation === 'string' ? relation.trim() : '';
	if (!isRelatedSubjectType(targetType) || targetType !== 3) {
		return relationName ? { relationName } : {};
	}
	const code = musicRelationCode(relationName);
	if (code === null) {
		return {
			relationType: OTHER_RELATION_CODE,
			relationName: relationName || OTHER_RELATION_NAME
		};
	}
	return { relationType: code, relationName: musicRelationLabel(code) ?? relationName };
}
