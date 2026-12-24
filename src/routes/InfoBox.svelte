<script lang="ts" module>
	import { parse, stringify } from '@bgm38/wiki';
	import RichInfoBox, {
		type ArrayWiki,
		wikiUnpack,
		wikiRepack,
		edit as editRich,
		unlinkField,
		resetReactiveFields,
		storeRecentCombo as metaTagStoreRecentCombo
	} from '$lib/richInfoBox/RichInfoBox.svelte';

	export { unlinkField };

	let value = $state('');
	let modeRich = $state(false);
	let valueWiki: ArrayWiki = $state({ type: 'Album', data: [] });
	// 整个 InfoBox 每次被替换或切换表示形式都会推进；排队中的防抖写入必须对应同一版本。
	let infoBoxRevision = 0;

	function readRichInfoBox(text: string): ArrayWiki | null {
		const trimmed = text.trim();
		if (!trimmed.startsWith('{')) return null;
		try {
			const parsed = JSON.parse(trimmed);
			if (
				parsed &&
				typeof parsed === 'object' &&
				typeof parsed.type === 'string' &&
				Array.isArray(parsed.data)
			) {
				return parsed as ArrayWiki;
			}
		} catch {
			// 不是内部富数据 JSON，继续按 Wiki 原文尝试解析。
		}
		return null;
	}

	function decodeInfoBox(text: string): ArrayWiki {
		return readRichInfoBox(text) ?? wikiUnpack(parse(text));
	}

	function normalizeInfoBoxInput(text: string): string {
		const rich = readRichInfoBox(text);
		return rich ? _arrWikiEncode(rich) : text;
	}

	export function init(val: string): void {
		infoBoxRevision++;
		const rich = readRichInfoBox(val);
		if (rich) {
			value = val;
			modeRich = true;
			valueWiki = rich;
			return;
		}
		value = val;
		modeRich = false;
		try {
			valueWiki = decodeInfoBox(val);
		} catch {
			// 保留原文，等用户切到表格模式时再给出格式错误提示。
		}
	}
	export function reset(text: string): void {
		infoBoxRevision++;
		const normalized = normalizeInfoBoxInput(text);
		value = normalized;
		if (modeRich) {
			valueWiki = decodeInfoBox(normalized);
			resetReactiveFields();
		}
	}
	/** 直接换成维基源码原文：不重新格式化，供 Bangumi「原样保留 Infobox」使用。 */
	export function replaceRaw(text: string): void {
		infoBoxRevision++;
		const normalized = normalizeInfoBoxInput(text);
		value = normalized;
		modeRich = false;
		try {
			valueWiki = decodeInfoBox(normalized);
		} catch {
			valueWiki = { type: 'Album', data: [] };
		}
		resetReactiveFields();
	}
	/** 源码模式转表格模式；失败时保持源码模式和原文不变。 */
	export function enterRichMode(): boolean {
		if (modeRich) return true;
		try {
			toRich();
		} catch {
			return false;
		}
		modeRich = true;
		infoBoxRevision++;
		return true;
	}
	/** 表格模式转源码模式，同时作废排队中的富数据序列化。 */
	export function enterRawMode(): void {
		if (!modeRich) return;
		value = _arrWikiEncode(valueWiki);
		modeRich = false;
		infoBoxRevision++;
	}
	export function merge(text: string): void {
		try {
			ensureRich();
		} catch (e) {
			return;
		}
		const { data: vw } = decodeInfoBox(text);
		editRich(vw, valueWiki.data);
	}

	export function edit(
		entries: [string, string][],
		protectedKeys?: Set<string>,
		customRows?: Set<string>
	): void {
		if (!modeRich) {
			const newKeys = new Set(entries.map(([k]) => k));
			let lines = value.split('\n');
			// Only drop field lines that were previously synced from custom roles
			// (customRows) and are no longer in the summary. Other existing lines
			// (e.g. manually added fields) are preserved.
			if (customRows) {
				lines = lines.filter((line) => {
					const m = /^\|(.+)=/.exec(line);
					if (!m) return true; // keep non-field lines ({{Infobox ... and }})
					const k = m[1].trim();
					if (!customRows.has(k)) return true;
					return newKeys.has(k) || (protectedKeys?.has(k) ?? false);
				});
			}
			entries.forEach(([key, val]) => {
				const i = lines.findIndex((line) => line.startsWith(`|${key}=`));
				if (!val && i === -1) return;
				const editLine = `|${key}= ${val}`;
				if (i === -1) {
					lines.splice(lines.length - 1, 0, editLine);
				} else {
					lines[i] = editLine;
				}
			});
			value = lines.join('\n');
		} else {
			editRich(entries, valueWiki.data, protectedKeys, customRows);
		}
	}
	export function editField(
		key: string,
		fieldValue: string | [string, string][],
		{ editOnly = false } = {}
	): boolean {
		// 源码模式只改目标字段（标量一行，或数组 {...} 整块），保持其余原文格式不变。
		if (!modeRich) {
			const lines = value.split('\n');
			const index = lines.findIndex((line) => line.startsWith(`|${key}=`));
			if (editOnly && index === -1) return false;
			const eol = value.includes('\r\n') ? '\r' : '';
			const replacement =
				typeof fieldValue === 'string'
					? [`|${key}= ${fieldValue}`]
					: [`|${key}= {`, ...fieldValue.map(([k, v]) => `[${k}|${v}]`), '}'];
			if (index === -1) {
				lines.splice(
					Math.max(0, lines.length - 1),
					0,
					...replacement.map((line) => line + eol)
				);
			} else {
				let end = index;
				const afterEquals = lines[index].slice(lines[index].indexOf('=') + 1).trimStart();
				if (afterEquals.startsWith('{')) {
					let depth = 0;
					for (let i = index; i < lines.length; i++) {
						for (const ch of lines[i]) {
							if (ch === '{') depth++;
							else if (ch === '}') depth--;
						}
						if (depth <= 0) {
							end = i;
							break;
						}
					}
				}
				if (
					replacement.length === 1 &&
					index === end &&
					lines[index].replace(/\r$/, '') === replacement[0]
				) {
					return true;
				}
				lines.splice(index, end - index + 1, ...replacement.map((line) => line + eol));
			}
			value = lines.join('\n');
			return true;
		}
		try {
			ensureRich();
		} catch (e) {
			return false;
		}
		if (editOnly && !valueWiki.data.some(([k, _]) => k === key)) {
			return false;
		}
		editRich([[key, fieldValue]], valueWiki.data);
		// 外部导入没有输入事件触发 RichInfoBox 的 update；写回模块值，由现有同步 effect 对外发送。
		value = JSON.stringify(valueWiki);
		return true;
	}

	function ensureRich(): void {
		if (!modeRich) {
			toRich();
			modeRich = true;
			infoBoxRevision++;
		}
	}
	function toRich(): void {
		try {
			valueWiki = decodeInfoBox(value);
		} catch (e) {
			toast(`Infobox 格式错误：${e}`, { alert: true, duration: 8000 });
			throw e;
		}
	}

	function _arrWikiEncode(a: ArrayWiki): string {
		return stringify(wikiRepack(a)).replaceAll(' =', '=').replaceAll('= {', '={');
	}
	export function toArrayWikiString(text: string): string {
		return JSON.stringify(decodeInfoBox(text));
	}
	export function exportText(): string {
		return modeRich ? _arrWikiEncode(valueWiki) : value;
	}
	/** 当前 Infobox 是否与空白新条目的默认模板不同。 */
	export function differsFrom(text: string): boolean {
		try {
			const current = exportText();
			const normalizedDefault = normalizeInfoBoxInput(text);
			if (!modeRich) return current.trim() !== normalizedDefault.trim();
			return current !== _arrWikiEncode(decodeInfoBox(normalizedDefault));
		} catch {
			return true;
		}
	}

	const WIKI2SUBJECT: Record<string, string> = {
		'animanga/Manga': '书籍',
		'animanga/Novel': '书籍',
		'animanga/Book': '书籍',
		'Book/Photobook': '书籍',
		'animanga/TVAnime': '动画',
		'animanga/OVA': '动画',
		'animanga/Movie': '动画',
		'animanga/Anime': '动画',
		Album: '音乐',
		Game: '游戏',
		'real/Television': '三次元',
		'real/Movie': '三次元',
		Crt: '人物角色'
	};
	let subjectType = $derived(WIKI2SUBJECT[valueWiki.type]);
	export function storeRecentCombo(
		combo: string,
		combosState: { val: Record<string, string[][]> }
	): void {
		if (combo.trim() === '') return;
		combosState.val = {
			...combosState.val,
			[subjectType]: metaTagStoreRecentCombo(
				combo,
				$state.snapshot(combosState.val[subjectType] ?? []),
				subjectType
			)
		};
	}
