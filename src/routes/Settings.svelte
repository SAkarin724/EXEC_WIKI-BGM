<script lang="ts" module>
	export interface Settings extends Record<string, any> {
		bgmUID: string;
		metaTags: string;
		newInfoBox: string;
		shouldCleanCircleParentheses: boolean;
		allowAllSpaceInCreatorName: boolean;
		shouldAutofillArrangment: boolean;
		useOriginalSplitRolesFormat: boolean;
		defaultOpenBGMNewAfterPack: boolean;
		defaultFullPatch: boolean;
		/** 艺术家职位是否启用连接词规则（feat. / ft / fw / vs / with）；关掉后其他职位仍按 & / × / + 处理 */
		useArtistJoiner: boolean;
	}
	export const defaultSettings: Settings = {
		bgmUID: '',
		metaTags: '',
		newInfoBox: `
{{Infobox Album
|中文名= 
|别名={
}
|艺术家= 
|作曲= 
|编曲= 
|作词= 
|厂牌= 
|发售日期= 
|价格= 
|版本特性= 
|播放时长= 
|录音= 
|碟片数量= 
}}
	`.trim(),
		shouldCleanCircleParentheses: true,
		allowAllSpaceInCreatorName: false,
		shouldAutofillArrangment: true,
		useOriginalSplitRolesFormat: false,
		defaultOpenBGMNewAfterPack: false,
		defaultFullPatch: true,
		useArtistJoiner: true
	};
</script>

<script lang="ts">
	import RelaDb, * as relaDb from './RelaDB.svelte';
	import { localStorage$state } from './utils.svelte';
	import Panel from './Panel.svelte';
	import Button from './Button.svelte';
	import LinkSvg from '$lib/LinkSvg.svelte';
	import { toast } from './Toast.svelte';
	import Tooltip from '$lib/Tooltip.svelte';
	import { untrack } from 'svelte';
	import MetaTag, {
		storeRecentCombo as metaTagStoreRecentCombo
	} from '$lib/richInfoBox/MetaTag.svelte';

	interface SettingsProps {
		settings: Settings;
		showSettings: boolean;
		showRelaDB: boolean;
		metaTagsRecentCombosState: { val: Record<string, string[][]> };
		/** 确认窗口打开时，把原有固定入口与抽屉提到窗口之上。 */
		raised?: boolean;
		onlibrarychange?: () => void;
	}
	let {
		settings: __settings = $bindable(),
		showSettings = $bindable(),
		showRelaDB = $bindable(),
		metaTagsRecentCombosState,
		raised = false,
		onlibrarychange
	}: SettingsProps = $props();
	// 啊，最后还是得上元编程么……
	// The settings (__settings) object pass-in is a normal object, but the settings object within the component is a Proxy.
	// It will trigger a reassignment of the __settings object when any of its properties are (reactively) changed,
	// which ensures the outside getter is called.
	const settingsHandler = {
		get: (target: Settings, prop: string) => {
			return __settings[prop];
		},
		set: (target: Settings, prop: string, value: any) => {
			__settings = { ...$state.snapshot(__settings), [prop]: value };
			return true;
		}
	};
	let settings = new Proxy(__settings, settingsHandler);

	const panelElClass = 'w-[85%] mx-auto my-4';
	const labelClass = 'text-bgm-darkgrey my-1';
	const parserSettings = [
		{
			id: 'shouldCleanCircleParentheses',
			text: '去除人名后括号内的社团名'
		},
		{
			id: 'allowAllSpaceInCreatorName',
			text: '将所有空格视为人名的一部分',
			hint: '默认情况下只会把英文名中的空格视为名字的一部分'
		},
		{
			id: 'shouldAutofillArrangment',
			text: '将作曲者视作未指定的编曲'
		},
		{
			id: 'useOriginalSplitRolesFormat',
			text: '使用原版乐器职位构造方式',
			hint: '原版功能构造格式：|乐器= 创作者1 (乐器1)、创作者2 (乐器2)（乐器/设计/插图通用）'
		},
		{
			id: 'useArtistJoiner',
			text: '艺术家职位按连接词写法拆分',
			hint: '支持写法：feat. / ft / fw / vs / with / & / × / +；关掉后艺术家的连接词写法整条保留；其他职位始终只按 & / × / + 这类通用分隔处理，关联不受影响'
		}
	];
	const uiSettings = [
		{
			id: 'defaultOpenBGMNewAfterPack',
			text: '默认将打包升级为二连击',
			hint: '也可按住 Shift 键来切换成非默认行为'
		},
		{
			id: 'defaultFullPatch',
			text: '默认将打包写入全量Patch',
			hint: '默认所有已填职位都会写入Patch，关闭后打包只写入没有人物关联的 Patch'
		}
	];

	let lastExportTime = localStorage$state('last-export-time', Date.now());
	// The global tag picker only needs the music tags (this tool targets music releases).
	const metaTagSubjectType = '音乐';
	const recentCombos = $derived(metaTagsRecentCombosState.val[metaTagSubjectType] ?? []);
	function storeRecentCombo(combo: string) {
		if (combo.trim() === '') return;
		metaTagsRecentCombosState.val = {
			...metaTagsRecentCombosState.val,
			[metaTagSubjectType]: metaTagStoreRecentCombo(
				combo,
				$state.snapshot(metaTagsRecentCombosState.val[metaTagSubjectType] ?? []),
				metaTagSubjectType
			)
		};
	}
	async function importBackup() {
		let el = document.createElement('input');
		el.type = 'file';
		el.accept = 'text/plain';
		el.style.display = 'none';
		el.onchange = async () => {
			const files = el.files;
			if (!files) return;
			const text = await files[0].text();
			const [settings_line, ...lines] = text.trim().split('\n');
			await relaDb.importBulk(lines);
			__settings = { ...defaultSettings, ...JSON.parse(settings_line) }; // This will also trigger a reparsing
			toast('已导入设置与关联数据库');
			await relaDb.persist();
		};
		el.click();
	}
	async function exportBackup() {
		const data = JSON.stringify(__settings) + '\n' + (await relaDb.exportBulk());
		let el = document.createElement('a');
		el.href = 'data:text/plain;charset=utf-8,' + encodeURIComponent(data);
		el.download = 'execwb-settings.txt';
		el.style.display = 'none';
		document.body.appendChild(el);
		el.click();
		document.body.removeChild(el);
		lastExportTime.val = Date.now();
	}

	function closeRelaDB() {
		showRelaDB = false;
	}
	// Remember each chosen global tag combo so it shows up in "recent combos".
	// storeRecentCombo reads & writes metaTagsRecentCombosState.val, so wrap it in
	// untrack to keep the effect dependent only on settings.metaTags. Otherwise the
	// write would re-trigger the effect and loop forever (effect_update_depth_exceeded).
	$effect(() => {
		const combo = settings.metaTags;
		if (combo.trim() === '') return;
		untrack(() => storeRecentCombo(combo));
	});
