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
import type { Extension } from "@codemirror/state";
import { EditorState, Prec, Transaction } from "@codemirror/state";
import indentationFolding from "./indentationFolding";
import {
	crosshairCursor,
	drawSelection,
	dropCursor,
	EditorView,
	highlightActiveLine,
	highlightActiveLineGutter,
	highlightSpecialChars,
	keymap,
	layer,
	RectangleMarker,
	rectangularSelection,
	tooltips,
	ViewPlugin,
	type ViewUpdate,
} from "@codemirror/view";

const toLower = (s: string) => s.toLowerCase();

const selectionMatchBaseTheme = EditorView.baseTheme({
	".cm-selectionMatchLayer": { pointerEvents: "none" },
	".cm-selectionMatch": { backgroundColor: "#99ff7780" },
});

function findLineElement(node: Node | null): HTMLElement | null {
	let current: Node | null = node;
	if (current && current.nodeType === Node.TEXT_NODE) {
		current = current.parentElement;
	}
	while (
		current &&
		!(current instanceof HTMLElement && current.classList.contains("cm-line"))
	) {
		current = current.parentElement;
	}
	return current instanceof HTMLElement ? current : null;
}

// Mirrors @codemirror/search highlightSelectionMatches defaults (minSelectionLength: 1, maxMatches: 100)
// with case-insensitive SearchCursor matching, rendered in a background layer so .cm-line DOM is never mutated.
const selectionMatchLayer = layer({
	above: false,
	class: "cm-selectionMatchLayer",
	markers(view) {
		const { state } = view;
		const sel = state.selection;
		if (sel.ranges.length > 1) return [];
		const range = sel.main;
		if (range.empty) return [];
		const len = range.to - range.from;
		if (len < 1 || len > 200) return [];
		const query = state.sliceDoc(range.from, range.to);
		if (!query) return [];

		const matchRanges: { from: number; to: number }[] = [];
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
					matchRanges.push({ from, to });
					if (matchRanges.length > 100) return [];
				}
			}
		}
		if (!matchRanges.length) return [];

		const markers: RectangleMarker[] = [];
		const doc = state.doc;
		const scaleX = view.scaleX || 1;
		const scaleY = view.scaleY || 1;
		const scrollRect = view.scrollDOM.getBoundingClientRect();
		const baseLeft = scrollRect.left - view.scrollDOM.scrollLeft * scaleX;
		const baseTop = scrollRect.top - view.scrollDOM.scrollTop * scaleY;
		const wrappedLineHeight = view.defaultLineHeight * scaleY;
		const domRange = document.createRange();
		const lineRectCache = new Map<number, DOMRect | null>();

		for (const match of matchRanges) {
			const firstLine = doc.lineAt(match.from);
			const lastLine = doc.lineAt(match.to);

			for (
				let lineNumber = firstLine.number;
				lineNumber <= lastLine.number;
				lineNumber++
			) {
				const line = doc.line(lineNumber);
				const lineFrom = Math.max(match.from, line.from);
				const lineTo = Math.min(match.to, line.to);
				if (lineFrom >= lineTo) continue;

				let startNode: Node;
				try {
					const start = view.domAtPos(lineFrom);
					const end = view.domAtPos(lineTo);
					domRange.setStart(start.node, start.offset);
					domRange.setEnd(end.node, end.offset);
					startNode = start.node;
				} catch {
					continue;
				}

				let lineRect = lineRectCache.get(lineNumber);
				if (lineRect === undefined) {
					const lineElement = findLineElement(startNode);
					lineRect = lineElement ? lineElement.getBoundingClientRect() : null;
					lineRectCache.set(lineNumber, lineRect);
				}
				if (!lineRect || lineRect.height <= 0) continue;

				const rects = domRange.getClientRects();
				for (let i = 0; i < rects.length; i++) {
					const rect = rects[i];
					if (rect.width <= 0 || rect.height <= 0) continue;

					const isWrapped =
						view.lineWrapping && lineRect.height > rect.height * 1.5;
					let markerTop = lineRect.top;
					let markerHeight = lineRect.height;
					if (isWrapped) {
						const baseRowHeight = Math.max(rect.height, wrappedLineHeight);
						const lineCount = Math.max(
							1,
							Math.round(lineRect.height / baseRowHeight),
						);
						const rowHeight = lineRect.height / lineCount;
						const rowIndex = Math.min(
							lineCount - 1,
							Math.max(
								0,
								Math.floor(
									(rect.top + rect.height / 2 - lineRect.top) / rowHeight,
								),
							),
						);
						markerTop = lineRect.top + rowIndex * rowHeight;
						markerHeight = rowHeight;
					}

					markers.push(
						new RectangleMarker(
							"cm-selectionMatch",
							(rect.left - baseLeft) / scaleX,
							(markerTop - baseTop) / scaleY,
							rect.width / scaleX,
							markerHeight / scaleY,
						),
					);
				}
			}
		}

		return markers;
	},
	update(update) {
		return (
			update.selectionSet ||
			update.docChanged ||
			update.viewportChanged ||
			update.geometryChanged
		);
	},
});