</script>

<script lang="ts">
	import { setContext, onMount } from 'svelte';

	import { toast } from './Toast.svelte';
	import { debounce, throttle } from './utils.svelte.ts';

	interface InfoBoxProps {
		value: string;
		reactiveFields: Set<string>;
		wideFormat?: boolean;
		valueMetaTags: string;
		metaTagsRecentCombosState: { val: Record<string, string[][]> };
		/** Infobox 整体的 credits 自动同步锁；不影响手动编辑和曲目时段自动同步。 */
		creditsSyncLocked?: boolean;
		showCreditsSyncLock?: boolean;
		class?: string;
	}
	// NOTE: valueExport is for passing out only; changes should be made with the exported functions
	let {
		value: valueExport = $bindable(),
		reactiveFields,
		wideFormat = false,
		valueMetaTags = $bindable(),
		metaTagsRecentCombosState,
		creditsSyncLocked = $bindable(false),
		showCreditsSyncLock = false,
		class: class_ = '',
		...rest
	}: InfoBoxProps = $props();
	setContext('cell-config', () => ({
		keyClass: wideFormat ? 'flex-basis-[5.5rem]' : 'flex-basis-[3.5rem]'
	}));
	const flushUpdate = debounce((revision: number) => {
		if (!modeRich || revision !== infoBoxRevision) return;
		value = JSON.stringify(valueWiki);
		valueExport = value;
	}, 400);
	function update() {
		if (!modeRich) return;
		flushUpdate(infoBoxRevision);
	}
	const sync = debounce((revision: number) => {
		if (revision !== infoBoxRevision) return;
		valueExport = value;
	}, 100);
	$effect(() => {
		value && sync(infoBoxRevision);
	});

	onMount(() => {
		// For legacy compatibility
		if (Array.isArray(metaTagsRecentCombosState.val)) {
			metaTagsRecentCombosState.val = {
				音乐: $state.snapshot(metaTagsRecentCombosState.val) as unknown as string[][]
			};
		}
	});