</script>

<div class="fixed bottom-0 right-[3rem]{raised ? ' z-[6]' : ''}">
	<a href="/docs" target="_blank">
		<Button class="p-1.5 bg-bgm-lightergrey text-[1rem]" onclick={async () => {}}>
			指南<LinkSvg />
		</Button>
	</a>
	{@render SettingsToggle(async () => (showRelaDB = !showRelaDB), '关联数据库', 'execwb-reladb')}
	{@render SettingsToggle(async () => (showSettings = !showSettings), '设置', 'execwb-settings')}
</div>

{#snippet SettingsToggle(tfn: () => Promise<any>, text: string, id: string)}
	<Button class="p-2.5 bg-bgm-lightergrey text-[1rem]" onclick={tfn} {id}>
		{text}
	</Button>
{/snippet}

<Panel buttonId="execwb-settings" bind:shown={showSettings} layerClass={raised ? 'z-[7]' : 'z-2'}>
	<div class={panelElClass}>
		<h2 class="text-bgm-pink">设置</h2>
	</div>
	<div class={panelElClass}>
		<label class={labelClass} for="bgmUID">BGM 用户名</label>
		<input
			id="bgmUID"
			spellcheck="false"
			class="input-bgm w-[95%] p-1.5 text-sm"
			bind:value={settings.bgmUID}
		/>
	</div>
	<div class={panelElClass}>
		<label class={labelClass} for="globalMetaTag">全局维基标签</label>
		<MetaTag
			id="globalMetaTag"
			bind:value={settings.metaTags}
			subjectType={metaTagSubjectType}
			{recentCombos}
			class="border-solid border-1 border-light-9 rounded-md w-[99%]"
		/>
	</div>
	<div class={panelElClass}>
		<label class={labelClass} for="newInfoBox">Infobox 模板</label>
		<textarea
			id="newInfoBox"
			spellcheck="false"
			class="input-bgm w-[95%] h-[19.5rem] p-1.5 text-sm"
			bind:value={settings.newInfoBox}></textarea>
	</div>
	<div class={panelElClass}>
		<div class={labelClass}>解析器</div>
		{#each parserSettings as { id, text, hint }}
			{@render Checkbox(id, text, hint)}
		{/each}
	</div>
	<div class={panelElClass}>
		<div class={labelClass}>界面</div>
		{#each uiSettings as { id, text, hint }}
			{@render Checkbox(id, text, hint)}
		{/each}
	</div>
	<div class={panelElClass}>
		<div class="{labelClass} block">设置与关联库备份</div>
		<Button onclick={importBackup} id="settings-import-backup">导入文件</Button>
		<Button onclick={exportBackup} id="settings-export-backup">导出文件</Button>
	</div>
</Panel>

{#snippet Checkbox(id: string, text: string, hint: string | undefined)}
	<div>
		<input {id} type="checkbox" class="my-2 vertical-mid" bind:checked={settings[id]} />
		<label class="text-bgm-darkgrey text-xs my-2 vertical-mid" for={id}>
			{text}
			{#if hint}
				<Tooltip title={hint} class="text-xs" />
			{/if}
		</label>
	</div>
{/snippet}

<Panel buttonId="execwb-reladb" bind:shown={showRelaDB} layerClass={raised ? 'z-[7]' : 'z-2'}>
	<div class={panelElClass}>
		<h2 class="text-bgm-pink">关联数据库</h2>
	</div>
	<RelaDb class={panelElClass} bind:bgmUID={settings.bgmUID} {closeRelaDB} {onlibrarychange} />
</Panel>
