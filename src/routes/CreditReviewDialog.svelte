<script lang="ts">
	import { onMount, tick } from 'svelte';
	import Dialog from '$lib/Dialog.svelte';
	import type {
		CreditCandidateFlag,
		CreditReviewData,
		CreditReviewDecision
	} from '$lib/importSource';
	import {
		creditRowText,
		creditsFromRows,
		lyricLines,
		parseRow,
		rowChanged,
		rowMatchesLyric,
		type CreditRow
	} from '$lib/importSource/creditText';
	import {
		applyGlobalReplace,
		previewGlobalReplace,
		undoGlobalReplace,
		type GlobalReplaceUndo
	} from '$lib/importSource/creditReviewEdits';
	import { orderedEntries } from '$lib/bangumiUtils';
	import Button from './Button.svelte';
	import { nameEscape } from './trackInfoWriter';

	/**
	 * 歌词头 / 专辑简介 credits 的人工确认窗口（主从分屏：左侧找曲目，右侧按行改「职位：人名」）。
	 *
	 * 右栏有编辑与预览两种状态：编辑态每行一个输入框（回车插行、空行退格删行、
	 * 整段粘贴自动拆行、改动行标黄），点歌词里的职位行能定位到对应行；
	 * 预览态与落盘同源：`creditsFromRows` 按 `orderedEntries` 排好职位与人名，
	 * 再用导入共用的 `nameEscape` 渲染，所以预览行序 = 曲目信息里的行序。
	 * 录入仍走 `toRoleId`（`竹笛` → `乐器-竹笛`、`人声` → `声乐-人声`），
	 * 与自动识别共用同一套职位映射。
	 *
	 * 来源可以给一节 `kind: 'album'`（QQ 音乐专辑简介里的制作人员）：它不属于任何曲目，
	 * 确认后写进条目级 credits，所以序号位置显示「专辑」、跳转指向专辑页。
	 */
	interface DeletedRow {
		id: number;
		text: string;
		raw: string | null;
		/** 删除时所在的位置，恢复时放回原处 */
		pos: number;
		flag?: CreditCandidateFlag | null;
	}

	interface Section {
		songId: number;
		title: string;
		lyric: string;
		/** 条目级那一节（专辑简介里的制作人员）：没有曲序，跳转指向专辑页 */
		isAlbum: boolean;
		/** 在源站打开这一节对应的页面；来源没给就不显示跳转 */
		url?: string;
		rows: CreditRow[];
		/** 自动识别结果快照，点「恢复识别」时还原 */
		autoRows: { text: string; raw: string | null; flag?: CreditCandidateFlag | null }[];
		/** 从行列表里删掉的自动行，歌词区可以点回来 */
		deleted: DeletedRow[];
	}

	interface SectionInfo {
		lines: { row: CreditRow; roleId: string; names: string[] }[];
		/** 改动行数（含被删掉的行） */
		changed: number;
		/** 真正会写进 credits 的行数 */
		written: number;
		/** 缺人名（不会写入）的行数 */
		nameless: number;
		/** 自定义职位行数 */
		custom: number;
		/** 自动识别里需要人工复核的行数 */
		flagged: number;
	}

	interface LyricState {
		tone: 'plain' | 'matched' | 'edited' | 'deleted';
		rowId: number | null;
		focused: boolean;
		entry?: DeletedRow;
	}

	interface Props {
		data: CreditReviewData;
		onconfirm: (decisions: CreditReviewDecision[]) => void | Promise<void>;
		oncancel: () => void;
		busy?: boolean;
		error?: string | null;
	}
	let { data, onconfirm, oncancel, busy = false, error = null }: Props = $props();

	/** 跳转链接的来源名（`网易云音乐` / `QQ 音乐`） */
	const sourceName = $derived(data.sourceName ?? '源站');

	let show = $state(true);
	let settled = $state(false);
	let submitting = $state(false);

	/** 编辑 / 预览 */
	let mode = $state<'edit' | 'preview'>('edit');
	let currentIndex = $state(0);
	let query = $state('');
	let onlyPending = $state(false);
	let showLyric = $state(true);
	/** 窄屏时左栏收成抽屉，避免曲目清单把输入区挤没 */
	let compact = $state(false);
	let listOpen = $state(false);

	onMount(() => {
		const mq = window.matchMedia('(max-width: 47rem)');
		compact = mq.matches;
		const apply = () => {
			compact = mq.matches;
			if (!compact) listOpen = false;
		};
		mq.addEventListener('change', apply);
		return () => mq.removeEventListener('change', apply);
	});

	let nextRowId = 0;
	/** 一次性闪烁：跳到某行时用 */
	let flashId = $state<number | null>(null);
	let flashTimer: ReturnType<typeof setTimeout> | undefined;
	/** 行列表容器，定位输入框时按 `data-row-id` 找 */
	let listEl = $state<HTMLDivElement | undefined>();
	/** 当前聚焦的行（歌词区同步用黄色提示） */
	let focusId = $state<number | null>(null);

	

	// 只在打开时从入参取一次初值，之后以窗口里的编辑为准
	// svelte-ignore state_referenced_locally
	let sections: Section[] = $state(
		data.tracks.map((track) => {
			const autoRows = track.lines.map((line) => ({
				text: creditRowText(line),
				raw: line.raw,
				flag: line.flag ?? null
			}));
			return {
				songId: track.songId,
				title: track.title,
				lyric: track.lyric ?? '',
				isAlbum: track.kind === 'album',
				url: track.url,
				rows: autoRows.map((auto) => ({
					id: nextRowId++,
					text: auto.text,
					auto: auto.text,
					raw: auto.raw,
					flag: auto.flag
				})),
				autoRows,
				deleted: []
			};
		})
	);

	/** 每行最近一次手动输入前的文本，供全局替换预填；不是持久化状态 */
	const editedFrom = new Map<number, string>();
	let lastEditedId: number | null = null;
	let replaceOpen = $state(false);
	let replaceFind = $state('');
	let replaceReplace = $state('');
	let replaceSourceId = $state<number | null>(null);
	let undoStack = $state<GlobalReplaceUndo[]>([]);
	const replacePlan = $derived(
		replaceOpen
			? previewGlobalReplace(sections, replaceFind, replaceReplace, replaceSourceId ?? undefined)
			: null
	);

	/** 每曲的行解析结果与徽标数字；只随行文本变化重算 */
	const sectionInfo = $derived(
		sections.map((section): SectionInfo => {
			const lines = section.rows.map((row) => ({ row, ...parseRow(row.text) }));
			return {
				lines,
				changed: section.rows.filter(rowChanged).length + section.deleted.length,
				written: lines.filter((line) => line.roleId && line.names.length > 0).length,
				nameless: lines.filter((line) => line.names.length === 0).length,
				custom: lines.filter((line) => line.roleId.startsWith('custom-')).length,
				// 只需复核还保留自动识别标记、且没被改过的行（改过就算人已经看过了）
				flagged: section.rows.filter((row) => row.flag && !rowChanged(row)).length
			};
		})
	);

	const totals = $derived(
		sectionInfo.reduce(
			(sum, info) => ({
				written: sum.written + info.written,
				custom: sum.custom + info.custom,
				changed: sum.changed + info.changed,
				flagged: sum.flagged + info.flagged
			}),
			{ written: 0, custom: 0, changed: 0, flagged: 0 }
		)
	);

	/** 需要人看一眼的曲目：一条行都没有、有行没填人名，或者有需要复核的自动识别行 */
	function pending(info: SectionInfo): boolean {
		return info.lines.length === 0 || info.nameless > 0 || info.flagged > 0;
	}

	const current = $derived(sections[currentIndex] ?? sections[0]);
	const currentInfo = $derived<SectionInfo | undefined>(sectionInfo[currentIndex] ?? sectionInfo[0]);
	const lines = $derived(current ? lyricLines(current.lyric) : []);

	const visible = $derived(
		sections
			.map((section, index) => ({ section, index, info: sectionInfo[index] }))
			.filter(({ section, index, info }) => {
				if (onlyPending && !pending(info)) return false;
				const q = query.trim().toLowerCase();
				if (!q) return true;
				const order = String(index + 1);
				return (
					section.title.toLowerCase().includes(q) ||
					order.includes(q) ||
					order.padStart(2, '0').includes(q)
				);
			})
	);

	/**
	 * 曲序：小节在 `sections` 里的位置 -> 第几首曲目。
	 * 专辑那一节（`kind: 'album'`）不占曲序，否则曲目编号会整体偏移一位。
	 */
	function trackOrder(index: number): number {
		return sections.slice(0, index + 1).filter((section) => !section.isAlbum).length;
	}

	/** 曲目数（不含条目级那一节），头部与左栏底部的「N 曲」都用它 */
	const trackCount = $derived(sections.filter((section) => !section.isAlbum).length);

	/**
	 * 预览：按 `formatCreditsInputOrder` 的同一套构造写出本曲的职位行
	 * （`orderedEntries` 排序 + `nameEscape` 转义），与落盘文本逐字节一致。
	 * 时长、注释、艺术家这些由导入流程另补，不在本窗口的可编辑范围内。
	 */
	const previewLines = $derived(
		orderedEntries(creditsFromRows(current?.rows ?? [])).map(([role, names]) => ({
			role,
			text: names.map(nameEscape).join('、')
		}))
	);

	const previewSummary = $derived.by(() => {
		const credits = creditsFromRows(current?.rows ?? []);
		const names = Object.values(credits).reduce((sum, list) => sum + list.length, 0);
		return { roles: Object.keys(credits).length, names };
	});

	// 点遮罩关闭 / 取消：整次导入中止，条目一点都不会被改
	$effect(() => {
		if (!show && !settled) {
			if (submitting || busy) {
				show = true;
				return;
			}
			settled = true;
			oncancel();
		}
	});

	/** 一次聚焦编辑开始前的原值；逐字输入不能覆盖它，否则全局替换会只查找倒数一次按键 */
	function beginEdit(row: CreditRow) {
		editedFrom.set(row.id, row.text);
	}

	function editRow(row: CreditRow, next: string) {
		if (row.text === next) return;
		lastEditedId = row.id;
		row.text = next;
		if (undoStack.length) undoStack = [];
	}

	function openGlobalReplace(row: CreditRow) {
		const find = editedFrom.get(row.id) ?? row.auto ?? '';
		replaceFind = find;
		replaceReplace = row.text;
		replaceSourceId = row.id;
		replaceOpen = true;
	}

	function openGeneralReplace() {
		if (lastEditedId !== null) {
			const source = sections.flatMap((section) => section.rows).find((row) => row.id === lastEditedId);
			if (source) {
				openGlobalReplace(source);
				return;
			}
		}
		replaceFind = '';
		replaceReplace = '';
		replaceSourceId = null;
		replaceOpen = true;
	}

	function applyReplace() {
		if (!replacePlan || replacePlan.changes.length + replacePlan.deletedChanges.length === 0) return;
		const undo = applyGlobalReplace(sections, replacePlan);
		if (!undo) return;
		undoStack = [...undoStack, undo];
		replaceOpen = false;
	}

	function undoReplace() {
		const undo = undoStack.at(-1);
		if (!undo) return;
		undoGlobalReplace(sections, undo);
		undoStack = undoStack.slice(0, -1);
	}

	function scrollToRow(id: number, flash = true) {
		const el = listEl?.querySelector<HTMLInputElement>(`input[data-row-id="${id}"]`);
		if (!el) return;
		el.scrollIntoView({ block: 'nearest' });
		el.focus();
		el.setSelectionRange(el.value.length, el.value.length);
		if (!flash) return;
		flashId = id;
		clearTimeout(flashTimer);
		flashTimer = setTimeout(() => (flashId = null), 650);
	}

	/** 在 `row` 之后插入若干行（`row` 为 null 时追加到末尾），聚焦最后一行 */
	function insertAfter(section: Section, row: CreditRow | null, texts: string[]) {
		if (texts.length) undoStack = [];
		const at = row ? section.rows.indexOf(row) + 1 : section.rows.length;
		const added: CreditRow[] = texts.map((text) => ({
			id: nextRowId++,
			text,
			auto: null,
			raw: null,
			flag: null
		}));
		section.rows.splice(at, 0, ...added);
		const last = added[added.length - 1];
		if (last) void tick().then(() => scrollToRow(last.id));
	}

	function removeRow(section: Section, row: CreditRow, index?: number) {
		const at = index ?? section.rows.indexOf(row);
		if (at < 0) return;
		undoStack = [];
		section.rows.splice(at, 1);
		if (row.raw) {
			section.deleted.push({
				id: nextRowId++,
				text: row.text,
				raw: row.raw,
				pos: at,
				flag: row.flag
			});
		}
		const next = section.rows[Math.min(at, section.rows.length - 1)];
		if (next) void tick().then(() => scrollToRow(next.id, false));
	}

	function restoreDeleted(section: Section, entry: DeletedRow) {
		undoStack = [];
		const at = Math.min(entry.pos, section.rows.length);
		section.rows.splice(at, 0, {
			id: nextRowId++,
			text: entry.text,
			auto: entry.text,
			raw: entry.raw,
			flag: entry.flag ?? null
		});
		section.deleted = section.deleted.filter((item) => item.id !== entry.id);
	}

	function restoreSection(section: Section) {
		undoStack = [];
		section.rows = section.autoRows.map((auto) => ({
			id: nextRowId++,
			text: auto.text,
			auto: auto.text,
			raw: auto.raw,
			flag: auto.flag ?? null
		}));
		section.deleted = [];
		focusId = null;
	}

	function selectSong(index: number) {
		currentIndex = index;
		focusId = null;
		showLyric = true;
		listOpen = false;
	}

	/** 一行歌词对应到哪：命中行（原样或已改）、已删除行（划线可恢复） */
	function lyricState(section: Section, line: string): LyricState {
		const hit = section.rows.find((row) => rowMatchesLyric(row.raw, line));
		if (hit) {
			return {
				tone: rowChanged(hit) ? 'edited' : 'matched',
				rowId: hit.id,
				focused: focusId === hit.id
			};
		}
		const gone = section.deleted.find((entry) => rowMatchesLyric(entry.raw, line));
		if (gone) return { tone: 'deleted', rowId: null, focused: false, entry: gone };
		return { tone: 'plain', rowId: null, focused: false };
	}

	function jumpToLyric(section: Section, state: LyricState) {
		if (state.rowId !== null) scrollToRow(state.rowId);
		else if (state.entry) restoreDeleted(section, state.entry);
	}

	/**
	 * 匹配用冷色、改动用琥珀色，聚焦只加轮廓，不改写状态色。
	 * 完整类名写在这里，保证 UnoCSS 能静态提取。
	 */
	function lyricClass(state: LyricState): string {
		const base = 'min-w-0 flex-1 text-[0.7rem] leading-5 border-0 pl-1.5 transition-colors border-l-2';
		let tone = 'border-l-transparent text-bgm-grey/85';
		if (state.tone === 'matched') tone = 'border-l-bgm-teal bg-[#E4F4F2] text-[#155E75]';
		if (state.tone === 'edited') tone = 'border-l-[#E5A93C] bg-[#FEF3C7] text-[#8A5A12]';
		if (state.tone === 'deleted') {
			tone = 'border-l-bgm-grey/40 border-dashed text-bgm-grey/70 line-through bg-transparent';
		}
		const focus = state.focused ? 'outline outline-2 outline-offset-[-2px] outline-bgm-pink/70 rounded-r' : '';
		return `${base} ${tone} ${focus}`;
	}

	function lyricBadge(tone: LyricState['tone']): string {
		if (tone === 'matched') return '已匹配';
		if (tone === 'edited') return '已修改';
		if (tone === 'deleted') return '已删除';
		return '';
	}

	function handleKeydown(event: KeyboardEvent, section: Section, row: CreditRow, index: number) {
		if (event.key === 'Enter') {
			event.preventDefault();
			insertAfter(section, row, ['']);
			return;
		}
		if (event.key === 'Backspace' && !row.text) {
			event.preventDefault();
			removeRow(section, row, index);
		}
	}

	/** 整段粘贴自动拆行：当前行空着就先填第一行，其余插到后面 */
	function handlePaste(event: ClipboardEvent, section: Section, row: CreditRow) {
		const text = event.clipboardData?.getData('text') ?? '';
		if (!/[\r\n]/.test(text)) return;
		const pasted = text
			.split(/\r?\n/)
			.map((line) => line.trim())
			.filter(Boolean);
		if (pasted.length === 0) return;
		event.preventDefault();
		if (!row.text.trim()) editRow(row, pasted.shift() as string);
		if (pasted.length > 0) insertAfter(section, row, pasted);
	}

	function cancel() {
		if (submitting || busy) return;
		settled = true;
		show = false;
		oncancel();
	}

	async function confirm() {
		if (submitting || busy) return;
		const decisions: CreditReviewDecision[] = sections.map((section) => ({
			songId: section.songId,
			credits: creditsFromRows(section.rows)
		}));
		submitting = true;
		try {
			await onconfirm(decisions);
		} finally {
			submitting = false;
		}
	}
