import {
	getSearchQuery,
	SearchCursor,
	searchPanelOpen,
	type SearchQuery,
} from "@codemirror/search";
import type { Extension } from "@codemirror/state";
import { EditorView, layer, RectangleMarker } from "@codemirror/view";

export interface DocRange {
	from: number;
	to: number;
}

export interface RowAlignedMarkerRange extends DocRange {
	className: string;
}

const toLower = (s: string) => s.toLowerCase();

// Keep the same regular-expression look-around used by CodeMirror's built-in
// search highlighter. Literal searches only need enough context to catch a
// match that crosses a viewport boundary.
const REGEXP_SCAN_MARGIN = 250;
const MAX_SEARCH_MATCH_MARKERS = 400;

export function findLineElement(node: Node | null): HTMLElement | null {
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

export function resolveRowAlignedBounds(
	lineRect: DOMRect,
	rectTop: number,
	rectHeight: number,
	wrappedLineHeight: number,
	lineWrapping: boolean,
): { top: number; height: number } {
	if (!lineWrapping || rectHeight <= 0 || lineRect.height <= rectHeight * 1.5) {
		return { top: lineRect.top, height: lineRect.height };
	}

	const baseRowHeight = Math.max(rectHeight, wrappedLineHeight);
	const lineCount = Math.max(1, Math.round(lineRect.height / baseRowHeight));
	const rowHeight = lineRect.height / lineCount;
	const rowIndex = Math.min(
		lineCount - 1,
		Math.max(
			0,
			Math.floor((rectTop + rectHeight / 2 - lineRect.top) / rowHeight),
		),
	);
	return {
		top: lineRect.top + rowIndex * rowHeight,
		height: rowHeight,
	};
}

export function buildRowAlignedMarkers(
	view: EditorView,
	ranges: readonly RowAlignedMarkerRange[],
): RectangleMarker[] {
	if (!ranges.length) return [];

	const markers: RectangleMarker[] = [];
	const doc = view.state.doc;
	const { from: viewportFrom, to: viewportTo } = view.viewport;
	const scaleX = view.scaleX || 1;
	const scaleY = view.scaleY || 1;
	const scrollRect = view.scrollDOM.getBoundingClientRect();
	const baseLeft = scrollRect.left - view.scrollDOM.scrollLeft * scaleX;
	const baseTop = scrollRect.top - view.scrollDOM.scrollTop * scaleY;
	const newlineWidth = view.defaultCharacterWidth;
	const wrappedLineHeight = view.defaultLineHeight * scaleY;
	const domRange = document.createRange();
	const lineRectCache = new Map<number, DOMRect | null>();

	for (const match of ranges) {
		if (match.from >= match.to) continue;
		if (match.to <= viewportFrom || match.from >= viewportTo) continue;

		const clampedFrom = Math.max(match.from, viewportFrom);
		const clampedTo = Math.min(match.to, viewportTo);
		if (clampedFrom >= clampedTo) continue;

		const firstLine = doc.lineAt(clampedFrom);
		const lastLine = doc.lineAt(clampedTo);

		for (
			let lineNumber = firstLine.number;
			lineNumber <= lastLine.number;
			lineNumber++
		) {
			const line = doc.line(lineNumber);
			const lineFrom = Math.max(clampedFrom, line.from);
			const lineTo = Math.min(clampedTo, line.to);
			const includesNewline = clampedTo > line.to;

			if (lineFrom >= lineTo) {
				if (!includesNewline) continue;

				const endCoords = view.coordsAtPos(line.to);
				if (!endCoords) continue;

				let lineRect = lineRectCache.get(lineNumber);
				if (lineRect === undefined) {
					try {
						const lineElement = findLineElement(view.domAtPos(line.to).node);
						lineRect = lineElement ? lineElement.getBoundingClientRect() : null;
					} catch {
						continue;
					}
					lineRectCache.set(lineNumber, lineRect);
				}
				if (!lineRect || lineRect.height <= 0) continue;

				const { top: markerTop, height: markerHeight } =
					resolveRowAlignedBounds(
						lineRect,
						endCoords.top,
						endCoords.bottom - endCoords.top,
						wrappedLineHeight,
						view.lineWrapping,
					);

				markers.push(
					new RectangleMarker(
						match.className,
						(endCoords.left - baseLeft) / scaleX,
						(markerTop - baseTop) / scaleY,
						newlineWidth,
						markerHeight / scaleY,
					),
				);
				continue;
			}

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
			let lastValidIndex = -1;
			if (includesNewline) {
				for (let i = rects.length - 1; i >= 0; i--) {
					if (rects[i].width > 0 && rects[i].height > 0) {
						lastValidIndex = i;
						break;
					}
				}
			}

			for (let i = 0; i < rects.length; i++) {
				const rect = rects[i];
				if (rect.width <= 0 || rect.height <= 0) continue;

				const extraWidth =
					includesNewline && i === lastValidIndex ? newlineWidth : 0;
				const { top: markerTop, height: markerHeight } =
					resolveRowAlignedBounds(
						lineRect,
						rect.top,
						rect.height,
						wrappedLineHeight,
						view.lineWrapping,
					);

				markers.push(
					new RectangleMarker(
						match.className,
						(rect.left - baseLeft) / scaleX,
						(markerTop - baseTop) / scaleY,
						rect.width / scaleX + extraWidth,
						markerHeight / scaleY,
					),
				);
			}
		}
	}

	return markers;
}

const selectionMatchBaseTheme = EditorView.baseTheme({
	".cm-selectionMatchLayer": { pointerEvents: "none" },
	".cm-selectionMatch": { backgroundColor: "#99ff7780" },
});

// Mirrors @codemirror/search highlightSelectionMatches defaults (minSelectionLength: 1, maxMatches: 100)
// with case-insensitive SearchCursor matching, rendered in a background layer so .cm-line DOM is never mutated.
const selectionMatchLayerExtension = layer({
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

		const matchRanges: RowAlignedMarkerRange[] = [];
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
					matchRanges.push({ from, to, className: "cm-selectionMatch" });
					if (matchRanges.length > 100) return [];
				}
			}
		}
		if (!matchRanges.length) return [];

		return buildRowAlignedMarkers(view, matchRanges);
	},
	update(update) {
		if (
			update.startState.selection.main.empty &&
			update.state.selection.main.empty
		) {
			return false;
		}
		return (
			update.selectionSet ||
			update.docChanged ||
			update.viewportChanged ||
			update.geometryChanged
		);
	},
});

