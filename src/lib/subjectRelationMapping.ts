// 公开 API 的关系名称与站内音乐关系码之间的映射，供导入、界面与测试共用。

import {
	MUSIC_RELATION_OPTIONS,
	OTHER_RELATION_NAME,
	OTHER_RELATION_CODE,
	musicRelationLabel,
	type RelatedSubjectItem
} from './subjectRelationTypes';

function normalizeRelationName(value: string): string {
	return value.replace(/\s+/g, '').toLowerCase();
}

// 选项标签里的中英文名（如「角色歌 / Character Song」）拆开即可作为别名。
const RELATION_LOOKUP = new Map<string, number>();
for (const option of MUSIC_RELATION_OPTIONS) {
	for (const part of option.label.split(/[\/／、]/)) {
		const alias = normalizeRelationName(part);
		if (alias) RELATION_LOOKUP.set(alias, option.value);
	}
}

// 公开 API 曾使用、但不在当前标签里的旧英文名。
for (const alias of ['Original Soundtrack']) {
	RELATION_LOOKUP.set(normalizeRelationName(alias), 3001);
}

/**
 * 把关系名称解析为音乐表里的关系码。
 * 输入可含中英文合并写法（如「原声集 / OST」）；认不出来时返回 null。
 */
export function subjectRelationCode(relation: string | null | undefined): number | null {
	if (typeof relation !== 'string') return null;
	for (const part of relation.split(/[\/／、]/)) {
		const code = RELATION_LOOKUP.get(normalizeRelationName(part));
		if (code !== undefined) return code;
	}
	return null;
}

/**
 * 将关系名落成一次性关联条目的字段。
 * 已知名称映射为音乐关系码与规范标签；
 * 未知名称归入「其他」，并保留接口返回的原名称。
 */
export function resolveSubjectRelation(
	relation: string | null | undefined
): Pick<RelatedSubjectItem, 'relationType' | 'relationName'> {
	const relationName = typeof relation === 'string' ? relation.trim() : '';
	const code = subjectRelationCode(relationName);
	if (code === null) {
		return {
			relationType: OTHER_RELATION_CODE,
			relationName: relationName || OTHER_RELATION_NAME
		};
	}
	return {
		relationType: code,
		relationName: musicRelationLabel(code) ?? relationName
	};
}