const caseInsensitiveSelectionMatches: Extension = [
	selectionMatchBaseTheme,
	selectionMatchLayer,
];

const SELECTION_EDGE_GLIDE_MARGIN = 56;
const SELECTION_EDGE_GLIDE_SPEED = 300;
const SELECTION_EDGE_GLIDE_MAX_DT = 0.05;
const SELECTION_EDGE_LINE_END_MARGIN = 16;

function getMovedSelectionEndpoint(
	prev: { from: number; to: number },
	next: { from: number; to: number; head: number },
): { pos: number; dir: number } {
	if (
		next.from !== prev.from &&
		(next.to === prev.to || next.to === prev.from)
	) {
		return { pos: next.from, dir: Math.sign(next.from - prev.from) };
	}
	if (
		next.to !== prev.to &&
		(next.from === prev.from || next.from === prev.to)
	) {
		return { pos: next.to, dir: Math.sign(next.to - prev.to) };
	}
	return { pos: next.head, dir: 0 };
}

const scrollImeSelectionIntoView = EditorState.transactionExtender.of((tr) => {
	if (
		tr.selection &&
		!tr.docChanged &&
		!tr.scrollIntoView &&
		tr.annotation(Transaction.userEvent) === "select" &&
		tr.newSelection.ranges.length === 1 &&
		!tr.newSelection.eq(tr.startState.selection)
	) {
		const { pos } = getMovedSelectionEndpoint(
			tr.startState.selection.main,
			tr.newSelection.main,
		);
		return { effects: EditorView.scrollIntoView(pos) };
	}
	return null;
});

interface SelectionEdgeGlideMeasure {
	rect: DOMRect;
	leftEdge: number;
	lineNumber: number;
	maxScrollLeft: number;
	goalScrollLeft: number | null;
	dir: number;
}

