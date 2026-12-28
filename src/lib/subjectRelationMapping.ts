// 公开 API 的关系名称与各目标类型站内关系码之间的映射，供导入与测试共用。

import {
	OTHER_RELATION_NAME,
	otherRelationCodeFor,
	relationLabelFor,
	relationOptionsFor,
	type RelatedSubjectItem,
	type RelatedSubjectType
} from './subjectRelationTypes';

function normalizeRelationName(value: string): string {
	return value.replace(/\s+/g, '').toLowerCase();
}

// 选项标签里的中英文名（如「角色歌 / Character Song」）拆开即可作为别名。
const RELATION_LOOKUP: Record<RelatedSubjectType, Map<string, number>> = {
	1: new Map(),
	2: new Map(),
	3: new Map(),
	4: new Map(),
	6: new Map()
};

// 公开 API 曾使用、但不在当前标签里的旧英文名。
const EXTRA_RELATION_ALIASES: Partial<
	Record<RelatedSubjectType, ReadonlyArray<readonly [number, readonly string[]]>>
> = {
	3: [[3001, ['Original Soundtrack']]]
};

for (const type of [1, 2, 3, 4, 6] as const) {
	const lookup = RELATION_LOOKUP[type];
	for (const option of relationOptionsFor(type)) {
		for (const part of option.label.split(/[\/／、]/)) {
			const alias = normalizeRelationName(part);
			if (alias) lookup.set(alias, option.value);
		}
	}
	for (const [code, aliases] of EXTRA_RELATION_ALIASES[type] ?? []) {
		for (const alias of aliases) lookup.set(normalizeRelationName(alias), code);
	}
}

/**
 * 把公开 API 的关系名称解析为目标类型对应的关系码。
 * 输入可含中英文合并写法（如「原声集 / OST」）；认不出来时返回 null。
 */
export function subjectRelationCode(
	type: RelatedSubjectType,
	relation: string | null | undefined
): number | null {
	if (typeof relation !== 'string') return null;
	const lookup = RELATION_LOOKUP[type];
	for (const part of relation.split(/[\/／、]/)) {
		const code = lookup.get(normalizeRelationName(part));
		if (code !== undefined) return code;
	}
	return null;
}

/** 音乐目标的关系名称解析；其余目标类型使用 subjectRelationCode。 */
export function musicRelationCode(relation: string | null | undefined): number | null {
	return subjectRelationCode(3, relation);
}

/**
 * 将公开 API 的关系名落成一次性关联条目的字段。
 * 已知名称映射为该目标类型的站内数值码与规范标签；
 * 未知名称归入该类型的「其他」，并保留接口返回的原名称。
 */
export function resolveSubjectRelation(
	targetType: RelatedSubjectType,
	relation: string | null | undefined
): Pick<RelatedSubjectItem, 'relationType' | 'relationName'> {
	const relationName = typeof relation === 'string' ? relation.trim() : '';
	const code = subjectRelationCode(targetType, relationName);
	if (code === null) {
		return {
			relationType: otherRelationCodeFor(targetType),
			relationName: relationName || OTHER_RELATION_NAME
		};
	}
	return {
		relationType: code,
		relationName: relationLabelFor(targetType, code) ?? relationName
	};
}