</script>

<div {...rest} class="relative {modeRich ? 'overflow-auto' : ''} {class_}">
	<div class="flex items-center justify-between gap-2 w-[97.5%] mb-1">
		{#if showCreditsSyncLock}
			<button
				id="execwb-credits-sync-lock"
				type="button"
				aria-pressed={creditsSyncLocked}
				title={creditsSyncLocked
					? '恢复 Infobox 的 credits 自动同步（仍可手动编辑）'
					: '暂停 Infobox 的 credits 自动同步（仍可手动编辑）'}
				class="flex items-center gap-1 min-w-0 text-xs color-bgm-darkgrey hover:color-bgm-teal cursor-pointer border-none bg-transparent p-0 text-left"
				onclick={() => (creditsSyncLocked = !creditsSyncLocked)}
			>
				<span class="shrink-0 color-bgm-teal">{@render creditsLockSVG()}</span>
				<span class="truncate">
					{creditsSyncLocked ? 'Infobox 自动同步已锁' : 'Infobox 自动同步开启'}
				</span>
			</button>
		{:else}
			<span></span>
		{/if}
		<button
			class={'relative z-1 shrink-0 text-bgm-grey hover:text-bgm-darkgrey cursor-pointer ' +
				'border-none border-rd-md bg-bgm-beige w-[30px] h-[30px] p-0'}
			title="切换源码/表格模式"
			onclick={throttle(() => {
				if (!modeRich) {
					if (enterRichMode()) update();
				} else {
					enterRawMode();
				}
			}, 400)}
		>
			<svg
				xmlns="http://www.w3.org/2000/svg"
				width="20"
				height="20"
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				stroke-width="2"
				stroke-linecap="round"
				stroke-linejoin="round"
				class="pt-[3px]"
			>
				{#if modeRich}
					<text
						x="50%"
						y="55%"
						fill="currentColor"
						stroke="none"
						dominant-baseline="middle"
						text-anchor="middle"
						font-family="monospace"
						font-size="20">{'{}'}</text
					>
				{:else}
					<rect x="3" y="3" width="18" height="18" rx="2" /><path d="M21 12H3M12 3v18" />
				{/if}
			</svg>
		</button>
	</div>
	{#if modeRich}
		<RichInfoBox
			class="input-bgm border-none focus:drop-shadow-[_] h-[calc(100%-0.2rem)] pr-[0.5rem] text-sm break-all overflow-auto"
			style="width: {wideFormat ? '96.5%' : '97.5%'};"
			bind:value={valueWiki.data}
			{reactiveFields}
			{update}
			bind:valueMetaTags
			{subjectType}
			recentCombos={metaTagsRecentCombosState.val[subjectType] ?? []}
		/>
	{:else}
		{#if subjectType !== '人物角色'}
			<input
				type="text"
				placeholder="公共标签"
				spellcheck="false"
				bind:value={valueMetaTags}
				class="input-bgm text-sm mb-[0.75rem] w-[94%] flex-basis-[1rem] p-[0.5rem]"
			/>
		{/if}
		<textarea
			class={'input-bgm w-[94%] p-[0.5rem] text-sm break-all ' +
				(subjectType === '人物角色' ? 'h-[calc(100%-1.2rem)]' : 'h-[calc(100%-4.4rem)] ')}
			spellcheck="false"
			bind:value></textarea>
	{/if}
</div>

{#snippet creditsLockSVG()}
	<svg
		xmlns="http://www.w3.org/2000/svg"
		width="15"
		height="15"
		viewBox="0 0 24 24"
		fill="none"
		stroke="currentColor"
		stroke-width="2"
		stroke-linecap="round"
		stroke-linejoin="round"
	>
		{#if creditsSyncLocked}
			<rect fill="currentColor" x="4" y="11" width="16" height="12" rx="2" ry="2"></rect>
			<path d="M7 11V7a5 5 0 0 1 10 0v4"></path>
		{:else}
			<rect x="4" y="11" width="16" height="12" rx="2" ry="2"></rect>
			<path d="M8 11V7a5 5 0 0 1 9.9-1"></path>
		{/if}
	</svg>
{/snippet}
