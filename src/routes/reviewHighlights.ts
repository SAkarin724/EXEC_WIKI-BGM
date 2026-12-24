import { StateEffect, StateField, type Extension } from '@codemirror/state';
import { Decoration, EditorView, ViewPlugin, type DecorationSet, type ViewUpdate } from '@codemirror/view';

/** 只用于确认窗口：把草稿的改写状态画成行背景，不是语法或诊断标记。 */
export const setReviewModifiedLines = StateEffect.define<readonly number[]>();

function lineDecorations(state: EditorView['state'], lines: readonly number[]): DecorationSet {
	const numbers = Array.from(new Set(lines))
		.filter((number) => Number.isInteger(number) && number >= 1 && number <= state.doc.lines)
		.sort((a, b) => a - b);
	return Decoration.set(
		numbers.map((number) =>
			Decoration.line({ class: 'cm-review-modified-line' }).range(state.doc.line(number).from)
		),
		true
	);
}

export function reviewLineHighlighter(getModifiedLines: () => readonly number[]): Extension {
	const modified = StateField.define<DecorationSet>({
		create(state) {
			return lineDecorations(state, getModifiedLines());
		},
		update(decorations, transaction) {
			for (const effect of transaction.effects) {
				if (effect.is(setReviewModifiedLines)) {
					return lineDecorations(transaction.state, effect.value);
				}
			}
			return transaction.docChanged ? decorations.map(transaction.changes) : decorations;
		},
		provide: (field) => EditorView.decorations.from(field)
	});

	const focus = ViewPlugin.fromClass(
		class {
			decorations: DecorationSet = Decoration.none;
			constructor(view: EditorView) {
				this.decorations = this.build(view);
			}
			update(update: ViewUpdate) {
				if (update.docChanged || update.selectionSet || update.focusChanged) {
					this.decorations = this.build(update.view);
				}
			}
			build(view: EditorView): DecorationSet {
				if (!view.hasFocus) return Decoration.none;
				const line = view.state.doc.lineAt(view.state.selection.main.head);
				return Decoration.set([
					Decoration.line({ class: 'cm-review-focus-line' }).range(line.from)
				]);
			}
		},
		{ decorations: (plugin) => plugin.decorations }
	);

	return [modified, focus];
}