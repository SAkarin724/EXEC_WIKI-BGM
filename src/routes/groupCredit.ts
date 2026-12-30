/**
 * 组合名的括号成员写法：`La prière (棗いつき, 藍月なくる, nayuta)`。
 *
 * 与「人物 + 团体」的 `kaztora (森羅万象)` 写法形状相同，区别在括号内容：
 * 能按列表分隔符切成两个以上成员时，括号里是**参与关联的成员**，
 * 括号前是只作显示的组合名；否则仍按 `circleCredit` 的团体标注处理。
 *
 * 成员各自进人物解析池、各自拿 ref；组合名本身不关联，
 * 显示 / Infobox / patch 文本始终保留完整写法。
 */

import { isQuotedCreatorName } from './nameQuoting';

/** 名字结尾的括号：`kaztora (森羅万象)` / `La prière (棗いつき, nayuta)` */
export const RE_TRAILING_PAREN = /\s*[（(]([^()（）]*)[)）]\s*$/;

/** 成员列表的分隔符（与 `creditText.splitNames` 同一套，去掉连接词用的 `&`） */
const MEMBER_SEP_CHARS = '、,，/／;；';
const RE_MEMBER_SEP_SPLIT = new RegExp(`([${MEMBER_SEP_CHARS}])`);

/** 曲目区间 / CV 标注之类的括号内容不是成员列表 */
export function isReservedParenContent(content: string): boolean {
	const text = content.trim();
	return (
		/^(?:tr|m)?\.?\s*\d[\d,.\-\s]*$/i.test(text) || /^(?:cv)(?:\s*[：:.．]|$)/i.test(text)
	);
}

export interface GroupMemberSplit {
	/** 括号前的组合名（已 trim） */
	head: string;
	/** 括号前的空白 + 左括号，如 ` (` */
	open: string;
	/** 括号内的原文 */
	inner: string;
	/** 右括号 + 尾部空白，如 `)` */
	close: string;
	/** 括号内切出的成员名（已 trim，保持原顺序） */
	members: string[];
	/** `open + inner + close`，与原文尾部完全一致 */
	suffix: string;
}

/**
 * `La prière (棗いつき, 藍月なくる, nayuta)` ->
 * { head: 'La prière', members: ['棗いつき', '藍月なくる', 'nayuta'], ... }
 *
 * 括号内切不出两个以上成员、内容属于时长/CV 标注、或括号前没有组合名时返回 null
 * （整条交回团体标注 / 普通名字处理）。书名号引用整段是一个名字，不拆。
 */
export function splitGroupMembers(name: string): GroupMemberSplit | null {
	const text = String(name ?? '');
	if (!text.trim() || isQuotedCreatorName(text)) return null;

	const m = RE_TRAILING_PAREN.exec(text);
	if (!m || m.index == null) return null;

	const inner = m[1];
	if (!inner.trim() || isReservedParenContent(inner)) return null;

	const head = text.slice(0, m.index).trim();
	if (!head) return null;

	const members = inner
		.split(RE_MEMBER_SEP_SPLIT)
		.filter((part) => part.trim() && !(part.length === 1 && MEMBER_SEP_CHARS.includes(part)))
		.map((part) => part.trim());
	if (members.length < 2) return null;

	const suffix = text.slice(m.index);
	const tm = /^(\s*[（(])([\s\S]*)([)）]\s*)$/.exec(suffix);
	if (!tm) return null;

	return { head, open: tm[1], inner: tm[2], close: tm[3], members, suffix };
}

export function isGroupMemberCredit(name: string): boolean {
	return splitGroupMembers(name) !== null;
}

/**
 * 按成员逐个改写括号内容，分隔符与空白保持原文（`A, B` 不会变成 `A,B`）。
 * 返回 `open + 改写后的括号内容 + close`，可直接接在组合名后面。
 */
export function renderGroupMembers(
	split: GroupMemberSplit,
	format: (member: string) => string
): string {
	const rebuilt = groupMemberSegments(split)
		.map(({ raw, member }) => {
			if (!member) return raw;

			const lead = /^\s*/.exec(raw)?.[0] ?? '';
			const trail = /\s*$/.exec(raw)?.[0] ?? '';
			return `${lead}${format(member)}${trail}`;
		})
		.join('');

	return `${split.open}${rebuilt}${split.close}`;
}

/**
 * 把括号内容切成「成员 / 分隔符与空白」片段，原文（含成员两侧空格）逐段保留。
 * 渲染、patch 片段与预览都用它，保证三处产物一致。
 */
export function groupMemberSegments(
	split: GroupMemberSplit
): { raw: string; member: string | null }[] {
	return split.inner
		.split(RE_MEMBER_SEP_SPLIT)
		.filter(Boolean)
		.map((raw) => {
			const core = raw.trim();
			const isSeparator = raw.length === 1 && MEMBER_SEP_CHARS.includes(raw);
			return { raw, member: isSeparator || !core ? null : core };
		});
}

/**
 * 单独出现的成员括号（`(棗いつき, nayuta)`）。语法层会把组合名与它切成两个
 * creator，`postprocess` 用它把两段粘回一条 credit。
 */
export function isStandaloneMemberParen(text: string): boolean {
	const m = /^\s*[（(]([^()（）]+)[)）]\s*$/.exec(String(text ?? ''));
	if (!m || isReservedParenContent(m[1])) return false;

	return (
		m[1]
			.split(RE_MEMBER_SEP_SPLIT)
			.filter((part) => part.trim() && !(part.length === 1 && MEMBER_SEP_CHARS.includes(part)))
			.length >= 2
	);
}

/**
 * 收集所有组合写法里的成员名。成员要进人物解析池、出现在关联概览里；
 * 组合名不收集，也不参与关联。
 */
export function groupMemberNames(credits: Record<string, Record<string, unknown>>): string[] {
	const names: string[] = [];

	Object.values(credits).forEach((creators) => {
		Object.keys(creators).forEach((creator) => {
			const split = splitGroupMembers(creator);
			if (split) names.push(...split.members);
		});
	});

	return names;
}