export const selectionMatchLayer: Extension = [
	selectionMatchBaseTheme,
	selectionMatchLayerExtension,
];

function scanMargin(query: SearchQuery): number {
	return query.regexp ? REGEXP_SCAN_MARGIN : query.search.length;
}

function sameHighlightQuery(left: SearchQuery, right: SearchQuery): boolean {
	return (
		left.search === right.search &&
		left.caseSensitive === right.caseSensitive &&
		left.literal === right.literal &&
		left.regexp === right.regexp &&
		left.wholeWord === right.wholeWord &&
		left.test === right.test
	);
}

function scanRanges(
	visibleRanges: readonly DocRange[],
	margin: number,
	docLength: number,
): DocRange[] {
	const ranges: DocRange[] = [];

	for (const visible of visibleRanges) {
		const from = Math.max(0, visible.from - margin);
		const to = Math.min(docLength, visible.to + margin);
		const previous = ranges[ranges.length - 1];

		if (previous && from <= previous.to) {
			previous.to = Math.max(previous.to, to);
		} else {
			ranges.push({ from, to });
		}
	}

	return ranges;
}

const searchMatchBaseTheme = EditorView.baseTheme({
	".cm-searchMatchLayer": { pointerEvents: "none" },
});

// Mirrors src/cm/searchMatchHighlighter.ts using getSearchQuery(state) in a background layer
// so .cm-line DOM is never mutated during search or selection gestures.
const searchMatchLayerExtension = layer({
	above: false,
	class: "cm-searchMatchLayer",
	markers(view) {
		const { state } = view;
		const query = getSearchQuery(state);
		if (!query.search || !query.valid || searchPanelOpen(state)) {
			return [];
		}

		const ranges = scanRanges(
			view.visibleRanges,
			scanMargin(query),
			state.doc.length,
		);
		const selectedRanges = new Map<number, Set<number>>();
		for (const range of state.selection.ranges) {
			if (range.empty) continue;
			let ends = selectedRanges.get(range.from);
			if (!ends) selectedRanges.set(range.from, (ends = new Set()));
			ends.add(range.to);
		}

		const matchRanges: RowAlignedMarkerRange[] = [];
		let capReached = false;
		for (const { from, to } of ranges) {
			const cursor = query.getCursor(state, from, to);
			for (let result = cursor.next(); !result.done; result = cursor.next()) {
				const match = result.value;
				if (match.from >= match.to) continue;
				const ends = selectedRanges.get(match.from);
				const selected = ends?.delete(match.to) === true;
				if (selected && ends && ends.size === 0) {
					selectedRanges.delete(match.from);
				}
				matchRanges.push({
					from: match.from,
					to: match.to,
					className: selected
						? "cm-searchMatch cm-searchMatch-selected"
						: "cm-searchMatch",
				});
				if (matchRanges.length >= MAX_SEARCH_MATCH_MARKERS) {
					capReached = true;
					break;
				}
			}
			if (capReached) break;
		}

		if (capReached && selectedRanges.size > 0) {
			const { from: viewportFrom, to: viewportTo } = view.viewport;
			for (const [selFrom, ends] of selectedRanges) {
				if (selFrom >= viewportTo) continue;
				for (const selTo of ends) {
					if (selTo <= viewportFrom) continue;
					const cursor = query.getCursor(state, selFrom, selTo);
					const result = cursor.next();
					if (
						!result.done &&
						result.value.from === selFrom &&
						result.value.to === selTo
					) {
						matchRanges.push({
							from: selFrom,
							to: selTo,
							className: "cm-searchMatch cm-searchMatch-selected",
						});
					}
				}
			}
		}

		if (!matchRanges.length) return [];

		return buildRowAlignedMarkers(view, matchRanges);
	},
	update(update) {
		const currentQuery = getSearchQuery(update.state);
		const queryChanged = !sameHighlightQuery(
			currentQuery,
			getSearchQuery(update.startState),
		);
		const panelChanged =
			searchPanelOpen(update.state) !== searchPanelOpen(update.startState);

		if (!queryChanged && !panelChanged && !currentQuery.search) {
			return false;
		}

		return (
			queryChanged ||
			panelChanged ||
			update.docChanged ||
			update.selectionSet ||
			update.viewportChanged ||
			update.geometryChanged
		);
	},
});

export const searchMatchLayer: Extension = [
	searchMatchBaseTheme,
	searchMatchLayerExtension,
];
