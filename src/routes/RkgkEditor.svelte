<script lang="ts">
	import CodeMirror, { HighlightStyle, tags, type ThemeSpec } from './CodeMirror.svelte';
	import {
		partsTracksConverter,
		getHighlightSpecialChars,
		getFullWidthMarker
	} from './codeMirrorExtension.ts';
	import { rkgk, type RawRelease } from './lang-rkgk.ts';
	import { getLinter } from './lint-rkgk.ts';
	import { reviewLineHighlighter, setReviewModifiedLines } from './reviewHighlights.ts';

	interface RkgkEditorProps {
		value: string;
		onUpdate: (disc: RawRelease) => void;
		writeTrackInfoFromRelease: (style: 'tracks' | 'parts') => string;
		locateCommand?: { line: number; seq: number } | null;
		class?: string;
		editorClass?: string;
		styles?: ThemeSpec;
		placeholder?: string;
		/** 调用方可用它聚焦或保存／恢复视口。 */
		onready?: (controls: { focus: () => void }) => void;
		/** 确认窗口传入相对自动稿改写或新增的行（0 起）；主工具不传，不启用行装饰。 */
		reviewModifiedLines?: readonly number[];
		/** 仅确认窗口订阅主选区所在行，用于与歌词对照联动。 */
		oncaretlinechange?: (line: number) => void;
	}
	let {
		value = $bindable(),
		onUpdate,
		writeTrackInfoFromRelease,
		locateCommand,
		class: class_ = '',
		editorClass,
		styles,
		placeholder = '物凄い勢いでけーねが物凄いうた 編曲：sumijun 作詞：いずみん',
		onready,
		reviewModifiedLines,
		oncaretlinechange
	}: RkgkEditorProps = $props();

	let cm: CodeMirror | undefined = $state();

	$effect(() => {
		if (cm) onready?.({ focus: () => cm?.focus() });
	});
	$effect(() => {
		if (cm && reviewModifiedLines) {
			cm.dispatchEffect(setReviewModifiedLines.of([...reviewModifiedLines]));
		}
	});

	function filterPaste(text: string) {
		return text.replace(/\s+$/g, '').normalize('NFC');
	}
	// 与主工具 TrackInfo 共用同一份语义色；节点映射见 lang-rkgk.ts 的 FIELD2NODETYPE。
	const highlightStyle = HighlightStyle.define([
		{ tag: tags.typeName, color: '#f09199' },
		{ tag: tags.literal, color: '#69c' },
		{ tag: tags.keyword, color: '#9065ed' },
		{ tag: tags.invalid, color: '#f00' },
		{ tag: tags.heading, color: '#333', fontWeight: 'bold' },
		{ tag: tags.comment, color: '#999' },
		{ tag: tags.annotation, color: '#777' },
		{ tag: tags.modifier, color: '#777' }
	]);
	// svelte-ignore state_referenced_locally
	const reviewExtension =
		reviewModifiedLines !== undefined ? reviewLineHighlighter(() => reviewModifiedLines ?? []) : null;
	const extensions = [
		getLinter(),
		partsTracksConverter((style) => writeTrackInfoFromRelease(style)),
		getHighlightSpecialChars(),
		getFullWidthMarker(),
		...(reviewExtension ? [reviewExtension] : [])
	];
</script>

{#await rkgk(onUpdate) then { lang }}
	<CodeMirror
		bind:this={cm}
		class={editorClass ?? class_}
		{styles}
		{highlightStyle}
		{placeholder}
		{lang}
		bind:value
		{filterPaste}
		{extensions}
		{oncaretlinechange}
		flash={locateCommand}
	/>
{/await}