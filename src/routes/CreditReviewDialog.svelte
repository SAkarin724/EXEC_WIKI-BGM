<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { SvelteMap, SvelteSet } from 'svelte/reactivity';
	import type { Staff } from '$lib/db';
	import { queryNameOrAliasBulk } from '$lib/db';
	import type {
		CreditCandidateFlag,
		CreditReviewData,
		CreditReviewDecision
	} from '$lib/importSource';
	import { lyricLines, rowMatchesLyric } from '$lib/importSource/creditText';
	import { splitReviewTitle } from '$lib/importSource/titles';
	import {
		analyzeDraft,
		annotateDraftText,
		creditsFromDraftText,
		draftDocumentFromTexts,
		lyricIndexForEditorLine,
		parseDraftRows,
		restoreDraftLine,
		type DraftBaselineRow,
		type DraftOrigin
	} from '$lib/importSource/creditReviewDraft';
	import {
		applyLiteralReplace,
		previewLiteralReplace
	} from '$lib/importSource/creditReviewEdits';
	import {
		buildRelationEntries,
		buildWikiPreviewRows,
		collectTrackRelationNames,
		countRelationStates,
		filterRelationEntries,
		RELATION_STATES,
		type RelationEntry,
		type RelationState
	} from '$lib/importSource/creditReviewRelations';
	import Gallery from './Gallery.svelte';
	import RkgkEditor from './RkgkEditor.svelte';
	import WikiName from './WikiName.svelte';

	interface ReviewSection {
		key: number;
		songId: number;
		title: string;
		/** 当前可编辑的中文主标题／英文副标题，实时同步左栏与确认结果。 */
		titleZh: string;
		titleEn: string;
		/** 仅作修改判定的初值，不随输入变化。 */
		sourceTitleZh: string;
		sourceTitleEn: string;
		lyric: string;
		isAlbum: boolean;
		url?: string;
		baseline: DraftBaselineRow[];
		flags: (CreditCandidateFlag | null)[];
		text: string;
	}

	interface RelationDecisions {
		removed: string[];
		dupResolution: [string, number][];
	}

	interface Props {
		data: CreditReviewData;
		onconfirm: (decisions: CreditReviewDecision[], relations: RelationDecisions) => void | Promise<void>;
		oncancel: () => void;
		busy?: boolean;
		error?: string | null;
		dupResolution: SvelteMap<string, number>;
		removedRela: SvelteSet<string>;
		showRelaDB?: boolean;
		libraryVersion?: number;
	}
	let {
		data,
		onconfirm,
		oncancel,
		busy = false,
		error = null,
		dupResolution,
		removedRela,
		showRelaDB = $bindable(false),
		libraryVersion = 0
	}: Props = $props();

	const sourceName = $derived(data.sourceName ?? '源站');
	const ignoreRawRelease = () => {};

	// 仅在窗口打开时从源数据取初值；之后已提交草稿是唯一事实来源。
	// svelte-ignore state_referenced_locally
	let sections = $state<ReviewSection[]>(
		data.tracks.map((track, key) => {
			const baseline = track.lines.map((line) => ({
				text: `${line.role}：${line.names.join('、')}`,
				raw: line.raw
			}));
			const initialTitle = splitReviewTitle(track.title);
			return {
				key,
				songId: track.songId,
				title: track.title,
				titleZh: initialTitle.zh,
				titleEn: initialTitle.en,
				sourceTitleZh: initialTitle.zh,
				sourceTitleEn: initialTitle.en,
				lyric: track.lyric ?? '',
				isAlbum: track.kind === 'album',
				url: track.url,
				baseline,
				flags: track.lines.map((line) => line.flag ?? null),
				text: draftDocumentFromTexts(baseline.map((row) => row.text))
			};
		})
	);

	// 关联选择先在本窗口暂存；确认成功才并入主编辑器。原关联库添加是显式全局操作。
	// svelte-ignore state_referenced_locally
	let workingDup = $state(new SvelteMap<string, number>([...dupResolution.entries()]));
	// svelte-ignore state_referenced_locally
	let workingRemoved = $state(new SvelteSet<string>([...removedRela]));

	let currentIndex = $state(0);
	let query = $state('');
	let onlyPending = $state(false);
	let compact = $state(false);
	let listOpen = $state(false);
	let rightMode = $state<'lyrics' | 'wiki'>('lyrics');
	let rightModeBeforeLookup = $state<'lyrics' | 'wiki'>('lyrics');
	let viewMode = $state<'editor' | 'lookup'>('editor');
	let relationFilter = $state<RelationState | null>(null);
	let submitting = $state(false);

	let locate = $state<{ line: number; seq: number } | null>(null);
	let locateSeq = 0;
	let editorReady = $state<{ focus: () => void } | undefined>();
	let activeEditorLine = $state<number | null>(null);
	let lyricBody = $state<HTMLDivElement | undefined>();
	let lookupInput = $state<HTMLInputElement | undefined>();

	let findText = $state('');
	let replaceText = $state('');
	let caseSensitive = $state(false);

	onMount(() => {
		const mq = window.matchMedia('(max-width: 58rem)');
		const apply = () => {
			compact = mq.matches;
			if (!compact) listOpen = false;
		};
		apply();
		mq.addEventListener('change', apply);
		return () => mq.removeEventListener('change', apply);
	});

	const analyses = $derived(sections.map((section) => analyzeDraft(section.text, section.baseline, section.flags)));
	function titleChanged(section: ReviewSection): boolean {
		return (
			section.titleZh.trim() !== section.sourceTitleZh.trim() ||
			section.titleEn.trim() !== section.sourceTitleEn.trim()
		);
	}
	function displayTitle(section: ReviewSection): string {
		return section.titleZh.trim() || section.sourceTitleZh || section.title;
	}
	const totals = $derived.by(() => {
		const sum = analyses.reduce(
			(total, info) => ({
				written: total.written + info.written,
				changed: total.changed + info.changed,
				custom: total.custom + info.custom,
				flagged: total.flagged + info.flagged
			}),
			{ written: 0, changed: 0, custom: 0, flagged: 0 }
		);
		return { ...sum, changed: sum.changed + sections.filter(titleChanged).length };
	});

	const trackOrders = $derived.by(() => {
		let order = 0;
		return sections.map((section) => (section.isAlbum ? 0 : ++order));
	});
	const trackCount = $derived(sections.filter((section) => !section.isAlbum).length);
	const current = $derived(sections[currentIndex] ?? sections[0]);
	const currentAnalysis = $derived(analyses[currentIndex] ?? analyses[0]);
	const currentMarkedLines = $derived(
		currentAnalysis
			? currentAnalysis.rows
					.filter((_, index) => currentAnalysis.rowStates[index] !== 'matched')
					.map((row) => row.line + 1)
			: []
	);
	const currentCredits = $derived(creditsFromDraftText(current?.text ?? ''));
	const lines = $derived(current ? lyricLines(current.lyric) : []);
	const activeLyricIndex = $derived(
		activeEditorLine !== null && current && currentAnalysis
			? lyricIndexForEditorLine(currentAnalysis, current.baseline, lines, activeEditorLine)
			: null
	);

	$effect(() => {
		const index = activeLyricIndex;
		if (index === null || rightMode !== 'lyrics' || viewMode !== 'editor') return;
		void tick().then(() => {
			if (index !== activeLyricIndex || rightMode !== 'lyrics' || viewMode !== 'editor') return;
			const body = lyricBody;
			const target = body?.querySelector<HTMLElement>(`[data-review-lyric-index="${index}"]`);
			if (!body || !target) return;
			const bodyRect = body.getBoundingClientRect();
			const targetRect = target.getBoundingClientRect();
			const zoom = bodyRect.height / body.offsetHeight || 1;
			const above = (targetRect.top - bodyRect.top) / zoom;
			const below = (targetRect.bottom - bodyRect.bottom) / zoom;
			if (above < 0) body.scrollTop += above - 6;
			else if (below > 0) body.scrollTop += below + 6;
		});
	});

	function pending(info: (typeof analyses)[number]): boolean {
		return info.rows.length === 0 || info.nameless > 0 || info.flagged > 0;
	}

	const visible = $derived(
		sections
			.map((section, index) => ({ section, index, info: analyses[index] }))
			.filter(({ section, index, info }) => {
				if (onlyPending && !pending(info)) return false;
				const q = query.trim().toLowerCase();
				if (!q) return true;
				const order = String(trackOrders[index]);
				return (
					section.title.toLowerCase().includes(q) ||
					section.titleZh.toLowerCase().includes(q) ||
					section.titleEn.toLowerCase().includes(q) ||
					order.includes(q) ||
					order.padStart(2, '0').includes(q)
				);
			})
	);

	const sourceTracks = $derived(
		sections.map((section) => ({
			key: section.key,
			title: displayTitle(section),
			text: section.text,
			isAlbum: section.isAlbum
		}))
	);
	const searchPlan = $derived(previewLiteralReplace(sourceTracks, findText, replaceText, caseSensitive));
	const pendingCurrentChange = $derived(searchPlan.tracks.find((track) => track.key === currentIndex));
	const pendingCredits = $derived(
		pendingCurrentChange ? creditsFromDraftText(pendingCurrentChange.after) : currentCredits
	);
	const rightPending = $derived(viewMode === 'lookup' && rightMode === 'wiki' && searchPlan.hitLines > 0);
	const rightCredits = $derived(rightPending ? pendingCredits : currentCredits);

	const currentTrackNames = $derived(collectTrackRelationNames(currentCredits));
	const pendingTrackNames = $derived(rightPending ? collectTrackRelationNames(pendingCredits) : []);

	let candidatesByName = $state.raw(new Map<string, Staff[]>());
	let cacheVersion = -1;
	const candidateCache = new Map<string, Staff[]>();
	let lookupGeneration = 0;

	$effect(() => {
		const version = libraryVersion;
		const names = [...new Set([...currentTrackNames, ...pendingTrackNames])];
		if (cacheVersion !== version) {
			candidateCache.clear();
			cacheVersion = version;
		}
		const missing = names.filter((name) => !candidateCache.has(name));
		if (missing.length === 0) {
			candidatesByName = new Map(candidateCache);
			return;
		}
		const generation = ++lookupGeneration;
		void queryNameOrAliasBulk(missing).then((rows) => {
			if (generation !== lookupGeneration) return;
			missing.forEach((name, index) => candidateCache.set(name, rows[index] ?? []));
			candidatesByName = new Map(candidateCache);
		});
	});

	const actualEntries = $derived(
		buildRelationEntries(currentTrackNames, candidatesByName, workingRemoved, workingDup)
	);
	const pendingEntries = $derived(
		buildRelationEntries(pendingTrackNames, candidatesByName, workingRemoved, workingDup)
	);
	const rightEntries = $derived(rightPending ? pendingEntries : actualEntries);
	const rightCounts = $derived(countRelationStates(rightEntries));
	const rightEntriesMap = $derived(new Map(rightEntries.map((entry) => [entry.name, entry])));
	const rightRows = $derived(
		buildWikiPreviewRows(rightCredits, rightEntries, rightMode === 'wiki' ? relationFilter : null)
	);
	const topEntries = $derived(filterRelationEntries(actualEntries, rightMode === 'wiki' ? relationFilter : null));
	const topVisibleNames = $derived(new Set(topEntries.map((entry) => entry.name)));
	const topRelaMap = $derived(
		new Map(currentTrackNames.map((name) => [name, candidatesByName.get(name) ?? []]))
	);
	const changedRoles = $derived.by(() => {
		const roles = new Set<string>();
		if (!rightPending) return roles;
		for (const role of new Set([...Object.keys(currentCredits), ...Object.keys(pendingCredits)])) {
			if (JSON.stringify(currentCredits[role] ?? null) !== JSON.stringify(pendingCredits[role] ?? null)) {
				roles.add(role);
			}
		}
		return roles;
	});

	function selectSong(index: number) {
		if (index === currentIndex) return;
		activeEditorLine = null;
		currentIndex = index;
		locate = null;
		listOpen = false;
		if (viewMode === 'lookup') void tick().then(() => lookupInput?.focus());
	}

	function onEditorLine(line: number) {
		if (viewMode !== 'editor' || !current) return;
		activeEditorLine = line;
	}

	function toggleRight() {
		rightMode = rightMode === 'wiki' ? 'lyrics' : 'wiki';
	}

	function openLookup() {
		if (viewMode === 'lookup') {
			void tick().then(() => lookupInput?.focus());
			return;
		}
		rightModeBeforeLookup = rightMode;
		rightMode = 'wiki';
		viewMode = 'lookup';
		void tick().then(() => lookupInput?.focus());
	}

	function closeLookup() {
		if (viewMode !== 'lookup') return;
		viewMode = 'editor';
		rightMode = rightModeBeforeLookup;
		void tick().then(() => editorReady?.focus());
	}

	function toggleLookup() {
		if (viewMode === 'lookup') closeLookup();
		else openLookup();
	}

	function handleShortcut(event: KeyboardEvent) {
		if (event.key === 'Escape' && viewMode === 'lookup') {
			event.preventDefault();
			event.stopPropagation();
			closeLookup();
			return;
		}
		if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
		const key = event.key.toLowerCase();
		if (event.shiftKey && key === 'f') {
			event.preventDefault();
			event.stopPropagation();
			toggleLookup();
		} else if (!event.shiftKey && key === 'e') {
			event.preventDefault();
			event.stopPropagation();
			toggleRight();
		}
	}

	function revealLine(line: number) {
		locate = { line: line + 1, seq: ++locateSeq };
		editorReady?.focus();
	}

	interface LyricDisplay {
		tone: 'plain' | 'matched' | 'edited' | 'deleted';
		origin?: DraftOrigin;
		baselineIndex?: number;
	}
	function lyricState(sectionIndex: number, line: string): LyricDisplay {
		const section = sections[sectionIndex];
		const info = analyses[sectionIndex];
		for (const origin of info.origins) {
			const baseline = section.baseline[origin.baselineIndex];
			if (baseline.raw && rowMatchesLyric(baseline.raw, line)) {
				return {
					tone: origin.state === 'deleted' ? 'deleted' : origin.state,
					origin,
					baselineIndex: origin.baselineIndex
				};
			}
		}
		return { tone: 'plain' };
	}

	function lyricToneClass(tone: LyricDisplay['tone']): string {
		if (tone === 'matched') return 'is-matched';
		if (tone === 'edited') return 'is-edited';
		if (tone === 'deleted') return 'is-deleted';
		return 'is-plain';
	}

	function activateLyric(sectionIndex: number, line: string) {
		const section = sections[sectionIndex];
		const state = lyricState(sectionIndex, line);
		if (state.origin?.rowIndex != null) {
			const row = analyses[sectionIndex].rows[state.origin.rowIndex];
			if (row) revealLine(row.line);
			return;
		}
		if (state.origin?.state === 'deleted' && state.baselineIndex != null) {
			const restored = restoreDraftLine(section.text, state.baselineIndex, section.baseline, analyses[sectionIndex]);
			section.text = restored.text;
			void tick().then(() => revealLine(restored.line));
		}
	}

	function writeTrackAnnotationStyle(style: 'tracks' | 'parts'): string {
		const clean = parseDraftRows(current.text)
			.filter((row) => row.roleId && row.names.length > 0)
			.map((row) => `${row.roleId}：${row.names.join('、')}`)
			.join('\n');
		return style === 'parts' ? annotateDraftText(clean, trackOrders[currentIndex]) : clean;
	}

	function onEditorReady(controls: { focus: () => void }) {
		editorReady = controls;
	}

	const RELATION_PALETTE: Record<
		RelationState,
		{ pale: string; border: string; ink: string; solid: string }
	> = {
		linked: { pale: '#F1F9FC', border: '#69B8D2', ink: '#006D95', solid: '#2A94B8' },
		none: { pale: '#FDF0F3', border: '#E6A8B5', ink: '#A13F58', solid: '#D2647D' },
		conflict: { pale: '#FFF7E8', border: '#E2B667', ink: '#8A5A12', solid: '#D19A36' },
		removed: { pale: '#F4F1F2', border: '#C9BEC2', ink: '#6E6469', solid: '#85777D' }
	};
	function relationChipStyle(state: RelationState, active: boolean): string {
		const palette = RELATION_PALETTE[state];
		return active
			? `background:${palette.solid};color:#fff;border-color:${palette.solid};`
			: `background:${palette.pale};color:${palette.ink};border-color:${palette.border};`;
	}

	function relationLabel(state: RelationState): string {
		if (state === 'linked') return '已关联';
		if (state === 'none') return '未匹配';
		if (state === 'conflict') return '重名';
		return '已解除';
	}

	function toggleRelationFilter(state: RelationState) {
		relationFilter = relationFilter === state ? null : state;
	}

	function commitReplacement(keys?: ReadonlySet<string | number>) {
		const drafts = new Map<string | number, string>(sections.map((section) => [section.key, section.text]));
		const applied = applyLiteralReplace(drafts, searchPlan.tracks, keys);
		for (const [key, change] of applied) {
			const section = sections[Number(key)];
			if (section) section.text = change.after;
		}
	}

	function cancel() {
		if (submitting || busy) return;
		oncancel();
	}

	async function confirm() {
		if (submitting || busy) return;
		const decisions: CreditReviewDecision[] = sections.map((section) => {
			const edit = titleChanged(section);
			return {
				songId: section.songId,
				credits: creditsFromDraftText(section.text),
				...(edit
					? {
							titleEdit: {
								primary: section.titleZh.trim() || section.sourceTitleZh,
								secondary: section.titleEn.trim()
							}
						}
					: {})
			};
		});
		const relations: RelationDecisions = {
			removed: [...workingRemoved],
			dupResolution: [...workingDup.entries()].map(([name, index]) => [name, index] as [string, number])
		};
		submitting = true;
		try {
			await onconfirm(decisions, relations);
		} finally {
			submitting = false;
		}
	}