const selectionEdgeHorizontalGlide = ViewPlugin.fromClass(
	class {
		raf = 0;
		dir = 0;
		goalScrollLeft = 0;
		lastTime = 0;
		expectedScrollLeft: number | null = null;
		cachedRect: DOMRect | null = null;
		cachedLeftEdge = 0;
		lineLimitNumber = -1;
		lineMaxScrollLeft = Number.POSITIVE_INFINITY;
		generation = 0;

		update(update: ViewUpdate) {
			if (update.docChanged || update.geometryChanged) {
				this.stop();
				return;
			}
			if (!update.selectionSet) return;
			const { view, state, startState } = update;
			if (view.lineWrapping || state.readOnly) {
				this.stop();
				return;
			}
			const isSelectRange = update.transactions.some(
				(tr) =>
					tr.selection &&
					!tr.docChanged &&
					!tr.scrollIntoView &&
					tr.annotation(Transaction.userEvent) === "select",
			);
			if (!isSelectRange) {
				this.stop();
				return;
			}
			const next = state.selection.main;
			if (
				state.selection.ranges.length !== 1 ||
				next.empty ||
				state.selection.eq(startState.selection)
			) {
				this.stop();
				return;
			}
			const { pos, dir } = getMovedSelectionEndpoint(
				startState.selection.main,
				next,
			);
			if (dir === 0) {
				this.stop();
				return;
			}
			if (this.dir !== 0 && this.dir !== dir) {
				this.stop();
			}
			const line = state.doc.lineAt(pos);
			if ((dir > 0 && pos >= line.to) || (dir < 0 && pos <= line.from)) {
				this.stop();
				return;
			}

			const gen = this.generation;
			const measurePos = pos;
			const measureDir = dir;
			const measureLineNumber = line.number;
			const measureLineTo = line.to;
			const measureLineLength = line.length;

			view.requestMeasure<SelectionEdgeGlideMeasure | null>({
				key: this,
				read: (v) => {
					if (gen !== this.generation) return null;
					const scroller = v.scrollDOM;
					if (!scroller) return null;
					const rect = this.cachedRect ?? scroller.getBoundingClientRect();
					const leftEdge = this.cachedRect
						? this.cachedLeftEdge
						: rect.left +
							Math.max(
								0,
								v.contentDOM.getBoundingClientRect().left +
									scroller.scrollLeft -
									rect.left,
							);
					const coords = v.coordsAtPos(measurePos);
					if (!coords) return null;

					const currentScrollLeft = scroller.scrollLeft;
					if (measureDir > 0) {
						const threshold = rect.right - SELECTION_EDGE_GLIDE_MARGIN;
						if (coords.right <= threshold) {
							return {
								rect,
								leftEdge,
								lineNumber: this.lineLimitNumber,
								maxScrollLeft: this.lineMaxScrollLeft,
								goalScrollLeft: null,
								dir: measureDir,
							};
						}
						let maxScrollLeft = this.lineMaxScrollLeft;
						if (measureLineNumber !== this.lineLimitNumber) {
							if (measureLineLength === 0) {
								maxScrollLeft = 0;
							} else {
								const endCoords = v.coordsAtPos(measureLineTo);
								maxScrollLeft = endCoords
									? Math.max(
											0,
											currentScrollLeft +
												(endCoords.right - rect.right) +
												SELECTION_EDGE_LINE_END_MARGIN,
										)
									: Number.POSITIVE_INFINITY;
							}
						}
						if (currentScrollLeft >= maxScrollLeft) {
							return {
								rect,
								leftEdge,
								lineNumber: measureLineNumber,
								maxScrollLeft,
								goalScrollLeft: null,
								dir: measureDir,
							};
						}
						const goalScrollLeft = Math.min(
							maxScrollLeft,
							currentScrollLeft + (coords.right - threshold),
						);
						return {
							rect,
							leftEdge,
							lineNumber: measureLineNumber,
							maxScrollLeft,
							goalScrollLeft:
								goalScrollLeft > currentScrollLeft + 0.5
									? goalScrollLeft
									: null,
							dir: measureDir,
						};
					}

					const threshold = leftEdge + SELECTION_EDGE_GLIDE_MARGIN;
					if (coords.left >= threshold || currentScrollLeft <= 0) {
						return {
							rect,
							leftEdge,
							lineNumber: this.lineLimitNumber,
							maxScrollLeft: this.lineMaxScrollLeft,
							goalScrollLeft: null,
							dir: measureDir,
						};
					}
					const goalScrollLeft = Math.max(
						0,
						currentScrollLeft - (threshold - coords.left),
					);
					return {
						rect,
						leftEdge,
						lineNumber: this.lineLimitNumber,
						maxScrollLeft: this.lineMaxScrollLeft,
						goalScrollLeft:
							goalScrollLeft < currentScrollLeft - 0.5 ? goalScrollLeft : null,
						dir: measureDir,
					};
				},
				write: (result, v) => {
					if (!result || gen !== this.generation) return;
					if (result.goalScrollLeft == null) {
						if (this.raf && this.dir === result.dir) {
							this.stop();
						}
						return;
					}
					this.cachedRect = result.rect;
					this.cachedLeftEdge = result.leftEdge;
					this.lineLimitNumber = result.lineNumber;
					this.lineMaxScrollLeft = result.maxScrollLeft;

					if (this.raf && this.dir === result.dir) {
						this.goalScrollLeft =
							result.dir > 0
								? Math.max(this.goalScrollLeft, result.goalScrollLeft)
								: Math.min(this.goalScrollLeft, result.goalScrollLeft);
						return;
					}
					this.start(v, result.dir, result.goalScrollLeft);
				},
			});
		}

		start(view: EditorView, dir: number, goalScrollLeft: number) {
			if (this.raf) cancelAnimationFrame(this.raf);
			this.dir = dir;
			this.goalScrollLeft = goalScrollLeft;
			this.lastTime = 0;
			this.expectedScrollLeft = null;

			const step = (now: number) => {
				const scroller = view.scrollDOM;
				if (!scroller || this.dir === 0) {
					this.stop();
					return;
				}
				const currentLeft = scroller.scrollLeft;
				if (
					this.expectedScrollLeft !== null &&
					((this.dir > 0 && currentLeft < this.expectedScrollLeft - 1) ||
						(this.dir < 0 && currentLeft > this.expectedScrollLeft + 1))
				) {
					this.stop();
					return;
				}
				const remaining = this.goalScrollLeft - currentLeft;
				if (
					(this.dir > 0 && remaining <= 0.5) ||
					(this.dir < 0 && remaining >= -0.5)
				) {
					this.stop();
					return;
				}
				const dt = this.lastTime
					? Math.min(
							Math.max((now - this.lastTime) / 1000, 0),
							SELECTION_EDGE_GLIDE_MAX_DT,
						)
					: 1 / 60;
				this.lastTime = now;
				if (dt === 0) {
					this.raf = requestAnimationFrame(step);
					return;
				}
				const maxStep = SELECTION_EDGE_GLIDE_SPEED * dt;
				const nextLeft =
					this.dir > 0
						? Math.min(this.goalScrollLeft, currentLeft + maxStep)
						: Math.max(this.goalScrollLeft, currentLeft - maxStep);
				scroller.scrollLeft = nextLeft;
				const appliedLeft = scroller.scrollLeft;
				if (appliedLeft === currentLeft) {
					this.stop();
					return;
				}
				this.expectedScrollLeft = appliedLeft;
				if (
					(this.dir > 0 && appliedLeft >= this.goalScrollLeft - 0.5) ||
					(this.dir < 0 && appliedLeft <= this.goalScrollLeft + 0.5)
				) {
					this.stop();
					return;
				}
				this.raf = requestAnimationFrame(step);
			};

			this.raf = requestAnimationFrame(step);
		}

		stop() {
			this.generation++;
			if (this.raf) {
				cancelAnimationFrame(this.raf);
				this.raf = 0;
			}
			this.dir = 0;
			this.lastTime = 0;
			this.expectedScrollLeft = null;
			this.cachedRect = null;
			this.lineLimitNumber = -1;
			this.lineMaxScrollLeft = Number.POSITIVE_INFINITY;
		}

		destroy() {
			this.stop();
		}
	},
);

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
	extensions.push(selectionEdgeHorizontalGlide);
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