</script>

<Dialog
	bind:show
	class="w-[62rem] max-w-[94vw] h-[80vh] max-h-[48rem] min-h-[26rem] !p-0 overflow-hidden flex flex-col"
>
	<!-- 顶栏：说明 + 编辑/预览切换 + 全局统计 -->
	<header class="flex items-center gap-2 flex-wrap px-4 py-2.5 border-b border-bgm-grey/20 flex-shrink-0">
		{#if compact}
		<button
			class="flex-shrink-0 rounded-md border border-bgm-grey/25 bg-white px-2 py-0.5 text-[0.7rem] text-bgm-darkgrey cursor-pointer hover:border-bgm-pink"
			onclick={() => (listOpen = !listOpen)}
			aria-expanded={listOpen}>{current?.isAlbum ? '专辑' : `曲目 ${trackOrder(currentIndex)}/${trackCount}`}</button
		>
	{/if}
	<h2 class="text-bgm-pink text-lg flex-shrink-0">歌词里的词曲信息</h2>
		<p class="text-[0.7rem] text-bgm-grey min-w-0 flex-1 truncate">
			蓝绿是已匹配 · 黄色是已修改 · <span class="text-bgm-teal">歌词可选字复制</span> · 站内没有的职位写成 custom-中文职位
		</p>
		<div class="inline-flex items-center rounded-full bg-bgm-grey/12 p-0.5 text-[0.72rem] flex-shrink-0">
			<button
				class="px-2.5 py-0.5 rounded-full border-0 cursor-pointer transition-colors {mode === 'edit'
					? 'bg-white text-bgm-pink font-medium shadow-sm'
					: 'bg-transparent text-bgm-grey hover:text-bgm-darkgrey'}"
				onclick={() => (mode = 'edit')}>编辑</button
			>
			<button
				class="px-2.5 py-0.5 rounded-full border-0 cursor-pointer transition-colors {mode === 'preview'
					? 'bg-white text-bgm-pink font-medium shadow-sm'
					: 'bg-transparent text-bgm-grey hover:text-bgm-darkgrey'}"
				onclick={() => (mode = 'preview')}>预览</button
			>
		</div>
		{#if mode === 'edit'}
			<button
				class="flex-shrink-0 rounded-md border border-bgm-grey/25 bg-white px-2 py-0.5 text-[0.7rem] text-bgm-darkgrey cursor-pointer hover:border-bgm-teal"
				title="把一条改动同步到所有曲目中文字相同的整行"
				onclick={openGeneralReplace}>全局替换</button
			>
			{#if undoStack.length > 0}
				<button
					class="flex-shrink-0 bg-transparent border-0 p-0 text-[0.7rem] text-bgm-teal cursor-pointer hover:underline"
					onclick={undoReplace}>撤销全局替换</button
				>
			{/if}
		{/if}
		<div
			class="flex items-center gap-1.5 text-[0.72rem] text-bgm-grey tabular-nums flex-shrink-0"
		>
			<span>{trackCount} 曲</span>
			<span class="text-bgm-grey/40">·</span>
			<span>{totals.written} 条</span>
			{#if totals.changed > 0}
				<span class="text-bgm-grey/40">·</span>
				<span class="text-[#8A5A12]">{totals.changed} 处改动</span>
			{/if}
			{#if totals.custom > 0}
				<span class="text-bgm-grey/40">·</span>
				<span>{totals.custom} 条自定义职位</span>
			{/if}
			{#if totals.flagged > 0}
				<span class="text-bgm-grey/40">·</span>
				<span class="text-[#8A5A12]">{totals.flagged} 行需核对</span>
			{/if}
		</div>
	</header>

	<div class="relative flex flex-1 min-h-0">
		{#if compact && listOpen}
			<button
				class="absolute inset-0 z-10 border-0 bg-black/10 cursor-default"
				aria-label="收起曲目清单"
				onclick={() => (listOpen = false)}
			></button>
		{/if}
		<!-- 左栏：曲目清单 -->
		<aside
			class="w-[13rem] flex-shrink-0 flex flex-col border-r border-bgm-grey/20 min-h-0 {compact
				? `absolute inset-y-0 left-0 z-20 bg-white shadow-lg transition-transform duration-200 ${listOpen
						? 'translate-x-0'
						: '-translate-x-full'}`
				: 'bg-bgm-lightgrey/40'}"
		>
			<div class="p-2 border-b border-bgm-grey/15">
				<input
					type="search"
					class="w-full rounded-md border border-bgm-grey/25 bg-white px-2 py-1 text-[0.72rem] focus:outline-none focus:border-bgm-pink"
					placeholder="搜曲名或序号"
					aria-label="搜曲名或序号"
					bind:value={query}
				/>
			</div>
			<label
				class="flex items-center gap-1.5 px-2.5 py-1.5 text-[0.68rem] text-bgm-grey cursor-pointer border-b border-bgm-grey/15 select-none"
			>
				<input type="checkbox" class="accent-bgm-pink" bind:checked={onlyPending} />
				只看待处理
			</label>
			<ul class="flex-1 min-h-0 overflow-y-auto py-1">
				{#each visible as { section, index, info } (section.songId)}
					{@const active = index === currentIndex}
					<li class="group flex items-start">
						<button
							class="flex-1 min-w-0 text-left px-2 py-1.5 border-0 cursor-pointer bg-transparent transition-colors border-l-[3px] {active
								? 'bg-bgm-pink/10 border-l-bgm-pink'
								: 'border-l-transparent hover:bg-bgm-grey/8'}"
							onclick={() => selectSong(index)}
						>
							<span class="flex items-baseline gap-1">
								<span class="text-[0.62rem] text-bgm-grey tabular-nums"
									>{section.isAlbum ? '专辑' : String(trackOrder(index)).padStart(2, '0')}</span
								>
								<span
									class="text-[0.74rem] truncate {active
										? 'text-bgm-darkgrey'
										: 'text-bgm-darkgrey/80'}">{section.title}</span
								>
							</span>
							<span class="mt-0.5 flex items-center gap-1 text-[0.6rem] flex-wrap">
								<span class="text-bgm-grey tabular-nums">{info.written} 条</span>
								{#if info.changed > 0}
									<span class="rounded px-1 bg-[#FEF3C7] text-[#8A5A12]">改 {info.changed}</span>
								{/if}
								{#if info.nameless > 0}
									<span class="rounded px-1 bg-bgm-grey/15 text-bgm-grey">缺人名</span>
								{/if}
								{#if info.flagged > 0}
									<span
										class="rounded px-1 bg-[#FEF3C7] text-[#8A5A12]"
										title="自动识别里有需要复核的写法（如一行叠写两个职位）">核对 {info.flagged}</span
									>
								{/if}
								{#if info.lines.length === 0}
									<span class="rounded px-1 bg-[#FDECEC] text-[#B32424]">无行</span>
								{/if}
							</span>
						</button>
						{#if section.url}
							<a
								class="flex-shrink-0 px-1 pt-1.5 text-[0.68rem] text-bgm-teal no-underline opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity"
								href={section.url}
								target="_blank"
								rel="noopener noreferrer"
								title="在{sourceName}打开{section.isAlbum ? '这张专辑' : '这首曲目'}"
								aria-label="在{sourceName}打开{section.isAlbum ? '这张专辑' : '这首曲目'}">↗</a
							>
						{/if}
					</li>
				{/each}
				{#if visible.length === 0}
					<li class="px-2.5 py-2 text-[0.68rem] text-bgm-grey">没有匹配的曲目</li>
				{/if}
			</ul>
			<div class="px-2 py-1.5 text-[0.65rem] text-bgm-grey border-t border-bgm-grey/15">
				{visible.filter(({ section }) => !section.isAlbum).length} / {trackCount} 曲
			</div>
		</aside>

		<!-- 右栏 -->
		<section class="flex-1 min-w-0 min-h-0 flex flex-col">
			{#if current && currentInfo}
				<!-- 曲目头部：序号 + 曲名 + 源站跳转 + 恢复识别 -->
				<header class="px-3 py-2 border-b border-bgm-grey/15 flex items-center gap-2 flex-shrink-0">
					<span class="text-[0.7rem] text-bgm-grey tabular-nums flex-shrink-0"
						>{current.isAlbum
							? '专辑'
							: `第 ${String(trackOrder(currentIndex)).padStart(2, '0')} 曲`}</span
					>
					<h3 class="text-sm font-medium text-bgm-darkgrey truncate min-w-0">{current.title}</h3>
					{#if current.url}
						<a
							class="text-[0.7rem] text-bgm-teal no-underline hover:underline whitespace-nowrap flex-shrink-0"
							href={current.url}
							target="_blank"
							rel="noopener noreferrer"
							title="在{sourceName}打开{current.isAlbum ? '这张专辑' : '这首曲目'}">{sourceName} ↗</a
						>
					{/if}
					<div class="ml-auto flex items-center gap-3 text-[0.7rem] flex-shrink-0">
						{#if currentInfo.changed > 0}
							<button
								class="bg-transparent border-0 p-0 cursor-pointer text-bgm-teal hover:underline"
								onclick={() => restoreSection(current)}>恢复识别</button
							>
						{/if}
						{#if mode === 'edit' && current.lyric}
							<button
								class="bg-transparent border-0 p-0 cursor-pointer text-bgm-teal hover:underline"
								onclick={() => (showLyric = !showLyric)}
								>{showLyric ? '收起歌词' : '看歌词'}</button
							>
						{/if}
					</div>
				</header>

				{#if error}
					<div
						role="alert"
						class="mx-3 mt-2 rounded-md border border-[#D17A7A] bg-[#FFF1F1] px-2.5 py-2 text-[0.72rem] text-[#8A2D2D] flex-shrink-0"
					>
						导入没有完成：{error}。可修正后重试，或取消整次导入。
					</div>
				{/if}

				{#if replaceOpen && replacePlan}
					<div class="mx-3 mt-2 rounded-md border border-bgm-teal/40 bg-[#F1FAF9] p-2.5 flex-shrink-0">
						<div class="flex items-center gap-2">
							<strong class="text-[0.76rem] text-bgm-darkgrey">全局替换整行</strong>
							<span class="text-[0.65rem] text-bgm-grey">只替换活动曲目里当前文字完全相同的自动行；异文不覆盖</span>
							<button
								class="ml-auto bg-transparent border-0 p-0 text-[0.68rem] text-bgm-grey cursor-pointer hover:text-bgm-darkgrey"
								onclick={() => (replaceOpen = false)}>收起</button
							>
						</div>
						<div class="mt-2 grid grid-cols-1 sm:grid-cols-2 gap-2">
							<label class="text-[0.65rem] text-bgm-grey">查找整行
								<input
									type="text"
									spellcheck="false"
									aria-label="查找整行"
									class="mt-0.5 w-full rounded border border-bgm-grey/30 bg-white px-2 py-1 text-[0.74rem] text-[#333] focus:outline-none focus:border-bgm-teal"
									bind:value={replaceFind}
								/>
							</label>
							<label class="text-[0.65rem] text-bgm-grey">替换为
								<input
									type="text"
									spellcheck="false"
									aria-label="替换为"
									class="mt-0.5 w-full rounded border border-bgm-grey/30 bg-white px-2 py-1 text-[0.74rem] text-[#333] focus:outline-none focus:border-bgm-teal"
									bind:value={replaceReplace}
								/>
							</label>
						</div>
						<div class="mt-1.5 text-[0.68rem] text-bgm-darkgrey tabular-nums" role="status">
							{#if replacePlan.changes.length === 0 && replacePlan.deletedChanges.length === 0}
								没有当前文字完全相同的自动行可替换。
							{:else}
								将在 {replacePlan.affectedTracks.length} 首曲目中替换 {replacePlan.changes.length} 行{#if replacePlan.affectedTracks.length}：{replacePlan.affectedTracks.join('、')}{/if}{#if replacePlan.deletedChanges.length}；另有 {replacePlan.deletedChanges.length} 条已删除行会记住新文本{/if}。
							{/if}
							{#if replacePlan.skipped.length > 0}
								<span class="text-[#8A5A12]">　{replacePlan.skipped.length} 行相同原文已改成别的内容，保留原样。</span>
							{/if}
						</div>
						<div class="mt-2 flex items-center justify-end gap-2">
							<button
								class="rounded border border-bgm-grey/25 bg-white px-2 py-0.5 text-[0.7rem] text-bgm-darkgrey cursor-pointer"
								onclick={() => (replaceOpen = false)}>取消</button
							>
							<button
								class="rounded border-0 bg-bgm-teal px-2.5 py-0.5 text-[0.7rem] text-white cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
								disabled={replacePlan.changes.length + replacePlan.deletedChanges.length === 0}
								onclick={applyReplace}>应用替换</button
							>
						</div>
					</div>
				{/if}

				{#if mode === 'edit'}
					<div class="flex-1 min-h-0 flex flex-col">
						{#if showLyric}
							<div
								class="mx-3 mt-2 flex-shrink-0 rounded-md border border-bgm-grey/20 bg-bgm-lightgrey/60 px-2 py-1.5 max-h-[10rem] overflow-y-auto"
							>
								{#if lines.length === 0}
									<p class="text-[0.7rem] text-bgm-grey">这首没有歌词文本，只能手填。</p>
								{:else}
									{#each lines as line}
										{@const state = lyricState(current, line)}
										<div class="group flex items-start gap-1 rounded-r">
											<p
												class={lyricClass(state)}
												title={state.tone === 'deleted'
													? '这一行对应的职位行已删除'
													: state.tone === 'edited'
														? '已修改，对应更新后的职位行'
														: state.tone === 'matched'
															? '已匹配，对应职位行未改动'
															: undefined}
											>{line}</p>
											{#if state.tone !== 'plain'}
												<span
													class="mt-0.5 shrink-0 select-none rounded px-1 text-[0.58rem] leading-4 {state.tone ===
													'matched'
														? 'bg-[#D7EFEA] text-[#155E75]'
														: state.tone === 'edited'
															? 'bg-[#FEF3C7] text-[#8A5A12]'
															: 'bg-bgm-grey/10 text-bgm-grey'}"
													aria-hidden="true">{lyricBadge(state.tone)}</span
												>
												<button
													class="mt-0.5 shrink-0 select-none border-0 bg-transparent p-0 text-[0.62rem] leading-5 text-bgm-teal cursor-pointer hover:underline"
													title={state.tone === 'deleted'
														? '恢复已删除的职位行'
														: '定位到对应的职位行'}
													aria-label={state.tone === 'deleted'
														? `恢复歌词对应的职位行：${line}`
														: `定位到歌词对应的职位行：${line}`}
													onclick={() => jumpToLyric(current, state)}
													>{state.tone === 'deleted' ? '恢复' : '定位'}</button
												>
											{/if}
										</div>
									{/each}
								{/if}
							</div>
						{/if}
						<div class="flex-1 min-h-0 flex flex-col px-3 pt-1.5 pb-1">
							<div bind:this={listEl} class="flex-1 min-h-0 overflow-y-auto flex flex-col gap-1 pr-0.5">
								{#each currentInfo.lines as info, i (info.row.id)}
									{@const row = info.row}
									{@const changed = rowChanged(row)}
									<div
										class="group flex items-start gap-1.5 rounded-md border pl-1 pr-0.5 transition-all duration-150 {changed
											? 'bg-[#FFF7E0] border-[#E5A93C]/60'
											: 'bg-white border-bgm-grey/20'} {flashId === row.id
											? 'ring-2 ring-bgm-pink/60'
											: ''} {focusId === row.id ? 'ring-1 ring-bgm-pink/35' : ''}"
									>
										<span
											class="w-4 pt-1.5 text-[0.62rem] text-bgm-grey/80 tabular-nums select-none flex-shrink-0"
											>{String(i + 1).padStart(2, '0')}</span
										>
										<input
											data-row-id={row.id}
											class="flex-1 min-w-0 bg-transparent border-0 px-0.5 py-1 text-[0.78rem] leading-5 focus:outline-none placeholder:text-bgm-grey/50 {changed
												? 'text-[#8A5A12]'
												: 'text-[#333]'}"
											placeholder="职位：人名"
											spellcheck="false"
											aria-label="职位：人名"
											value={row.text}
											oninput={(event) => editRow(row, event.currentTarget.value)}
											onfocus={() => {
												beginEdit(row);
												focusId = row.id;
											}}
											onblur={() => {
												if (focusId === row.id) focusId = null;
											}}
											onkeydown={(event) => handleKeydown(event, current, row, i)}
											onpaste={(event) => handlePaste(event, current, row)}
										/>
										{#if row.flag === 'nested-role' && !changed}
											<span
												class="mt-1 flex-shrink-0 rounded bg-[#FEF3C7] px-1 text-[0.58rem] leading-4 text-[#8A5A12] select-none"
												title="歌词这一行叠写了两个职位（基础职位 + 子职位），已合并成「基础职位-子职位」；写法极少见，请核对拆分是否正确"
												>两级</span
											>
										{/if}
										{#if info.names.length === 0}
											<span class="pt-1.5 text-[0.6rem] text-bgm-grey flex-shrink-0 select-none"
												>不写入</span
											>
										{:else if info.roleId.startsWith('custom-')}
											<span
												class="pt-1.5 text-[0.6rem] text-bgm-grey/70 flex-shrink-0 select-none"
												>自定义</span
											>
										{/if}
										{#if changed}
											<button
												class="mt-0.5 flex-shrink-0 rounded border-0 bg-bgm-teal/10 px-1 text-[0.6rem] leading-5 text-bgm-teal cursor-pointer hover:bg-bgm-teal/15"
												title="将这一整行同步到其他曲目中文字相同的自动行"
												onclick={() => openGlobalReplace(row)}>全局替换</button
											>
										{/if}
										<button
											class="mt-0.5 flex-shrink-0 w-5 h-6 border-0 bg-transparent rounded text-bgm-grey cursor-pointer opacity-0 group-hover:opacity-100 focus:opacity-100 hover:text-[#B32424] hover:bg-bgm-grey/10 transition-opacity"
											title="删除这一行"
											aria-label="删除这一行"
											onclick={() => removeRow(current, row)}>×</button
										>
									</div>
								{/each}
								<button
									class="mt-0.5 border border-dashed border-bgm-grey/30 bg-transparent rounded-md py-1 text-[0.68rem] text-bgm-grey cursor-pointer hover:text-bgm-teal hover:border-bgm-teal/50"
									onclick={() => insertAfter(current, null, [''])}>＋ 加一行</button
								>
							</div>
						</div>
					</div>
				{:else}
					<div class="flex-1 min-h-0 flex flex-col">
						<p class="mx-3 mt-2 text-[0.68rem] text-bgm-grey flex-shrink-0">
							以下职位行连同顺序会原样写进{current.isAlbum
								? '条目级制作人员'
								: '本曲的曲目信息（时长、注释、艺术家由导入流程另补）'}。
						</p>
						<div
							class="flex-1 min-h-0 mx-3 mb-2 mt-1 overflow-y-auto rounded-md border border-bgm-grey/25 bg-white px-2.5 py-2"
						>
							{#if previewLines.length === 0}
								<p class="text-[0.74rem] text-bgm-grey">这首还没有任何职位行。</p>
							{/if}
							{#each previewLines as line}
								<p class="text-[0.78rem] leading-6">
									<span class="text-bgm-pink">{line.role}</span><span class="text-bgm-grey">：</span
									><span class="text-[#333]">{line.text}</span>
								</p>
							{/each}
						</div>
						<div class="mx-3 mb-2 flex items-center gap-2 text-[0.65rem] text-bgm-grey flex-shrink-0">
							<span class="tabular-nums"
								>{previewSummary.roles} 个职位 / {previewSummary.names} 人</span
							>
							{#if currentInfo.nameless > 0}
								<span class="text-bgm-grey/40">·</span>
								<span>{currentInfo.nameless} 行缺人名，不会写入</span>
							{/if}
						</div>
					</div>
				{/if}

				<footer
					class="px-3 py-1.5 border-t border-bgm-grey/15 flex items-center gap-2 text-[0.65rem] text-bgm-grey flex-wrap flex-shrink-0"
				>
					<span class="tabular-nums">{current.isAlbum ? '本专辑写入' : '本曲写入'} {currentInfo.written} 条</span>
					{#if currentInfo.custom > 0}
						<span class="text-bgm-grey/40">·</span>
						<span class="tabular-nums">{currentInfo.custom} 条自定义职位</span>
					{/if}
					{#if currentInfo.nameless > 0}
						<span class="text-bgm-grey/40">·</span>
						<span class="tabular-nums">{currentInfo.nameless} 行缺人名</span>
					{/if}
					{#if currentInfo.flagged > 0}
						<span class="text-bgm-grey/40">·</span>
						<span class="tabular-nums text-[#8A5A12]">{currentInfo.flagged} 行需核对</span>
					{/if}
					{#if currentInfo.changed > 0}
						<span class="text-bgm-grey/40">·</span>
						<span class="tabular-nums text-[#8A5A12]">{currentInfo.changed} 处改动</span>
					{/if}
					<span class="ml-auto">
						{#if currentInfo.flagged > 0}
							<span class="text-[#8A5A12]">「两级」= 歌词里叠写了两个职位，已合并成「基础-子」</span>
							<span class="text-bgm-grey/40">· </span>
						{/if}
						一行一条「职位：人名」· 回车插行 · 空行退格删行 · 可整段粘贴
					</span>
				</footer>
			{/if}
		</section>
	</div>

	<!-- 底部：整次导入的取舍 -->
	<footer class="flex items-center justify-end gap-2 px-4 py-2.5 border-t border-bgm-grey/20 flex-shrink-0">
		<p class="mr-auto text-[0.65rem] text-bgm-grey">取消 = 整次导入中止，条目不会被改动</p>
		<Button onclick={async () => cancel()} disabled={busy || submitting}>取消导入</Button>
		<Button
			onclick={async () => confirm()}
			disabled={busy || submitting}
			class="!bg-bgm-pink !text-white">{busy || submitting ? '正在应用…' : '采用并继续'}</Button
		>
	</footer>
</Dialog>