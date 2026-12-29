import {
	acceptCompletion,
	closeBrackets,
	closeBracketsKeymap,
	completionKeymap,
} from "@codemirror/autocomplete";
import { history } from "@codemirror/commands";
import {
	bracketMatching,
	defaultHighlightStyle,
	foldGutter,
	indentOnInput,
	syntaxHighlighting,
} from "@codemirror/language";
import { SearchCursor } from "@codemirror/search";
import type { Extension, Range } from "@codemirror/state";
import { EditorState, Prec, Transaction } from "@codemirror/state";
import indentationFolding from "./indentationFolding";
import {
	crosshairCursor,
	Decoration,
	type DecorationSet,
	drawSelection,
	dropCursor,
	EditorView,
	highlightActiveLine,
	highlightActiveLineGutter,
	highlightSpecialChars,
	keymap,
	rectangularSelection,
	tooltips,
	ViewPlugin,
	type ViewUpdate,
} from "@codemirror/view";

const matchDeco = Decoration.mark({ class: "cm-selectionMatch" });
const toLower = (s: string) => s.toLowerCase();

const selectionMatchBaseTheme = EditorView.baseTheme({
	".cm-selectionMatch": { backgroundColor: "#99ff7780" },
	".cm-searchMatch .cm-selectionMatch": { backgroundColor: "transparent" },
});

// Mirrors @codemirror/search highlightSelectionMatches defaults (minSelectionLength: 1, maxMatches: 100)
// with case-insensitive SearchCursor matching.
const matchHighlighter = ViewPlugin.fromClass(
	class {
		decorations: DecorationSet;

		constructor(view: EditorView) {
			this.decorations = this.getDeco(view);
		}

		update(update: ViewUpdate) {
			if (update.selectionSet || update.docChanged || update.viewportChanged) {
				this.decorations = this.getDeco(update.view);
			}
		}

		getDeco(view: EditorView): DecorationSet {
			const { state } = view;
			const sel = state.selection;
			if (sel.ranges.length > 1) return Decoration.none;
			const range = sel.main;
			if (range.empty) return Decoration.none;
			const len = range.to - range.from;
			if (len < 1 || len > 200) return Decoration.none;
			const query = state.sliceDoc(range.from, range.to);
			if (!query) return Decoration.none;

			const deco: Range<Decoration>[] = [];
			for (const part of view.visibleRanges) {
				const cursor = new SearchCursor(
					state.doc,
					query,
					part.from,
					part.to,
					toLower,
				);
				while (!cursor.next().done) {
					const { from, to } = cursor.value;
					if (from >= range.to || to <= range.from) {
						deco.push(matchDeco.range(from, to));
						if (deco.length > 100) return Decoration.none;
					}
				}
			}
			return Decoration.set(deco);
		}
	},
	{ decorations: (v) => v.decorations },
);

const caseInsensitiveSelectionMatches: Extension = [
	selectionMatchBaseTheme,
	matchHighlighter,
];

const SELECTION_EDGE_SCROLL_X_MARGIN = 56;

const scrollImeSelectionIntoView = EditorState.transactionExtender.of((tr) => {
	if (
		tr.selection &&
		!tr.docChanged &&
		!tr.scrollIntoView &&
		tr.annotation(Transaction.userEvent) === "select" &&
		tr.newSelection.ranges.length === 1 &&
		!tr.newSelection.eq(tr.startState.selection)
	) {
		const prev = tr.startState.selection.main;
		const next = tr.newSelection.main;
		let targetPos = next.head;
		let movedHorizontalDir = 0;
		if (
			next.from !== prev.from &&
			(next.to === prev.to || next.to === prev.from)
		) {
			targetPos = next.from;
			movedHorizontalDir = Math.sign(next.from - prev.from);
		} else if (
			next.to !== prev.to &&
			(next.from === prev.from || next.from === prev.to)
		) {
			targetPos = next.to;
			movedHorizontalDir = Math.sign(next.to - prev.to);
		}
		let xMargin = 5;
		if (!next.empty && movedHorizontalDir !== 0) {
			const line = tr.state.doc.lineAt(targetPos);
			if (
				(movedHorizontalDir > 0 && targetPos < line.to) ||
				(movedHorizontalDir < 0 && targetPos > line.from)
			) {
				xMargin = SELECTION_EDGE_SCROLL_X_MARGIN;
			}
		}
		return { effects: EditorView.scrollIntoView(targetPos, { xMargin }) };
	}
	return null;
});

export interface BaseExtensionOptions {
	autoIndent?: boolean;
	codeFolding?: boolean;
	autoCloseBrackets?: boolean;
	bracketMatching?: boolean;
	highlightActiveLine?: boolean;
	highlightSelectionMatches?: boolean;
}

/**
 * Base extensions roughly matching the useful parts of CodeMirror's basicSetup
 */
export default function createBaseExtensions(
	options: BaseExtensionOptions = {},
): Extension[] {
	const {
		autoIndent = true,
		codeFolding = true,
		autoCloseBrackets = true,
		bracketMatching: enableBracketMatching = true,
		highlightActiveLine: enableHighlightActiveLine = true,
		highlightSelectionMatches: enableHighlightSelectionMatches = true,
	} = options;
	const extensions: Extension[] = [
		highlightSpecialChars(),
		history(),
	];

	if (enableHighlightActiveLine) extensions.push(highlightActiveLineGutter());
	if (codeFolding) extensions.push(foldGutter(), indentationFolding);
	extensions.push(drawSelection());
	extensions.push(dropCursor());
	extensions.push(EditorState.allowMultipleSelections.of(true));
	extensions.push(scrollImeSelectionIntoView);
	if (autoIndent) extensions.push(indentOnInput());
	extensions.push(
		syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
	);
	if (enableBracketMatching) extensions.push(bracketMatching());
	if (autoCloseBrackets) extensions.push(closeBrackets());
	extensions.push(rectangularSelection());
	extensions.push(crosshairCursor());
	if (enableHighlightActiveLine) extensions.push(highlightActiveLine());
	if (enableHighlightSelectionMatches) {
		extensions.push(caseInsensitiveSelectionMatches);
	}
	extensions.push(
		Prec.highest(keymap.of([{ key: "Tab", run: acceptCompletion }])),
	);
	extensions.push(
		keymap.of([
			...(autoCloseBrackets ? closeBracketsKeymap : []),
			...completionKeymap,
		]),
	);
	extensions.push(
		// This prevents tooltips from being going out of the editor area
		tooltips({
			tooltipSpace: (view) => {
				const rect = view.dom.getBoundingClientRect();
				return {
					top: rect.top,
					left: rect.left,
					bottom: window.innerHeight,
					right: window.innerWidth,
				};
			},
		}),
	);

	return extensions;
}