</script>

<svelte:window onkeydown={handleShortcut} />

<div class="review-layer">
	<div class="review-backdrop"></div>
	<div
		class="review-window"
		role="dialog"
		aria-modal="true"
		aria-label="歌词里的词曲信息"
		data-review-region="window"
	>
		<header class="review-titlebar" data-review-region="titlebar">
			<div class="review-heading">
				<h2>歌词里的词曲信息</h2>
				<p>逐曲校对 · 当前曲目人物与维基信息</p>
			</div>
			<div class="review-stats" aria-label="校对汇总">
				<span class="review-stat review-stat-written">已写 {totals.written} 条</span>
				<span class="review-stat review-stat-edited {totals.changed > 0 ? '' : 'is-zero'}">改动 {totals.changed} 处</span>
				<span class="review-stat review-stat-check {totals.flagged > 0 ? '' : 'is-zero'}">需核对 {totals.flagged} 行</span>
			</div>
		</header>

		{#if error}
			<div role="alert" class="review-error">导入没有完成：{error}。可修正后重试，或取消整次导入。</div>
		{/if}

		<section class="review-people" data-review-region="people" aria-label="当前曲目人物">
			{#if current}
				<Gallery
					relaMap={topRelaMap}
					dupResolution={workingDup}
					removedRela={workingRemoved}
					bind:showRelaDB
					visibleNames={topVisibleNames}
					alignRight
					class="h-full"
				/>
			{/if}
		</section>

		<div class="review-workspace" data-review-region="workspace">
			{#if compact && listOpen}
				<button
					type="button"
					class="review-rail-scrim"
					aria-label="收起曲目清单"
					onclick={() => (listOpen = false)}
				></button>
			{/if}

			<aside class="review-rail {compact ? `is-compact ${listOpen ? 'is-open' : ''}` : ''}" data-review-region="rail">
				<div class="review-rail-top">
					<input
						type="search"
						class="review-track-search"
						placeholder="搜索曲目或序号…"
						aria-label="搜索曲目或序号"
						bind:value={query}
					/>
					<label class="review-pending-toggle">
						<input type="checkbox" bind:checked={onlyPending} />
						<span class="review-checkbox" aria-hidden="true">✓</span>
						<span>只看待处理</span>
					</label>
				</div>
				<ul class="review-track-list">
					{#each visible as { section, index, info } (section.key)}
						{@const active = index === currentIndex}
						{@const changedCount = info.changed + (titleChanged(section) ? 1 : 0)}
						<li>
							<button
								type="button"
								data-track-key={section.key}
								aria-current={active ? 'true' : undefined}
								class="review-track {active ? 'is-active' : ''}"
								onclick={() => selectSong(index)}
							>
								<span class="review-track-line">
									<span class="review-track-seq">{section.isAlbum ? '专' : String(trackOrders[index]).padStart(2, '0')}</span>
									<span class="review-track-title" title={displayTitle(section)}>{displayTitle(section)}</span>
									{#if changedCount > 0}
										<span
											class="review-changed-badge"
											title="本曲有 {changedCount} 处改动"
											aria-label="本曲有 {changedCount} 处改动">{changedCount}</span
										>
									{/if}
								</span>
								<span class="review-track-count">{info.written} 条制作人员</span>
							</button>
						</li>
					{/each}
					{#if visible.length === 0}
						<li class="review-track-empty">没有匹配的曲目</li>
					{/if}
				</ul>
				<div class="review-rail-foot">{trackCount} 首曲目 · {totals.written} 条制作人员</div>
			</aside>

			<div class="review-main">
				{#if compact}
					<button
						type="button"
						class="review-rail-toggle"
						onclick={() => (listOpen = !listOpen)}
						aria-expanded={listOpen}>{current?.isAlbum ? '专辑' : `${trackOrders[currentIndex]} / ${trackCount}`}</button
					>
				{/if}

				<div class="review-context" data-review-region="context">
					{#if viewMode === 'lookup'}
						<span class="review-scope-pill">全部 {trackCount} 首</span>
						<div class="review-context-titles">
							<h3>全局查找与替换</h3>
							<p>字面文本匹配 · 修改尚未应用 · 仍对照关联库</p>
						</div>
					{:else}
						<span class="review-order-pill"
							>{current?.isAlbum ? '专辑' : `${String(trackOrders[currentIndex]).padStart(2, '0')} / ${trackCount}`}</span
						>
						<div class="review-context-titles">
							<input
								class="review-title-input review-title-zh"
								type="text"
								aria-label={current?.isAlbum ? '中文专辑名' : '中文曲名'}
								spellcheck="false"
								autocomplete="off"
								placeholder={current?.isAlbum ? '中文专辑名' : '中文曲名'}
								title={current?.title}
								bind:value={sections[currentIndex].titleZh}
							/>
							<input
								class="review-title-input review-title-en"
								type="text"
								aria-label={current?.isAlbum ? '英文专辑名' : '英文曲名'}
								spellcheck="false"
								autocomplete="off"
								placeholder={current?.isAlbum ? '添加英文专辑名' : '添加英文名'}
								bind:value={sections[currentIndex].titleEn}
							/>
						</div>
					{/if}
					<div class="review-context-actions">
						<button
							type="button"
							class="review-switch-button"
							title="切换右侧歌词与维基预览（Ctrl+E）"
							onclick={toggleRight}>{rightMode === 'lyrics' ? '切换预览' : '切换歌词'}</button
						>
						<kbd>Ctrl+E</kbd>
					</div>
				</div>

				<div class="review-panes" data-review-region="panes">
					<section class="review-editor-pane" data-review-region="editor">
						<div class="review-pane-bar review-editor-bar {viewMode === 'lookup' ? 'is-lookup' : ''}" data-review-region="editor-bar">
							{#if viewMode === 'lookup'}
								<button type="button" class="review-lookup-back" onclick={closeLookup}>← 返回编辑器 Esc</button>
								<span class="review-lookup-tag">全局查找台 · Ctrl+Shift+F</span>
							{:else}
								<strong class="review-pane-title">制作人员编辑器</strong>
								<span class="review-pane-hint">rkgk · Ctrl+F 搜索 / 替换</span>
							{/if}
						</div>

						<div class="review-editor-work">
							<div
								class="review-code-wrap {viewMode === 'lookup' ? 'is-behind-lookup' : ''}"
								aria-hidden={viewMode === 'lookup'}
							>
								{#key currentIndex}
									<RkgkEditor
										bind:value={sections[currentIndex].text}
										onUpdate={ignoreRawRelease}
										writeTrackInfoFromRelease={writeTrackAnnotationStyle}
										locateCommand={locate}
										onready={onEditorReady}
										oncaretlinechange={onEditorLine}
										reviewModifiedLines={currentMarkedLines}
										editorClass="review-code-editor"
										styles={{
											'&': {
												height: '100%',
												backgroundColor: '#FFFEFB',
												fontSize: '13px'
											},
											'.cm-scroller': { backgroundColor: '#FFFEFB' },
											'.cm-gutters': { backgroundColor: '#FFFEFB', color: '#A79EA2', border: 'none' },
											'.cm-activeLine': { backgroundColor: 'transparent' },
											'.cm-activeLineGutter': { backgroundColor: 'transparent' },
											'.cm-line': { borderRadius: '4px', padding: '0 8px' },
											'.cm-line.cm-review-modified-line': { backgroundColor: '#FEF3C7' },
											'.cm-line.cm-review-focus-line': {
												backgroundColor: '#FFF8FA',
												boxShadow: 'inset 0 0 0 1px #C8587D'
											},
											'.cm-line.cm-review-modified-line.cm-review-focus-line': {
												backgroundColor: '#FEF3C7',
												boxShadow: 'inset 0 0 0 1px #C8587D'
											}
										}}
									/>
								{/key}
							</div>

							{#if viewMode === 'lookup'}
								<div class="review-lookup" data-lookup-pane>
									<div class="review-lookup-fields">
										<label for="review-global-find">查找 · 字面文本</label>
										<div class="review-find-wrap">
											<input
												bind:this={lookupInput}
												id="review-global-find"
												type="text"
												aria-label="全局查找字面文本"
												spellcheck="false"
												placeholder="输入要查找的片段…"
												bind:value={findText}
											/>
											<button
												type="button"
												aria-label="区分大小写"
												aria-pressed={caseSensitive}
												title={caseSensitive ? 'Aa 已开启 · 区分大小写' : 'Aa 已关闭 · 忽略大小写'}
												class="review-case-toggle {caseSensitive ? 'is-active' : ''}"
												onclick={() => (caseSensitive = !caseSensitive)}>Aa</button
											>
										</div>
										<label for="review-global-replace" class="review-replace-label">替换为</label>
										<input
											id="review-global-replace"
											type="text"
											aria-label="全局替换为"
											spellcheck="false"
											placeholder="留空则删除命中的片段"
											class="review-replace-input"
											bind:value={replaceText}
										/>
									</div>

									<div class="review-lookup-meta">
										<span class="review-scope-all">全部曲目 · {trackCount}</span>
										<span class="review-case-hint">{caseSensitive ? 'Aa 已开启 · 区分大小写' : 'Aa 已关闭 · 忽略大小写'}</span>
										<span class="review-total-hint"
											>{findText ? `命中 ${searchPlan.tracks.length} 首 · ${searchPlan.hitLines} 行` : '输入片段后开始查找'}</span
										>
									</div>

									<div class="review-lookup-results" aria-label="全局查找结果">
										{#if !findText}
											<p class="review-lookup-empty">输入字面片段后，将在全部曲目中查找并列出原句与拟改句。</p>
										{:else if searchPlan.tracks.length === 0}
											<p class="review-lookup-empty">没有曲目包含这段文字。</p>
										{:else}
											{#each searchPlan.tracks as change (change.key)}
												{@const section = sections[Number(change.key)]}
												<div class="review-lookup-group">
													<button type="button" class="review-lookup-group-head" onclick={() => selectSong(Number(change.key))}>
														<span class="review-lookup-seq">{String(trackOrders[Number(change.key)]).padStart(2, '0')}</span>
														<span class="review-lookup-title">{displayTitle(section)}</span>
														<span class="review-lookup-count">{change.hits.length} 行</span>
													</button>
													{#each change.hits as hit (hit.line)}
														<div class="review-lookup-hit">
															<span class="review-sign old">−</span>
															<span class="review-old-line">{hit.before}</span>
															<span class="review-sign new">+</span>
															<span class="review-new-line">{hit.after}</span>
														</div>
													{/each}
												</div>
											{/each}
										{/if}
									</div>

									<div class="review-lookup-actions">
										<span>Esc 返回不应用；结果只进入右侧待应用预览</span>
										<button
											type="button"
											class="review-replace-track"
											disabled={!pendingCurrentChange || current?.isAlbum}
											onclick={() => commitReplacement(new Set([currentIndex]))}
											>替换本曲 {pendingCurrentChange?.hits.length ?? 0} 行</button
										>
										<button
											type="button"
											class="review-replace-all"
											disabled={searchPlan.hitLines === 0}
											onclick={() => commitReplacement()}>全部替换 {searchPlan.hitLines} 行</button
										>
									</div>
								</div>
							{/if}
						</div>

						<div class="review-editor-foot">
							<span>rkgk · Tree-sitter · {currentAnalysis?.rows.length ?? 0} 行 · lint / 补全与主工具同源</span>
							<span>Ctrl+Space 补全 · Ctrl+F 搜索替换 · Ctrl+Z 撤销</span>
						</div>
					</section>

					<section class="review-right-pane" data-review-region="right">
						{#if rightMode === 'lyrics'}
							<div class="review-pane-bar">
								<div class="review-pane-heading">
									<strong class="review-pane-title">歌词对照</strong>
									{#if current?.url}
										<a
											class="review-source-link"
											href={current.url}
											target="_blank"
											rel="noopener noreferrer"
											title="在{sourceName}打开{current.isAlbum ? '这张专辑' : '这首曲目'}">{sourceName} ↗</a
										>
									{/if}
								</div>
								<span class="review-pane-hint">原始歌词 · 只读 · 颜色只表示状态</span>
							</div>
							<div class="review-lyrics-body" bind:this={lyricBody}>
								{#if lines.length === 0}
									<p class="review-lyrics-empty">这首没有歌词文本，可在中间编辑器手填制作人员。</p>
								{:else}
									{#each lines as line, lyricIndex}
										{@const state = lyricState(currentIndex, line)}
										{@const editorActive = lyricIndex === activeLyricIndex}
										<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
										<div
											role={state.tone !== 'plain' ? 'button' : undefined}
											class="review-lyric {lyricToneClass(state.tone)} {editorActive
												? 'is-editor-active'
												: ''}"
											data-review-lyric-index={lyricIndex}
											aria-current={editorActive ? 'true' : undefined}
											title={state.tone === 'deleted'
												? '这一行对应的职位已删除，点击恢复原自动行'
												: state.tone === 'edited'
													? '已修改，点击定位到编辑行'
													: state.tone === 'matched'
														? '已匹配，点击定位到编辑行'
														: undefined}
											onclick={() => { if (state.tone !== 'plain' && viewMode === 'editor') activateLyric(currentIndex, line); }}
											onkeydown={(event) => {
												if (viewMode === 'editor' && state.tone !== 'plain' && (event.key === 'Enter' || event.key === ' ')) {
													event.preventDefault();
													activateLyric(currentIndex, line);
												}
											}}
											tabindex={state.tone !== 'plain' ? 0 : undefined}
										>{line}</div>
									{/each}
								{/if}
							</div>
						{:else}
							<div class="review-pane-bar {rightPending ? 'is-pending' : 'is-wiki'}">
								<div class="review-wiki-heading">
									<strong class="review-pane-title">{rightPending ? '修改后预览' : '维基预览'}</strong>
									{#if rightPending}
										<span class="review-pending-pill">暂未应用</span>
									{/if}
									{#if current?.url}
										<a
											class="review-source-link"
											href={current.url}
											target="_blank"
											rel="noopener noreferrer"
											title="在{sourceName}打开{current.isAlbum ? '这张专辑' : '这首曲目'}">{sourceName} ↗</a
										>
									{/if}
								</div>
								<span class="review-pane-hint">{rightPending
									? '当前曲目 · 修改后会重新比对关联库'
									: '当前曲目 · 对照关联库与维基主名'}</span>
							</div>
							<div class="review-chips" aria-label="维基关联状态筛选">
								{#each RELATION_STATES as state}
									{@const active = relationFilter === state}
									<button
										type="button"
										aria-pressed={active}
										class="review-chip"
										style={relationChipStyle(state, active)}
										onclick={() => toggleRelationFilter(state)}><span aria-hidden="true">●</span> {relationLabel(state)} {rightCounts[state]}</button
									>
								{/each}
							</div>
							<div class="review-wiki-body">
								{#if rightRows.length === 0}
									<p class="review-lookup-empty">
										{rightCredits && Object.keys(rightCredits).length > 0 && relationFilter
											? '当前曲目没有此状态的姓名，可再点一次状态恢复全部。'
											: '当前曲目还没有可写入的制作人员。'}
									</p>
								{:else}
									{#each rightRows as row (row.roleId)}
										{@const changed = rightPending && changedRoles.has(row.roleId)}
										<div class="review-wiki-row {changed ? 'is-changed' : ''}">
											<span class="review-wiki-role {changed ? 'is-changed' : ''}">{row.roleId}</span>
											<span class="review-wiki-names">
												{#each row.names as name, index}{#if index > 0}<span class="review-comma">、</span>{/if}<WikiName {name} entries={rightEntriesMap} />{/each}
											</span>
										</div>
									{/each}
								{/if}
							</div>
							<div class="review-wiki-foot {rightPending ? 'is-pending' : ''}">
								{#if rightPending}
									待改姓名也会解析关联库；只有执行替换才写入真实数据
								{:else if relationFilter}
									已应用筛选：{relationLabel(relationFilter)} · 右侧只保留含{relationLabel(relationFilter)}姓名的职位；头部同步只保留对应占位。再次点击同一状态恢复全部。
								{:else}
									已关联人物显示 BGM 链接与库中主名；粉色表示重名冲突，灰色为已取消关联
								{/if}
							</div>
						{/if}
					</section>
				</div>
			</div>
		</div>

		<footer class="review-footer" data-review-region="footer">
			<span class="review-cancel-help">取消导入 = 整次导入中止，条目不会被改动</span>
			<span class="review-global-hint">当前曲目人物在头部集中核对 · 单击头像处理关联 · 拖选歌词可复制</span>
			<div class="review-footer-actions">
				<button type="button" class="review-cancel-button" disabled={busy || submitting} onclick={cancel}>取消导入</button>
				<button type="button" class="review-confirm-button" disabled={busy || submitting} onclick={confirm}
					>{busy || submitting ? '正在应用…' : '采用并继续'}</button
				>
			</div>
		</footer>
	</div>
</div>

<style>
	.review-layer {
		position: fixed;
		inset: 0;
		z-index: 5;
		display: flex;
		align-items: center;
		justify-content: center;
		pointer-events: none;
		font-family: 'Microsoft YaHei', sans-serif;
	}
	.review-backdrop {
		position: absolute;
		inset: 0;
		background: #f5f0ee;
		pointer-events: auto;
	}
	.review-window {
		position: relative;
		width: min(1500px, calc(100vw - 24px));
		height: min(1060px, calc(100vh - 16px));
		max-height: 1060px;
		display: grid;
		grid-template-rows: 58px 150px minmax(0, 1fr) 68px;
		background: #fffcfa;
		border: 1px solid #d4c7cb;
		border-radius: 20px;
		box-shadow: 18px 18px 34px rgba(184, 169, 173, 0.18);
		/* 默认 100% 即保持原设计在浏览器 80% 缩放时的视觉密度。 */
		zoom: 0.8;
		overflow: hidden;
		pointer-events: auto;
		color: #302b2e;
	}
	.review-window,
	.review-window * {
		box-sizing: border-box;
	}
	.review-window button,
	.review-window input {
		font-family: inherit;
	}
	.review-window button {
		cursor: pointer;
	}
	.review-window button:disabled {
		cursor: not-allowed;
		opacity: 0.45;
	}
	.review-titlebar {
		display: flex;
		align-items: center;
		padding: 0 24px;
		min-width: 0;
		background: #fffcfa;
	}
	.review-heading {
		display: flex;
		align-items: center;
		gap: 10px;
		min-width: 0;
	}
	.review-heading h2 {
		margin: 0;
		font-size: 22px;
		line-height: 36px;
		font-weight: 700;
		color: #a63f63;
		white-space: nowrap;
	}
	.review-heading p {
		margin: 0;
		font-size: 12px;
		line-height: 24px;
		color: #80777b;
		white-space: nowrap;
	}
	.review-stats {
		margin-left: auto;
		display: flex;
		align-items: center;
		gap: 10px;
		font-size: 11px;
		line-height: 1;
		white-space: nowrap;
	}
	.review-stat {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		height: 28px;
		padding: 0 14px;
		border-radius: 8px;
		font-variant-numeric: tabular-nums;
	}
	.review-stat-written {
		min-width: 112px;
		background: #f7f1f2;
		color: #80777b;
	}
	.review-stat-edited {
		min-width: 114px;
		background: #fef3c7;
		color: #8a5a12;
	}
	.review-stat-check {
		min-width: 118px;
		background: #fbf0e8;
		color: #925234;
	}
	.review-stat.is-zero {
		background: #f7f1f2;
		color: #80777b;
	}
	.review-error {
		position: absolute;
		z-index: 8;
		top: 62px;
		left: 50%;
		transform: translateX(-50%);
		max-width: min(680px, calc(100% - 48px));
		padding: 8px 14px;
		border: 1px solid #d17a7a;
		border-radius: 8px;
		background: #fff1f1;
		color: #8a2d2d;
		font-size: 12px;
		box-shadow: 0 3px 10px #6b48481c;
	}
	.review-people {
		height: 150px;
		min-width: 0;
		overflow: hidden;
		background: #faf6f5;
		border-top: 1px solid #e7dee0;
		border-bottom: 1px solid #e7dee0;
	}
	:global(.review-gallery-right) {
		align-items: flex-start;
		align-content: flex-start;
		justify-content: flex-start;
		box-sizing: border-box;
		padding-top: 8px;
		padding-right: 24px;
		padding-left: 24px;
		overflow-x: auto;
		overflow-y: hidden;
		scrollbar-width: thin;
		scrollbar-color: #c7bdc1 #eee8e9;
	}
	.review-workspace {
		position: relative;
		display: flex;
		min-width: 0;
		min-height: 0;
		overflow: hidden;
	}
	.review-rail {
		width: 240px;
		flex: 0 0 240px;
		min-height: 0;
		display: flex;
		flex-direction: column;
		background: #fbf8f7;
		border-right: 1px solid #e7dee0;
	}
	.review-rail-top {
		padding: 18px 16px 13px;
		border-bottom: 1px solid #e7dee0;
		flex-shrink: 0;
	}
	.review-track-search {
		width: 100%;
		height: 38px;
		padding: 0 12px;
		border: 1px solid #d4c7cb;
		border-radius: 8px;
		background: #fff;
		color: #302b2e;
		font-size: 12px;
		outline: none;
	}
	.review-track-search::placeholder {
		color: #a79ea2;
	}
	.review-track-search:focus {
		border-color: #c8587d;
	}
	.review-pending-toggle {
		display: flex;
		align-items: center;
		gap: 8px;
		margin-top: 12px;
		height: 24px;
		font-size: 12px;
		color: #80777b;
		cursor: pointer;
		user-select: none;
	}
	.review-pending-toggle input {
		position: absolute;
		opacity: 0;
		width: 0;
		height: 0;
	}
	.review-checkbox {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 14px;
		height: 14px;
		border: 1px solid #cfc2c6;
		border-radius: 4px;
		background: #fff;
		font-size: 11px;
		font-weight: 700;
		line-height: 1;
		color: transparent;
	}
	.review-pending-toggle input:checked + .review-checkbox {
		background: #c8587d;
		border-color: #c8587d;
		color: #fff;
	}
	.review-pending-toggle input:focus-visible + .review-checkbox {
		outline: 2px solid #c8587d;
		outline-offset: 2px;
	}
	.review-track-list {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		margin: 0;
		padding: 12px 8px 8px;
		list-style: none;
		scrollbar-width: thin;
		scrollbar-color: #c8bec2 #ede6e7;
	}
	.review-track-list > li + li {
		margin-top: 0;
	}
	.review-track {
		position: relative;
		display: block;
		width: 100%;
		height: 57px;
		padding: 5px 10px 4px 16px;
		border: 0;
		border-radius: 6px;
		background: transparent;
		text-align: left;
		color: #302b2e;
		transition: background-color 120ms ease;
	}
	.review-track:hover {
		background: #f7eff1;
	}
	.review-track.is-active {
		background: #fbeaf0;
	}
	.review-track.is-active::before {
		content: '';
		position: absolute;
		left: 2px;
		top: 11px;
		width: 3px;
		height: 35px;
		border-radius: 2px;
		background: #c8587d;
	}
	.review-track-line {
		display: flex;
		align-items: center;
		gap: 8px;
		height: 24px;
		min-width: 0;
	}
	.review-track-seq {
		width: 26px;
		flex: 0 0 26px;
		font-family: Consolas, 'Cascadia Mono', monospace;
		font-size: 11px;
		line-height: 24px;
		color: #a79ea2;
	}
	.review-track.is-active .review-track-seq {
		color: #c8587d;
		font-weight: 700;
	}
	.review-track-title {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 13px;
		line-height: 24px;
		color: #5a5155;
	}
	.review-track.is-active .review-track-title {
		color: #302b2e;
		font-weight: 700;
	}
	.review-changed-badge {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		flex: 0 0 20px;
		width: 20px;
		height: 20px;
		border: 1px solid #e5a93c;
		border-radius: 4px;
		background: #fde68a;
		color: #7a4d0a;
		font-size: 11px;
		line-height: 1;
		font-weight: 700;
		font-variant-numeric: tabular-nums;
	}
	.review-track-count {
		display: block;
		margin-top: 1px;
		padding-left: 0;
		font-size: 10px;
		line-height: 18px;
		color: #80777b;
		font-variant-numeric: tabular-nums;
	}
	.review-track-empty {
		padding: 12px 10px;
		font-size: 11px;
		color: #80777b;
	}
	.review-rail-foot {
		flex-shrink: 0;
		height: 34px;
		padding: 0 18px;
		display: flex;
		align-items: center;
		border-top: 1px solid #e7dee0;
		background: #fbf8f7;
		font-size: 10px;
		color: #80777b;
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
	}
	.review-main {
		position: relative;
		flex: 1;
		min-width: 0;
		min-height: 0;
		display: flex;
		flex-direction: column;
		background: #fffefb;
	}
	.review-rail-toggle {
		display: none;
	}
	.review-context {
		flex: 0 0 82px;
		height: 82px;
		display: flex;
		align-items: center;
		gap: 16px;
		padding: 0 21px 0 24px;
		min-width: 0;
		background: #fffdfc;
		border-bottom: 1px solid #e7dee0;
	}
	.review-order-pill,
	.review-scope-pill {
		flex-shrink: 0;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		height: 32px;
		border-radius: 10px;
		font-size: 11px;
		line-height: 1;
		font-weight: 700;
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
	}
	.review-order-pill {
		width: 84px;
		font-family: Consolas, 'Cascadia Mono', monospace;
		background: #f4eeeb;
		color: #80777b;
	}
	.review-scope-pill {
		min-width: 102px;
		padding: 0 12px;
		background: #fbeaf0;
		color: #a63f63;
	}
	.review-context-titles {
		min-width: 0;
		flex: 1;
		display: flex;
		flex-direction: column;
		align-items: flex-start;
	}
	.review-title-input {
		display: block;
		box-sizing: border-box;
		field-sizing: content;
		width: auto;
		max-width: 100%;
		border: 1px solid transparent;
		border-radius: 4px;
		background: transparent;
		outline: none;
		box-shadow: none;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
		padding: 1px 5px;
		margin-left: -6px;
		transition: border-color 100ms ease, background-color 100ms ease;
	}
	.review-title-input.review-title-zh {
		font-family: inherit;
		font-size: 18px;
		line-height: 27px;
		height: 31px;
		font-weight: 700;
		color: #302b2e;
	}
	.review-title-input.review-title-en {
		font-family: inherit;
		font-size: 11px;
		line-height: 20px;
		height: 24px;
		font-weight: 400;
		color: #80777b;
	}
	.review-title-input::placeholder {
		color: transparent;
	}
	.review-title-input:hover {
		border-color: #d4c7cb;
	}
	.review-title-input:hover::placeholder {
		color: #b4a9ad;
	}
	.review-title-input:focus {
		border-color: #c8587d;
		background: #fff;
		box-shadow: 0 0 0 1px #c8587d22;
	}
	.review-title-input:focus::placeholder {
		color: #b4a9ad;
	}
	.review-context-actions {
		margin-left: auto;
		flex-shrink: 0;
		display: flex;
		align-items: center;
		gap: 8px;
	}
	.review-switch-button {
		width: 118px;
		height: 38px;
		border: 1px solid #edb8ca;
		border-radius: 8px;
		background: #fff;
		color: #a63f63;
		font-size: 13px;
		line-height: 1;
		font-weight: 700;
	}
	.review-switch-button:hover {
		background: #fff8fa;
	}
	.review-context-actions kbd {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 58px;
		height: 30px;
		border: 1px solid #d4c7cb;
		border-radius: 7px;
		background: #fff;
		color: #80777b;
		font-family: Consolas, 'Cascadia Mono', monospace;
		font-size: 11px;
		line-height: 1;
	}
	.review-panes {
		flex: 1;
		min-height: 0;
		min-width: 0;
		display: grid;
		grid-template-columns: minmax(0, 640fr) minmax(0, 620fr);
		border-top: 1px solid #e7dee0;
	}
	.review-editor-pane,
	.review-right-pane {
		min-width: 0;
		min-height: 0;
		display: flex;
		flex-direction: column;
		background: #fffefb;
	}
	.review-right-pane {
		border-left: 1px solid #e7dee0;
	}
	.review-pane-bar {
		flex: 0 0 40px;
		height: 40px;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		padding: 0 18px;
		background: #faf6f5;
		border-bottom: 1px solid #e7dee0;
		min-width: 0;
	}
	.review-right-pane > .review-pane-bar {
		flex-basis: 42px;
		height: 42px;
	}
	.review-right-pane > .review-pane-bar.is-pending {
		background: #f2f9f6;
	}
	.review-right-pane > .review-pane-bar.is-wiki .review-pane-title {
		color: #a63f63;
		font-size: 14px;
	}
	.review-right-pane > .review-pane-bar.is-pending .review-pane-title {
		color: #17624a;
		font-size: 14px;
	}
	.review-pane-title {
		margin: 0;
		font-size: 13px;
		line-height: 24px;
		font-weight: 700;
		color: #302b2e;
		white-space: nowrap;
	}
	.review-pane-hint {
		font-size: 11px;
		line-height: 22px;
		color: #80777b;
		text-align: right;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.review-editor-bar.is-lookup {
		justify-content: flex-start;
	}
	.review-editor-work {
		position: relative;
		flex: 1;
		min-height: 0;
		min-width: 0;
	}
	.review-code-wrap {
		height: 100%;
		min-height: 0;
	}
	.review-code-wrap :global(.codemirror-wrapper.review-code-editor),
	.review-code-wrap :global(.cm-editor) {
		height: 100%;
		max-height: 100%;
		min-height: 0;
	}
	.review-code-wrap :global(.codemirror-wrapper.review-code-editor) {
		overflow: hidden;
	}
	.review-code-wrap :global(.cm-editor) {
		overflow: hidden;
	}
	.review-code-wrap :global(.cm-scroller) {
		flex: 1 1 auto;
		min-height: 0;
		overflow: auto;
	}
	/* 行状态底色画在正文层，选区层默认在它下面；确认窗口把半透明选区提到上面。 */
	.review-code-wrap :global(.cm-scroller > .cm-selectionLayer) {
		/* CodeMirror 给选区层写入行内负层级，必须显式覆盖才能盖过不透明行底色。 */
		z-index: 2 !important;
		pointer-events: none;
	}
	.review-code-wrap :global(.cm-scroller > .cm-selectionLayer .cm-selectionBackground) {
		background-color: rgba(200, 88, 125, 0.24) !important;
		border-radius: 2px;
	}
	.review-code-wrap :global(.cm-panels) {
		flex: 0 0 auto;
	}
	.review-code-wrap.is-behind-lookup {
		visibility: hidden;
		pointer-events: none;
	}
	.review-editor-foot {
		flex: 0 0 31px;
		height: 31px;
		padding: 0 18px;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		border-top: 1px solid #e7dee0;
		background: #fffefb;
		color: #80777b;
		font-size: 10px;
		line-height: 18px;
		white-space: nowrap;
	}
	.review-lyrics-body,
	.review-wiki-body {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		scrollbar-width: thin;
		scrollbar-color: #c7bdc1 #eee8e9;
	}
	.review-lyrics-body {
		padding: 10px 12px 12px 18px;
	}
	.review-lyrics-empty,
	.review-lookup-empty {
		margin: 0;
		padding: 22px 14px;
		text-align: center;
		color: #80777b;
		font-size: 12px;
	}
	.review-lyric {
		min-width: 0;
		margin: 1px 0;
		padding: 1px 8px 1px 10px;
		border: 0;
		border-left: 2px solid transparent;
		border-radius: 0 4px 4px 0;
		font-size: 13px;
		line-height: 26px;
		color: #807e80;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		user-select: text;
	}
	.review-lyric.is-matched {
		border-left-color: #2d9aa4;
		background: #e8f6f6;
		color: #155e75;
	}
	.review-lyric.is-edited {
		border-left-color: #e5a93c;
		background: #fef3c7;
		color: #8a5a12;
	}
	.review-lyric.is-deleted {
		border-left: 1px dashed #c9bec2;
		background: transparent;
		color: #9d9498;
		text-decoration: line-through;
	}
	.review-lyric.is-plain {
		color: #807e80;
	}
	.review-lyric:not(.is-plain):hover {
		background-image: linear-gradient(#00000005, #00000005);
	}
	.review-lyric:focus-visible {
		outline: 2px solid #c8587d99;
		outline-offset: -2px;
	}
	.review-lyric.is-editor-active {
		box-shadow: inset 0 0 0 1.5px #c8587d;
		background-image: linear-gradient(rgba(200, 88, 125, 0.07), rgba(200, 88, 125, 0.07));
	}
	.review-pane-heading {
		display: flex;
		align-items: center;
		gap: 10px;
		flex-shrink: 0;
		min-width: 0;
	}
	.review-source-link {
		flex-shrink: 0;
		color: #155e75;
		font-size: 12px;
		line-height: 24px;
		font-weight: 700;
		text-decoration: none;
		white-space: nowrap;
	}
	.review-source-link:hover {
		text-decoration: underline;
	}
	.review-wiki-heading {
		display: flex;
		align-items: center;
		gap: 10px;
		flex-shrink: 0;
	}
	.review-pending-pill {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 88px;
		height: 26px;
		border-radius: 7px;
		background: #fef3c7;
		color: #8a5a12;
		font-size: 10px;
		line-height: 1;
		font-weight: 700;
	}
	.review-chips {
		flex-shrink: 0;
		display: flex;
		align-items: center;
		gap: 6px;
		flex-wrap: wrap;
		padding: 8px 18px 8px;
		background: #fffefb;
	}
	.review-chip {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		gap: 3px;
		height: 26px;
		padding: 0 10px;
		border-width: 1.3px;
		border-style: solid;
		border-radius: 13px;
		font-size: 10px;
		line-height: 1;
		font-weight: 700;
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
		transition: filter 120ms ease;
	}
	.review-chip:hover {
		filter: brightness(0.975);
	}
	.review-wiki-body {
		padding: 0 12px 4px 18px;
	}
	.review-wiki-row {
		display: flex;
		align-items: flex-start;
		gap: 10px;
		padding: 9px 6px;
		border-radius: 5px;
		font-size: 13px;
		line-height: 20px;
	}
	.review-wiki-row.is-changed {
		background: #edf8f2;
	}
	.review-wiki-row + .review-wiki-row {
		margin-top: 3px;
	}
	.review-wiki-role {
		width: 156px;
		flex: 0 0 156px;
		padding-left: 4px;
		color: #a63f63;
		font-weight: 700;
		overflow-wrap: anywhere;
	}
	.review-wiki-role.is-changed {
		color: #17624a;
	}
	.review-wiki-names {
		min-width: 0;
		flex: 1;
		color: #393236;
		overflow-wrap: anywhere;
	}
	.review-comma {
		color: #80777b;
	}
	.review-wiki-foot {
		flex: 0 0 30px;
		height: 30px;
		padding: 0 16px;
		display: flex;
		align-items: center;
		justify-content: center;
		background: #f7f4f4;
		border-top: 1px solid #e7dee0;
		color: #80777b;
		font-size: 10px;
		line-height: 18px;
		text-align: center;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	.review-wiki-foot.is-pending {
		background: #f2f9f6;
	}
	.review-lookup {
		position: absolute;
		inset: 0;
		display: flex;
		flex-direction: column;
		min-height: 0;
		background: #fffefb;
		padding: 0 20px;
	}
	.review-lookup-back {
		flex: 0 0 334px;
		width: 334px;
		height: 32px;
		padding: 0;
		border: 0;
		background: transparent;
		color: #302b2e;
		text-align: left;
		font-size: 12px;
		line-height: 24px;
		white-space: nowrap;
	}
	.review-lookup-back:hover {
		color: #a63f63;
	}
	.review-lookup-tag {
		font-size: 11px;
		line-height: 22px;
		color: #80777b;
		white-space: nowrap;
	}
	.review-lookup-fields {
		flex-shrink: 0;
		display: flex;
		flex-direction: column;
		padding-top: 12px;
	}
	.review-lookup-fields label {
		font-size: 12px;
		line-height: 20px;
		color: #80777b;
	}
	.review-find-wrap {
		position: relative;
		margin-top: 3px;
	}
	.review-find-wrap input,
	.review-replace-input {
		display: block;
		width: 100%;
		height: 40px;
		border: 1px solid #d4c7cb;
		border-radius: 8px;
		background: #fff;
		color: #302b2e;
		padding: 0 14px;
		font-family: Consolas, 'Microsoft YaHei', monospace !important;
		font-size: 14px;
		outline: none;
	}
	.review-find-wrap input {
		padding-right: 84px;
		border-color: #c8587d;
	}
	.review-find-wrap input:focus,
	.review-replace-input:focus {
		box-shadow: 0 0 0 2px #c8587d22;
	}
	.review-find-wrap input::placeholder,
	.review-replace-input::placeholder {
		color: #a79ea2;
	}
	.review-replace-label {
		margin-top: 9px;
	}
	.review-replace-input {
		margin-top: 3px;
	}
	.review-case-toggle {
		position: absolute;
		top: 6px;
		right: 16px;
		width: 56px;
		height: 28px;
		border: 1px solid #edb8ca;
		border-radius: 7px;
		background: #fbeaf0;
		color: #a63f63;
		font-family: Consolas, monospace !important;
		font-size: 11px;
		line-height: 1;
		font-weight: 700;
	}
	.review-case-toggle.is-active {
		border-color: #2a94b8;
		background: #2a94b8;
		color: #fff;
	}
	.review-lookup-meta {
		flex-shrink: 0;
		display: flex;
		align-items: center;
		gap: 14px;
		height: 27px;
		margin-top: 13px;
		min-width: 0;
	}
	.review-scope-all {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-width: 116px;
		height: 27px;
		padding: 0 10px;
		border-radius: 7px;
		background: #c8587d;
		color: #fff;
		font-size: 11px;
		line-height: 1;
		font-weight: 700;
		white-space: nowrap;
	}
	.review-case-hint {
		font-size: 11px;
		line-height: 24px;
		color: #80777b;
		white-space: nowrap;
	}
	.review-total-hint {
		margin-left: auto;
		color: #a63f63;
		font-size: 12px;
		line-height: 24px;
		font-weight: 700;
		font-variant-numeric: tabular-nums;
		white-space: nowrap;
	}
	.review-lookup-results {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		padding: 10px 2px 8px 0;
		scrollbar-width: thin;
		scrollbar-color: #c8bec2 #ede6e7;
	}
	.review-lookup-group {
		margin-bottom: 10px;
		border: 1px solid #eadfe2;
		border-radius: 8px;
		overflow: hidden;
		background: #fff;
	}
	.review-lookup-group-head {
		width: 100%;
		display: flex;
		align-items: center;
		gap: 10px;
		height: 34px;
		padding: 0 12px;
		border: 0;
		border-bottom: 1px solid #f0e9ea;
		background: #faf6f5;
		color: #302b2e;
		text-align: left;
	}
	.review-lookup-group-head:hover {
		background: #f6efee;
	}
	.review-lookup-seq {
		font-family: Consolas, monospace;
		font-size: 11px;
		color: #80777b;
		font-weight: 600;
	}
	.review-lookup-title {
		flex: 1;
		min-width: 0;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
		font-size: 13px;
		font-weight: 600;
	}
	.review-lookup-count {
		font-size: 11px;
		color: #80777b;
		font-variant-numeric: tabular-nums;
	}
	.review-lookup-hit {
		display: grid;
		grid-template-columns: 14px minmax(0, 1fr);
		column-gap: 7px;
		row-gap: 2px;
		padding: 6px 10px 7px;
		font-family: Consolas, 'Microsoft YaHei', monospace;
		font-size: 12px;
		line-height: 21px;
	}
	.review-lookup-hit + .review-lookup-hit {
		border-top: 1px solid #f4eef0;
	}
	.review-sign {
		text-align: center;
		user-select: none;
	}
	.review-sign.old {
		color: #a44e5e;
	}
	.review-sign.new {
		color: #2a8060;
	}
	.review-old-line,
	.review-new-line {
		min-width: 0;
		padding: 0 4px;
		border-radius: 3px;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
	}
	.review-old-line {
		background: #fbe9ec;
		color: #813b4b;
		text-decoration: line-through;
		text-decoration-color: #c78491;
	}
	.review-new-line {
		background: #def3e8;
		color: #17624a;
		font-weight: 600;
	}
	.review-lookup-actions {
		flex: 0 0 52px;
		height: 52px;
		display: flex;
		align-items: center;
		gap: 10px;
		border-top: 1px solid #e7dee0;
		background: #fffefb;
		min-width: 0;
	}
	.review-lookup-actions > span {
		flex: 1;
		min-width: 0;
		font-size: 11px;
		line-height: 18px;
		color: #80777b;
	}
	.review-replace-track,
	.review-replace-all {
		height: 36px;
		border-radius: 7px;
		font-size: 13px;
		line-height: 1;
		white-space: nowrap;
		padding: 0 12px;
	}
	.review-replace-track {
		min-width: 120px;
		border: 1px solid #d4c7cb;
		background: #fff;
		color: #302b2e;
	}
	.review-replace-all {
		min-width: 140px;
		border: 1px solid #c8587d;
		background: #c8587d;
		color: #fff;
		font-weight: 700;
	}
	.review-footer {
		display: flex;
		align-items: center;
		gap: 24px;
		padding: 0 24px;
		min-width: 0;
		background: #fffcfa;
		border-top: 1px solid #e7dee0;
		font-size: 11px;
		line-height: 22px;
		color: #80777b;
	}
	.review-cancel-help,
	.review-global-hint {
		white-space: nowrap;
	}
	.review-global-hint {
		margin-left: 24px;
	}
	.review-footer-actions {
		margin-left: auto;
		flex-shrink: 0;
		display: flex;
		align-items: center;
		gap: 12px;
	}
	.review-cancel-button,
	.review-confirm-button {
		height: 38px;
		border-radius: 8px;
		font-size: 13px;
		line-height: 1;
		white-space: nowrap;
	}
	.review-cancel-button {
		width: 118px;
		border: 1px solid #d4c7cb;
		background: #fff;
		color: #302b2e;
	}
	.review-confirm-button {
		width: 156px;
		border: 1px solid #c8587d;
		background: #c8587d;
		color: #fff;
		font-weight: 700;
	}
	.review-cancel-button:hover:not(:disabled),
	.review-replace-track:hover:not(:disabled) {
		background: #fbf6f7;
	}
	.review-confirm-button:hover:not(:disabled),
	.review-replace-all:hover:not(:disabled) {
		filter: brightness(1.04);
	}
	.review-window button:focus-visible {
		outline: 2px solid #c8587d;
		outline-offset: 2px;
	}
	.review-rail-scrim {
		display: none;
	}
	@media (max-width: 1100px) {
		.review-heading p {
			display: none;
		}
		.review-rail {
			width: 220px;
			flex-basis: 220px;
		}
		.review-context {
			padding-left: 18px;
			padding-right: 16px;
			gap: 12px;
		}
		.review-cancel-help {
			display: none;
		}
		.review-global-hint {
			margin-left: 0;
		}
		.review-lookup-back {
			flex-basis: auto;
			width: auto;
			margin-right: 12px;
		}
		.review-lookup-meta {
			gap: 8px;
		}
		.review-total-hint {
			font-size: 11px;
		}
	}
	@media (max-width: 928px) {
		.review-window {
			grid-template-rows: auto 150px minmax(0, 1fr) auto;
			height: calc(100vh - 16px);
		}
		.review-titlebar {
			min-height: 58px;
			padding: 8px 16px;
			flex-wrap: wrap;
			gap: 8px;
		}
		.review-heading h2 {
			font-size: 18px;
		}
		.review-stats {
			margin-left: auto;
			gap: 5px;
		}
		.review-stat {
			height: 25px;
			min-width: 0 !important;
			padding: 0 9px;
			font-size: 10px;
		}
		.review-rail.is-compact {
			position: absolute;
			top: 0;
			bottom: 0;
			left: 0;
			z-index: 20;
			width: 240px;
			flex-basis: 240px;
			box-shadow: 8px 0 20px #302b2e22;
			transition: transform 180ms ease;
		}
		.review-rail.is-compact:not(.is-open) {
			transform: translateX(-100%);
		}
		.review-rail-scrim {
			display: block;
			position: absolute;
			inset: 0;
			z-index: 15;
			border: 0;
			background: #302b2e22;
		}
		.review-rail-toggle {
			display: inline-flex;
			align-items: center;
			justify-content: center;
			position: absolute;
			left: 10px;
			top: 10px;
			z-index: 4;
			height: 28px;
			padding: 0 9px;
			border: 1px solid #d4c7cb;
			border-radius: 7px;
			background: #fff;
			color: #302b2e;
			font-size: 11px;
			white-space: nowrap;
		}
		.review-context {
			flex-basis: 78px;
			height: 78px;
			padding-left: 94px;
			gap: 8px;
		}
		.review-title-input.review-title-zh {
			font-size: 15px;
		}
		.review-title-input.review-title-en {
			font-size: 10px;
		}
		.review-source-link {
			font-size: 11px;
		}
		.review-context-actions kbd {
			display: none;
		}
		.review-switch-button {
			width: 92px;
			font-size: 12px;
		}
		.review-panes {
			grid-template-columns: minmax(0, 1fr) minmax(260px, 42%);
		}
		.review-footer {
			min-height: 58px;
			padding: 8px 16px;
			flex-wrap: wrap;
			gap: 8px;
		}
		.review-global-hint {
			display: none;
		}
		.review-footer-actions {
			margin-left: 0;
		}
		.review-editor-foot span:first-child {
			overflow: hidden;
			text-overflow: ellipsis;
		}
		.review-editor-foot span:last-child {
			display: none;
		}
		.review-case-hint {
			display: none;
		}
		.review-lookup-actions > span {
			display: none;
		}
		.review-lookup-actions {
			justify-content: flex-end;
		}
	}
</style>
