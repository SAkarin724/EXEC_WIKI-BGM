<script lang="ts" module>
	/**
    Adapted from https://github.com/touchifyapp/svelte-codemirror-editor
    */
	import { HighlightStyle } from '@codemirror/language';
	import { tags } from '@lezer/highlight';
	export type ThemeSpec = Record<string, StyleSpec>;
	export type StyleSpec = {
		[propOrSelector: string]: string | number | StyleSpec | null;
	};
	export { HighlightStyle, tags };
</script>

<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { EditorView, placeholder as placeholderExt } from '@codemirror/view';
	import {
		EditorState,
		StateEffect,
		Transaction,
		type TransactionSpec,
		type Extension
	} from '@codemirror/state';
	import { type LanguageSupport } from '@codemirror/language';

	import {
		crosshairCursor,
		drawSelection,
		dropCursor,
		keymap,
		highlightActiveLine,
		highlightActiveLineGutter,
		rectangularSelection
	} from '@codemirror/view';
	import {
		syntaxHighlighting,
		indentOnInput,
		indentUnit,
		bracketMatching,
		foldGutter,
		foldKeymap
	} from '@codemirror/language';
	import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
	import { searchKeymap, highlightSelectionMatches } from '@codemirror/search';
	import {
		autocompletion,
		completionKeymap,
		closeBrackets,
		closeBracketsKeymap
	} from '@codemirror/autocomplete';
	import { lintKeymap } from '@codemirror/lint';

	type CodeMirrorProps = {
		value?: string;
		class?: string;
		/** 缺省则为纯文本编辑器 */
		lang?: LanguageSupport;
		theme?: Extension;
		styles?: ThemeSpec;
		highlightStyle?: HighlightStyle;
		extensions?: Extension[];
		useTab?: boolean;
		tabSize?: number;
		lineWrapping?: boolean;
		editable?: boolean;
		readonly?: boolean;
		placeholder?: string | HTMLElement;
		onchange?: (value: string) => void;
		/** 主选区 head 所在行变化或编辑器获得焦点时，报告 0 起物理行号。 */
		oncaretlinechange?: (line: number) => void;
		filterPaste?: (text: string) => string;
		flash?: { line: number; seq: number } | null;
	};
	let {
		value = $bindable(),
		class: class_,
		lang,
		theme,
		styles,
		highlightStyle,
		extensions,
		useTab = true,
		tabSize = 2,
		lineWrapping = false,
		editable = true,
		readonly = false,
		placeholder,
		onchange,
		oncaretlinechange,
		filterPaste,
		flash
	}: CodeMirrorProps = $props();

	let element: HTMLDivElement | undefined = $state();
	let view: EditorView;

	export function focus() {
		view?.focus();
	}

	export function dispatchEffect(effect: StateEffect<unknown>) {
		view?.dispatch({ effects: effect });
	}

	let update_from_prop = false;
	let first_config = true;

	let state_extensions = $derived([
		...get_base_extensions(useTab, tabSize, lineWrapping, placeholder, editable, readonly, lang),
		...get_theme(theme, styles, highlightStyle),
		...([
			...(extensions ?? []),
			...(oncaretlinechange
				? [
						EditorView.updateListener.of((update) => {
							if (!update.selectionSet && !update.focusChanged) return;
							const head = update.state.selection.main.head;
							oncaretlinechange(update.state.doc.lineAt(head).number - 1);
						})
					]
				: [])
		] as Extension[])
	]);

	$effect(() => {
		update(value);
	});
	$effect(() => {
		view && state_extensions && reconfigure();
	});

	onMount(() => {
		view = create_editor_view();
	});
	onDestroy(() => view?.destroy());

	// Track-locating command: put the caret at the end of the clicked track's
	// line and flash that line in orange (fade in, then fade out).
	let handledFlashSeq = 0;
	$effect(() => {
		if (!flash || !view) return;
		if (flash.seq === handledFlashSeq) return;
		handledFlashSeq = flash.seq;
		revealAndFlash(flash.line);
	});

	function revealAndFlash(lineNumber: number) {
		if (!view) return;
		const line = view.state.doc.line(lineNumber);
		view.dispatch({
			selection: { anchor: line.to },
			effects: EditorView.scrollIntoView(line.to, { y: 'center' })
		});
		view.focus();
		requestAnimationFrame(() => flashLine(lineNumber));
	}

	function flashLine(lineNumber: number) {
		if (!view) return;
		const line = view.state.doc.line(lineNumber);
		const dom = view.domAtPos(line.from).node;
		let el: HTMLElement | null = dom instanceof HTMLElement ? dom : dom.parentElement;
		while (el && el.nodeType === 1 && !(el as HTMLElement).classList.contains('cm-line')) {
			el = el.parentElement;
		}
		if (!el) return;
		el.animate(
			[
				{ backgroundColor: 'rgba(255, 106, 0, 0)' },
				{ backgroundColor: 'rgba(255, 106, 0, 0.35)', offset: 0.35 },
				{ backgroundColor: 'rgba(255, 106, 0, 0)' }
			],
			{ duration: 800, easing: 'ease-in-out' }
		);
	}

	function create_editor_view(): EditorView {
		return new EditorView({
			parent: element,
			state: create_editor_state(value),
			dispatch(transaction) {
				view.update([transaction]);

				if (!update_from_prop && transaction.docChanged) {
					handle_change();
				}
			}
		});
	}

	function reconfigure(): void {
		if (first_config) {
			first_config = false;
			return;
		}
		view.dispatch({
			effects: StateEffect.reconfigure.of(state_extensions)
		});
	}

	function update(value: string | undefined): void {
		if (!view) return;
		// 本机输入的回显里文档已经等于新值；外部写入只要不同就绝不能跳过。
		if (view.state.doc.toString() === (value ?? '')) return;

		update_from_prop = true;
		try {
			// 外部整篇替换也走事务，语言解析器才会收到新文档并发出 onUpdate。
			// 重建 EditorState 绕过解析通知，预览会停在上一版，直到本机输入才恢复。
			view.dispatch({
				changes: { from: 0, to: view.state.doc.length, insert: value ?? '' },
				annotations: Transaction.addToHistory.of(false)
			});
		} finally {
			update_from_prop = false;
		}
	}

	function handle_change(): void {
		const new_value = view.state.doc.toString();
		if (new_value === value) return;

		value = new_value;
		onchange?.(value);
	}

	function create_editor_state(value: string | undefined): EditorState {
		return EditorState.create({
			doc: value ?? undefined,
			extensions: state_extensions
		});
	}

	function get_base_extensions(
		useTab: boolean,
		tabSize: number,
		lineWrapping: boolean,
		placeholder: string | HTMLElement | undefined,
		editable: boolean,
		readonly: boolean,
		lang: LanguageSupport | undefined
	): Extension[] {
		const extensions: Extension[] = [
			highlightActiveLineGutter(),
			history(),
			foldGutter(),
			drawSelection(),
			dropCursor(),
			EditorState.allowMultipleSelections.of(true),
			indentOnInput(),
			bracketMatching(),
			closeBrackets(),
			autocompletion(),
			rectangularSelection(),
			crosshairCursor(),
			highlightActiveLine(),
			highlightSelectionMatches(),
			keymap.of([
				...closeBracketsKeymap,
				...defaultKeymap,
				...searchKeymap,
				...historyKeymap,
				...foldKeymap,
				...completionKeymap,
				...lintKeymap
			]),
			indentUnit.of(' '.repeat(tabSize)),
			EditorView.editable.of(editable),
			EditorState.readOnly.of(readonly)
		];

		if (useTab) extensions.push(keymap.of([indentWithTab]));
		if (placeholder) extensions.push(placeholderExt(placeholder));
		if (lang) extensions.push(lang);
		if (lineWrapping) extensions.push(EditorView.lineWrapping);
		if (filterPaste)
			extensions.push(
				EditorState.transactionFilter.of((tr) => {
					if (tr.isUserEvent('input.paste')) {
						let trMod: TransactionSpec[] = [];
						tr.changes.iterChanges((fromA, toA, fromB, toB, inserted) => {
							const text = filterPaste(inserted.toString());
							trMod.push({
								changes: { from: fromB, to: toB, insert: text },
								sequential: true // add as follow-up changes
							});
						});
						return [tr, ...trMod.reverse()];
					}
					return tr;
				})
			);

		return extensions;
	}

	function get_theme(
		theme: Extension | undefined,
		styles: ThemeSpec | undefined,
		highlightStyle: HighlightStyle | undefined
	): Extension[] {
		const extensions: Extension[] = [];
		if (styles) extensions.push(EditorView.theme(styles));
		if (theme) extensions.push(theme);
		if (highlightStyle) extensions.push(syntaxHighlighting(highlightStyle));
		return extensions;
	}
</script>

<div class="codemirror-wrapper {class_}" bind:this={element}></div>

<style>
	.codemirror-wrapper :global(.cm-focused) {
		outline: none;
	}
	:global(.cm-editor) {
		height: 100%;
	}
</style>
