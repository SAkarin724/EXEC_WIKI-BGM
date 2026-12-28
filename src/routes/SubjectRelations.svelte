<script lang="ts">
	import { untrack } from 'svelte';
	import { getSubjectById, searchSubjects } from '$lib/client';
	import {
		OTHER_RELATION_NAME,
		RELATED_SUBJECT_TYPES,
		RELATED_SUBJECT_TYPE_LABELS,
		otherRelationCodeFor,
		relationOptionsFor,
		relatedSubjectKey,
		type RelatedSubjectItem,
		type RelatedSubjectType,
		type SubjectRelationOption
	} from '$lib/subjectRelationTypes';
	import Button from './Button.svelte';
	import Panel from './Panel.svelte';

	let { items = $bindable(), resetKey = 0 }: { items: RelatedSubjectItem[]; resetKey?: number } =
		$props();

	const BUTTON_ID = 'execwb-subject-relations';
	const INVALID_SUBJECT_ID_MESSAGE = '请输入有效的 Bangumi 条目 ID';

	let shown = $state(false);
	let activeType = $state<RelatedSubjectType>(3);
	let keyword = $state('');
	let results = $state<RelatedSubjectItem[]>([]);
	let status = $state<'idle' | 'loading' | 'done' | 'error'>('idle');
	let errorMessage = $state('');
	let lastQuery = $state('');
	let brokenImages = $state<Record<string, boolean>>({});
	let pendingRelations = $state<Record<string, number>>({});
	let idInput = $state('');
	let idLoading = $state(false);
	let idError = $state('');
	let idNotice = $state('');
	let resultsCollapsed = $state(false);
	let lastResetKey = untrack(() => resetKey);

	// 每次搜索递增，旧请求返回时据此丢弃结果。
	let requestSeq = 0;
	// 按 ID 添加也用序号丢弃重置或新请求之前的旧响应。
	let idRequestSeq = 0;

	function primaryName(item: RelatedSubjectItem): string {
		return item.nameCn?.trim() || item.name;
	}

	function secondaryName(item: RelatedSubjectItem): string {
		const nameCn = item.nameCn?.trim();
		return nameCn && nameCn !== item.name ? item.name : '';
	}

	function typeLabel(type: RelatedSubjectType): string {
		return RELATED_SUBJECT_TYPE_LABELS[type];
	}

	function findSelected(item: RelatedSubjectItem): RelatedSubjectItem | undefined {
		return items.find((selected) => selected.type === item.type && selected.id === item.id);
	}

	function relationOption(
		type: RelatedSubjectType,
		code: number | undefined
	): SubjectRelationOption {
		const options = relationOptionsFor(type);
		return (
			options.find((option) => option.value === code) ??
			options.find((option) => option.value === otherRelationCodeFor(type)) ?? {
				value: otherRelationCodeFor(type),
				label: OTHER_RELATION_NAME
			}
		);
	}

	function normalizeRelationCode(type: RelatedSubjectType, code: number | undefined): number {
		return (
			relationOptionsFor(type).find((option) => option.value === code)?.value ??
			otherRelationCodeFor(type)
		);
	}

	function resultRelationCode(item: RelatedSubjectItem): number {
		const selected = findSelected(item);
		if (selected) return normalizeRelationCode(item.type, selected.relationType);
		return normalizeRelationCode(
			item.type,
			pendingRelations[relatedSubjectKey(item.type, item.id)]
		);
	}

	function coverSource(item: RelatedSubjectItem): string {
		const image = item.image?.trim();
		if (!image) return '';
		return brokenImages[relatedSubjectKey(item.type, item.id)] ? '' : image;
	}

	function markImageBroken(item: RelatedSubjectItem) {
		brokenImages[relatedSubjectKey(item.type, item.id)] = true;
	}

	function toSelectedItem(item: RelatedSubjectItem, code: number): RelatedSubjectItem {
		const base: RelatedSubjectItem = {
			id: item.id,
			type: item.type,
			name: item.name,
			...(item.nameCn ? { nameCn: item.nameCn } : {}),
			...(item.image ? { image: item.image } : {})
		};
		const option = relationOption(item.type, code);
		return { ...base, relationType: option.value, relationName: option.label };
	}

	function toggleResult(item: RelatedSubjectItem) {
		const index = items.findIndex(
			(selected) => selected.type === item.type && selected.id === item.id
		);
		if (index !== -1) {
			items.splice(index, 1);
			return;
		}
		items.push(toSelectedItem(item, resultRelationCode(item)));
	}

	function removeSelected(item: RelatedSubjectItem) {
		const index = items.findIndex(
			(selected) => selected.type === item.type && selected.id === item.id
		);
		if (index !== -1) items.splice(index, 1);
	}

	function applySubjectRelation(item: RelatedSubjectItem, code: number) {
		const option = relationOption(item.type, code);
		item.relationType = option.value;
		item.relationName = option.label;
	}

	function changeResultRelation(item: RelatedSubjectItem, code: number) {
		const normalized = normalizeRelationCode(item.type, code);
		pendingRelations[relatedSubjectKey(item.type, item.id)] = normalized;
		const selected = findSelected(item);
		if (selected) applySubjectRelation(selected, normalized);
	}

	function changeSelectedRelation(item: RelatedSubjectItem, code: number) {
		const normalized = normalizeRelationCode(item.type, code);
		pendingRelations[relatedSubjectKey(item.type, item.id)] = normalized;
		applySubjectRelation(item, normalized);
	}

	// 导入的未知关系归入该类型的「其他」码，但原始关系名仍需在已选列表中可见。
	function isOtherRelationLabel(type: RelatedSubjectType, name: string): boolean {
		const key = name.replace(/\s+/g, '').toLowerCase();
		const otherLabel = relationOption(type, otherRelationCodeFor(type)).label;
		if (key === otherLabel.replace(/\s+/g, '').toLowerCase()) return true;
		return otherLabel
			.split(/[\/／]/)
			.map((part) => part.replace(/\s+/g, '').toLowerCase())
			.includes(key);
	}

	function originalOtherRelationName(item: RelatedSubjectItem): string {
		if (normalizeRelationCode(item.type, item.relationType) !== otherRelationCodeFor(item.type))
			return '';
		const name = item.relationName?.trim();
		if (!name || isOtherRelationLabel(item.type, name)) return '';
		return name;
	}

	function selectType(next: RelatedSubjectType) {
		if (next === activeType) return;
		activeType = next;
		requestSeq += 1;
		results = [];
		resultsCollapsed = false;
		status = 'idle';
		errorMessage = '';
	}

	async function runSearch(searchKeyword = keyword) {
		const type = activeType;
		const seq = ++requestSeq;
		const query = searchKeyword.trim();
		lastQuery = query;
		errorMessage = '';
		brokenImages = {};
		resultsCollapsed = false;
		if (query === '') {
			results = [];
			status = 'idle';
			return;
		}
		status = 'loading';
		results = [];
		try {
			const found = await searchSubjects(query, type);
			if (seq !== requestSeq) return;
			results = found;
			status = 'done';
		} catch (error) {
			if (seq !== requestSeq) return;
			errorMessage = error instanceof Error && error.message ? error.message : '请稍后重试';
			results = [];
			status = 'error';
		}
	}

	async function retrySearch() {
		await runSearch(lastQuery);
	}

	function parseSubjectId(raw: string): number | null {
		const text = raw.trim();
		if (text === '') return null;
		const matched = /^\d+$/.test(text) ? text : /\/subject\/(\d+)(?:[/?#]|$)/.exec(text)?.[1];
		if (!matched) return null;
		const id = Number(matched);
		return Number.isSafeInteger(id) && id > 0 ? id : null;
	}

	async function addById() {
		if (idLoading) return;
		const raw = idInput;
		idError = '';
		idNotice = '';
		if (raw.trim() === '') return;
		const subjectId = parseSubjectId(raw);
		if (subjectId === null) {
			idError = INVALID_SUBJECT_ID_MESSAGE;
			return;
		}
		const seq = ++idRequestSeq;
		idLoading = true;
		try {
			const found = await getSubjectById(subjectId);
			if (seq !== idRequestSeq) return;
			if (findSelected(found)) {
				idNotice = '该条目已添加';
				return;
			}
			items.push(toSelectedItem(found, otherRelationCodeFor(found.type)));
			idInput = '';
		} catch (error) {
			if (seq !== idRequestSeq) return;
			idError = error instanceof Error && error.message ? error.message : '添加失败，请稍后重试';
		} finally {
			if (seq === idRequestSeq) idLoading = false;
		}
	}

	function resetPanelState() {
		lastResetKey = resetKey;
		requestSeq += 1;
		idRequestSeq += 1;
		activeType = 3;
		keyword = '';
		results = [];
		resultsCollapsed = false;
		status = 'idle';
		errorMessage = '';
		lastQuery = '';
		brokenImages = {};
		pendingRelations = {};
		idInput = '';
		idError = '';
		idNotice = '';
		idLoading = false;
	}

	$effect(() => {
		if (resetKey === lastResetKey) return;
		resetPanelState();
	});
</script>

<button
	id={BUTTON_ID}
	type="button"
	class="fixed left-2 top-1/2 -translate-y-1/2 z-1 flex items-center justify-center w-9 h-9 rounded-full border-2 border-solid border-bgm-pink bg-bgm-beige text-bgm-pink shadow-md cursor-pointer transition-colors hover:bg-bgm-pink hover:text-white"
	title="关联条目"
	aria-label="关联条目"
	aria-expanded={shown}
	aria-controls="menu"
	onclick={() => (shown = !shown)}
>
	<svg
		xmlns="http://www.w3.org/2000/svg"
		width="20"
		height="20"
		viewBox="0 0 24 24"
		fill="none"
		stroke="currentColor"
		stroke-width="2.5"
		stroke-linecap="round"
		stroke-linejoin="round"
		aria-hidden="true"
	>
		<path d="M15 18l-6-6 6-6"></path>
	</svg>
</button>

<Panel buttonId={BUTTON_ID} bind:shown side="left">
	<div class="w-[85%] mx-auto my-4">
		<h2 class="text-bgm-pink">关联条目</h2>
	</div>
	<div class="w-[85%] mx-auto my-4 flex flex-col gap-4 text-bgm-darkgrey">
		<section class="flex flex-col gap-2" aria-label="用班古米 ID 直接添加条目">
			<label for="subject-id-input" class="text-bgm-darkgrey my-1">用班古米 ID 直接添加条目</label>
			<div class="flex gap-2">
				<input
					id="subject-id-input"
					type="text"
					class="input-bgm flex-1 min-w-0 p-1.5 text-sm bg-white"
					placeholder="378771"
					autocomplete="off"
					spellcheck="false"
					bind:value={idInput}
					onkeydown={(event) => {
						if (event.key === 'Enter') {
							event.preventDefault();
							void addById();
						}
					}}
				/>
				<Button class="text-sm shrink-0" onclick={addById} disabled={idLoading}>添加</Button>
			</div>
			{#if idLoading}
				<div class="flex items-center gap-2 text-sm text-bgm-grey" role="status">
					<img src="/loading.gif" alt="" class="w-8 opacity-60" />
					正在添加…
				</div>
			{:else if idError}
				<p class="text-sm text-bgm-pink break-words" role="alert">{idError}</p>
			{:else if idNotice}
				<p class="text-sm text-bgm-teal break-words" role="status">{idNotice}</p>
			{/if}
		</section>

		<section class="flex flex-col gap-2" aria-label="搜索关联条目">
			<div class="flex flex-wrap gap-1.5" role="group" aria-label="目标类型">
				{#each RELATED_SUBJECT_TYPES as candidateType (candidateType)}
					<button
						type="button"
						aria-pressed={activeType === candidateType}
						class={'px-2.5 py-1 rounded-md border-0 text-sm cursor-pointer transition-colors ' +
							(activeType === candidateType
								? 'bg-bgm-pink text-white'
								: 'bg-bgm-lightgrey text-[#434c5e] hover:bg-bgm-pink/20')}
						onclick={() => selectType(candidateType)}
					>
						{typeLabel(candidateType)}
					</button>
				{/each}
			</div>

			<div class="flex gap-2">
				<input
					type="search"
					class="input-bgm flex-1 min-w-0 p-1.5 text-sm bg-white"
					placeholder={`搜索${typeLabel(activeType)}条目…`}
					aria-label="搜索关键词"
					autocomplete="off"
					spellcheck="false"
					bind:value={keyword}
					onkeydown={(event) => {
						if (event.key === 'Enter') {
							event.preventDefault();
							void runSearch();
						}
					}}
				/>
				<Button class="text-sm shrink-0" onclick={() => runSearch()}>搜索</Button>
			</div>
		</section>

		<section aria-label="搜索结果">
			{#if status === 'loading'}
				<div class="flex items-center gap-2 py-3 text-sm text-bgm-grey" role="status">
					<img src="/loading.gif" alt="" class="w-10 opacity-60" />
					搜索中…
				</div>
			{:else if status === 'error'}
				<div class="flex flex-col gap-2 py-3 text-sm" role="alert">
					<p class="text-bgm-pink break-words">搜索失败：{errorMessage}</p>
					<Button class="text-sm self-start" onclick={retrySearch}>重试</Button>
				</div>
			{:else if status === 'done' && results.length === 0}
				<p class="py-3 text-sm text-bgm-grey" role="status">没有找到相关条目。</p>
			{:else if status === 'done'}
				<button
					type="button"
					class="w-full flex items-center gap-1 px-0 py-1 border-0 bg-transparent cursor-pointer text-left text-sm font-bold text-bgm-darkgrey"
					aria-expanded={!resultsCollapsed}
					aria-controls="subject-relation-search-results"
					aria-label={resultsCollapsed ? '展开搜索结果' : '收起搜索结果'}
					onclick={() => (resultsCollapsed = !resultsCollapsed)}
				>
					<svg
						xmlns="http://www.w3.org/2000/svg"
						width="14"
						height="14"
						viewBox="0 0 24 24"
						fill="none"
						stroke="currentColor"
						stroke-width="2.5"
						stroke-linecap="round"
						stroke-linejoin="round"
						aria-hidden="true"
						class="shrink-0"
					>
						{#if resultsCollapsed}
							<path d="M9 6l6 6-6 6"></path>
						{:else}
							<path d="M6 9l6 6 6-6"></path>
						{/if}
					</svg>
					<span>
						搜索结果 <span class="text-bgm-grey font-normal">({results.length})</span>
					</span>
				</button>
				{#if !resultsCollapsed}
					<ul id="subject-relation-search-results" class="flex flex-col m-0 p-0 list-none">
						{#each results as item (relatedSubjectKey(item.type, item.id))}
							{@const selected = findSelected(item)}
							{@const cover = coverSource(item)}
							<li class="w-full py-3 border-1 border-t-solid border-bgm-grey flex flex-col gap-1.5">
								<div class="flex items-start gap-2">
									{#if cover}
										<img
											src={cover}
											alt=""
											loading="lazy"
											class="w-15 h-15 shrink-0 object-cover rounded-md bg-bgm-lightgrey"
											onerror={() => markImageBroken(item)}
										/>
									{:else}
										<div
											class="w-15 h-15 shrink-0 flex items-center justify-center rounded-md bg-bgm-lightgrey text-[10px] text-bgm-grey"
											aria-label="无封面"
										>
											无封面
										</div>
									{/if}
									<div class="flex-1 min-w-0">
										<div class="text-sm break-words">{primaryName(item)}</div>
										{#if secondaryName(item)}
											<div class="text-xs text-bgm-grey break-words">
												{secondaryName(item)}
											</div>
										{/if}
										<div class="mt-0.5 text-[11px] text-bgm-grey">
											{typeLabel(item.type)}
										</div>
									</div>
									<button
										type="button"
										class={'shrink-0 px-2 py-1 rounded-md border-0 text-xs cursor-pointer transition-colors ' +
											(selected
												? 'bg-bgm-pink text-white hover:bg-bgm-pink/90'
												: 'bg-bgm-lightgrey text-[#434c5e] hover:bg-bgm-pink hover:text-white')}
										title={selected ? '点击移除' : '添加关联条目'}
										aria-pressed={!!selected}
										onclick={() => toggleResult(item)}
									>
										{selected ? '已添加' : '添加'}
									</button>
								</div>
								<div class="flex items-center gap-2 pl-[3.75rem]">
									<label
										for={`result-relation-${item.type}-${item.id}`}
										class="text-xs text-bgm-grey shrink-0"
									>
										关系类别
									</label>
									<select
										id={`result-relation-${item.type}-${item.id}`}
										class="input-bgm flex-1 min-w-0 p-1 text-xs bg-white"
										value={resultRelationCode(item)}
										onchange={(event) =>
											changeResultRelation(item, Number(event.currentTarget.value))}
									>
										{#each relationOptionsFor(item.type) as option (option.value)}
											<option value={option.value}>{option.label}</option>
										{/each}
									</select>
								</div>
							</li>
						{/each}
					</ul>
				{/if}
			{/if}
		</section>

		<section class="flex flex-col gap-1" aria-label="已选条目">
			<h3 class="text-sm font-bold text-bgm-darkgrey">
				已选条目 <span class="text-bgm-grey font-normal">({items.length})</span>
			</h3>
			<ul class="flex flex-col m-0 p-0 list-none">
				{#each items as item (relatedSubjectKey(item.type, item.id))}
					{@const cover = coverSource(item)}
					{@const originalOtherName = originalOtherRelationName(item)}
					<li class="w-full py-3 border-1 border-t-solid border-bgm-grey flex items-start gap-2">
						{#if cover}
							<img
								src={cover}
								alt=""
								loading="lazy"
								class="w-10 h-10 shrink-0 object-cover rounded-md bg-bgm-lightgrey"
								onerror={() => markImageBroken(item)}
							/>
						{:else}
							<div
								class="w-10 h-10 shrink-0 flex items-center justify-center rounded-md bg-bgm-lightgrey text-[9px] text-bgm-grey"
								aria-label="无封面"
							>
								无封面
							</div>
						{/if}
						<div class="flex-1 min-w-0">
							<div class="text-sm break-words">{primaryName(item)}</div>
							{#if secondaryName(item)}
								<div class="text-xs text-bgm-grey break-words">{secondaryName(item)}</div>
							{/if}
							<div class="mt-0.5 text-[11px] text-bgm-grey">{typeLabel(item.type)}</div>
							<div class="mt-1.5 flex items-center gap-2">
								<label
									for={`selected-relation-${item.type}-${item.id}`}
									class="text-xs text-bgm-grey shrink-0"
								>
									关系类别
								</label>
								<select
									id={`selected-relation-${item.type}-${item.id}`}
									class="input-bgm flex-1 min-w-0 p-1 text-xs bg-white"
									value={normalizeRelationCode(item.type, item.relationType)}
									onchange={(event) =>
										changeSelectedRelation(item, Number(event.currentTarget.value))}
								>
									{#each relationOptionsFor(item.type) as option (option.value)}
										<option value={option.value}>{option.label}</option>
									{/each}
								</select>
							</div>
							{#if originalOtherName}
								<div class="mt-1 text-[11px] text-bgm-grey break-words">
									原始关系：{originalOtherName}，已归入其他
								</div>
							{/if}
						</div>
						<button
							type="button"
							class="shrink-0 px-2 py-1 rounded-md border-0 text-xs cursor-pointer bg-bgm-lightgrey text-[#434c5e] hover:bg-bgm-pink hover:text-white"
							title="移除"
							aria-label={`移除 ${primaryName(item)}`}
							onclick={() => removeSelected(item)}
						>
							移除
						</button>
					</li>
				{/each}
			</ul>
		</section>
	</div>
</Panel>
