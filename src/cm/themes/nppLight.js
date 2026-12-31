import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { EditorView, layer, RectangleMarker } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";

export const config = {
	name: "nppLight",
	dark: false,
	background: "#FFFFFF",
	foreground: "#000000",
	selection: "#75D975",
	selectionMatch: "#9BFF9B",
	cursor: "#000000",
	dropdownBackground: "#FFFFFF",
	dropdownBorder: "#C6C6C8",
	activeLine: "#E8E8FF",
	lineNumber: "#8A8A8E",
	lineNumberActive: "#8A8A8E",
	matchingBracket: "#FFFFFF",
	keyword: "#0000FF",
	storage: "#0000FF",
	variable: "#000000",
	parameter: "#000000",
	function: "#FF00FF",
	string: "#808080",
	constant: "#0000FF",
	type: "#8000FF",
	class: "#000000",
	number: "#FF0000",
	comment: "#008000",
	heading: "#000000",
	invalid: "#FF0000",
	regexp: "#0080FF",
	tag: "#0000FF",
	property: "#8080C0",
	operator: "#000080",
};

// Safely build a CodeMirror highlight rule ignoring undefined tags
const createRule = (tagList, styleOptions) => {
	const filteredTags = tagList.filter(Boolean);
	return filteredTags.length
		? {
				tag: filteredTags,
				...styleOptions,
			}
		: null;
};

const findLineElement = (node) => {
	let current = node;
	if (current && current.nodeType === Node.TEXT_NODE) {
		current = current.parentElement;
	}
	while (current && !current.classList?.contains("cm-line")) {
		current = current.parentElement;
	}
	return current;
};

// Custom background layer for opaque active line and character-exact persistent selection
const persistentSelectionLayer = layer({
	above: false,
	markers(view) {
		const { from, to, head } = view.state.selection.main;
		const doc = view.state.doc;
		const markers = [];
		const scaleX = view.scaleX || 1;
		const scaleY = view.scaleY || 1;
		const scrollRect = view.scrollDOM.getBoundingClientRect();
		const baseLeft = scrollRect.left - view.scrollDOM.scrollLeft * scaleX;
		const baseTop = scrollRect.top - view.scrollDOM.scrollTop * scaleY;

		// Opaque active line highlight (rendered beneath selection markers)
		const activeLine = doc.lineAt(head);
		try {
			const activeLineElement = findLineElement(
				view.domAtPos(activeLine.from).node,
			);
			if (activeLineElement) {
				const lineRect = activeLineElement.getBoundingClientRect();
				if (lineRect.width > 0 && lineRect.height > 0) {
					markers.push(
						new RectangleMarker(
							"cm-activeLinePersistent",
							(lineRect.left - baseLeft) / scaleX,
							(lineRect.top - baseTop) / scaleY,
							lineRect.width / scaleX,
							lineRect.height / scaleY,
						),
					);
				}
			}
		} catch (e) {
			// Active line is outside the rendered viewport
		}

		if (from === to) {
			return markers;
		}

		// Character-exact selection markers constrained to visible ranges
		const domRange = document.createRange();
		const newlineWidth = view.defaultCharacterWidth;
		const wrappedLineHeight = view.defaultLineHeight * scaleY;
		let lastProcessedLine = -1;

		for (const visibleRange of view.visibleRanges) {
			const rangeFrom = Math.max(from, visibleRange.from);
			const rangeTo = Math.min(to, visibleRange.to);
			if (rangeFrom > rangeTo) continue;
			if (rangeFrom === rangeTo && to <= rangeTo) continue;

			const firstLine = doc.lineAt(rangeFrom);
			const lastLine = doc.lineAt(rangeTo);
			const startLineNumber = Math.max(firstLine.number, lastProcessedLine + 1);

			for (
				let lineNumber = startLineNumber;
				lineNumber <= lastLine.number;
				lineNumber++
			) {
				lastProcessedLine = lineNumber;
				const line = doc.line(lineNumber);
				const lineFrom = Math.max(from, line.from);
				const lineTo = Math.min(to, line.to);
				const includesNewline = to > line.to;

				// Empty line or selection starting at a trailing newline
				if (lineFrom >= lineTo) {
					if (!includesNewline) continue;
					const endCoords = view.coordsAtPos(line.to);
					if (!endCoords) continue;
					let lineElement = null;
					try {
						lineElement = findLineElement(view.domAtPos(line.from).node);
					} catch (e) {
						continue;
					}
					if (!lineElement) continue;
					const lineRect = lineElement.getBoundingClientRect();
					if (lineRect.height <= 0) continue;

					const endHeight = endCoords.bottom - endCoords.top;
					const isWrapped =
						view.lineWrapping &&
						endHeight > 0 &&
						lineRect.height > endHeight * 1.5;
					let markerTop = lineRect.top;
					let markerHeight = lineRect.height;
					if (isWrapped) {
						const baseRowHeight = Math.max(endHeight, wrappedLineHeight);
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
									(endCoords.top + endHeight / 2 - lineRect.top) / rowHeight,
								),
							),
						);
						markerTop = lineRect.top + rowIndex * rowHeight;
						markerHeight = rowHeight;
					}

					markers.push(
						new RectangleMarker(
							"cm-selectionPersistent",
							(endCoords.left - baseLeft) / scaleX,
							(markerTop - baseTop) / scaleY,
							newlineWidth,
							markerHeight / scaleY,
						),
					);
					continue;
				}

				// Selected text range with optional newline indicator on the final visual line
				let lineElement = null;
				try {
					const start = view.domAtPos(lineFrom);
					const end = view.domAtPos(lineTo);
					domRange.setStart(start.node, start.offset);
					domRange.setEnd(end.node, end.offset);
					lineElement = findLineElement(start.node);
				} catch (e) {
					continue;
				}
				if (!lineElement) continue;

				const lineRect = lineElement.getBoundingClientRect();
				if (lineRect.height <= 0) continue;

				const rects = domRange.getClientRects();
				let lastValidIndex = -1;
				for (let i = rects.length - 1; i >= 0; i--) {
					if (rects[i].width > 0 && rects[i].height > 0) {
						lastValidIndex = i;
						break;
					}
				}

				for (let i = 0; i < rects.length; i++) {
					const rect = rects[i];
					if (rect.width <= 0 || rect.height <= 0) continue;

					const extraWidth =
						includesNewline && i === lastValidIndex ? newlineWidth : 0;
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
							"cm-selectionPersistent",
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
	},
	update(update) {
		return (
			update.selectionSet ||
			update.docChanged ||
			update.viewportChanged ||
			update.geometryChanged
		);
	},
	class: "cm-selectionPersistentLayer",
});

export const nppLightTheme = EditorView.theme(
	{
		// Editor base background, foreground, and opaque indent guides
		"&": {
			backgroundColor: "#FFFFFF",
			color: "#000000",
			"--indent-guide-color": "#E5E5E5",
		},

		// Line number gutter
		".cm-gutters": {
			backgroundColor: "#FFFFFF",
			color: "#8A8A8E",
			fontSize: "11px",
			borderRight: "none",
		},

		// Transparent native active line (rendered opaquely in persistentSelectionLayer)
		".cm-activeLine": {
			backgroundColor: "transparent !important",
		},
		".cm-activeLineGutter": {
			backgroundColor: "#FFFFFF !important",
			color: "#8A8A8E !important",
		},

		// Selection and smart highlighting
		".cm-selectionMatch": {
			backgroundColor: "#9BFF9B !important",
		},
		"&.cm-focused .cm-content ::selection": {
			backgroundColor: "#75D975 !important",
		},
		"&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground":
			{
				backgroundColor: "transparent !important",
			},
		".cm-selectionPersistent": {
			backgroundColor: "#9BFF9B !important",
		},
		"&.cm-focused .cm-selectionPersistent": {
			backgroundColor: "#75D975 !important",
		},
		".cm-activeLinePersistent": {
			backgroundColor: "#E8E8FF !important",
		},

		// Search matches
		".cm-searchMatch": {
			backgroundColor: "#F9EFCE !important",
			padding: "2px 0 !important",
		},
		".cm-searchMatch.cm-searchMatch-selected": {
			backgroundColor: "#F1D98A !important",
			padding: "2px 0 !important",
		},

		// Matching brackets: #FF0000, Bold, white background
		".cm-matchingBracket, .cm-matchingBracket *": {
			backgroundColor: "#FFFFFF !important",
			color: "#FF0000 !important",
			fontWeight: "bold !important",
			outline: "none !important",
		},

		// Non-matching brackets: #800000, Bold, white background
		".cm-nonmatchingBracket, .cm-nonmatchingBracket *": {
			backgroundColor: "#FFFFFF !important",
			color: "#800000 !important",
			fontWeight: "bold !important",
			outline: "none !important",
		},

		// Code folding gutter
		".cm-foldGutter span": {
			color: "#808080",
		},
		".cm-foldGutter span:hover": {
			color: "#FF0000",
		},

		// Caret
		".cm-cursor, .cm-dropCursor": {
			borderLeftColor: "#000000",
		},
	},
	{ dark: config.dark },
);

// Unified syntax highlighting based on Notepad++ and Markdown++
export const nppLightHighlightStyle = HighlightStyle.define(
	[
		// Keywords: #0000FF, Bold
		createRule(
			[
				t.keyword,
				t.controlKeyword,
				t.definitionKeyword,
				t.moduleKeyword,
				t.operatorKeyword,
				t.bool,
				t.null,
				t.atom,
			],
			{
				color: "#0000FF",
				fontWeight: "bold",
			},
		),

		// Function names and definitions: #FF00FF, Normal
		createRule(
			[
				t.function && t.variableName ? t.function(t.variableName) : null,
				t.definition && t.variableName ? t.definition(t.variableName) : null,
				t.function && t.definition && t.variableName
					? t.function(t.definition(t.variableName))
					: null,
				t.definition && t.function && t.variableName
					? t.definition(t.function(t.variableName))
					: null,
			],
			{
				color: "#FF00FF",
			},
		),

		// Types and standard built-ins: #8000FF, Normal
		createRule([t.typeName, t.standard && t.name ? t.standard(t.name) : null], {
			color: "#8000FF",
		}),

		// Class names: #000000, Bold
		createRule(
			[
				t.className,
				t.definition && t.className ? t.definition(t.className) : null,
			],
			{
				color: "#000000",
				fontWeight: "bold",
			},
		),

		// Modifiers and pseudo-classes: #0000FF, Normal
		createRule([t.modifier], {
			color: "#0000FF",
		}),

		// Preprocessor directives, HTML/XML metadata, YAML frontmatter, and Markdown meta: #804000, Normal
		createRule([t.meta, t.documentMeta, t.macroName, t.processingInstruction], {
			color: "#804000 !important",
			borderLeft: "none !important",
		}),

		// Operators, punctuation, and brackets: #000080, Bold
		createRule(
			[
				t.operator,
				t.compareOperator,
				t.arithmeticOperator,
				t.logicOperator,
				t.bitwiseOperator,
				t.derefOperator,
				t.updateOperator,
				t.definitionOperator,
				t.punctuation,
				t.bracket,
			],
			{
				color: "#000080",
				fontWeight: "bold",
			},
		),

		// Numbers: #FF0000, Normal
		createRule([t.number, t.integer, t.float], {
			color: "#FF0000",
		}),

		// Strings, characters, and escape sequences: #808080, Normal
		createRule([t.string, t.character, t.escape], {
			color: "#808080",
		}),

		// Docstrings, Python f-strings, and special strings: #FF8000, Normal
		createRule(
			[t.docString, t.special && t.string ? t.special(t.string) : null],
			{
				color: "#FF8000",
			},
		),

		// Standard comments: #008000, Normal
		createRule([t.comment, t.lineComment, t.blockComment], {
			color: "#008000",
		}),

		// Documentation comments (JSDoc, Doxygen): #008080, Normal
		createRule([t.docComment], {
			color: "#008080",
		}),

		// Regular expressions: #0080FF, Normal
		createRule([t.regexp], {
			color: "#0080FF",
		}),

		// --- HTML / CSS ---

		// HTML/XML tags and angle brackets: #0000FF, Bold
		createRule([t.tagName, t.angleBracket], {
			color: "#0000FF",
			fontWeight: "bold",
		}),

		// HTML/XML attributes: #FF0000, Normal
		createRule([t.attributeName], {
			color: "#FF0000",
		}),

		// HTML/XML attribute values: #8000FF, Bold
		createRule([t.attributeValue], {
			color: "#8000FF",
			fontWeight: "bold",
		}),

		// CSS properties: #8080C0, Bold
		createRule([t.propertyName], {
			color: "#8080C0",
			fontWeight: "bold",
		}),

		// CSS IDs, labels, and code block language specifiers: #0080FF, Bold
		createRule([t.labelName], {
			color: "#0080FF",
			fontWeight: "bold",
		}),

		// --- Markdown ---

		// Headings (H1-H6)
		createRule([t.heading1], {
			// margin: "0.67em 0",
			fontWeight: "600",
			// paddingBottom: "0.3em",
			fontSize: "2em",
			// borderBottom: "1px solid var(--border-color)",
		}),
		createRule([t.heading2], {
			fontWeight: "600",
			// paddingBottom: "0.3em",
			fontSize: "1.5em",
			// borderBottom: "1px solid var(--border-color)",
		}),
		createRule([t.heading3], {
			fontWeight: "600",
			fontSize: "1.25em",
		}),
		createRule([t.heading4], {
			fontWeight: "600",
			fontSize: "1em",
		}),
		createRule([t.heading5], {
			fontWeight: "600",
			fontSize: "0.875em",
		}),
		createRule([t.heading6], {
			fontWeight: "600",
			fontSize: "0.85em",
			color: "#9198A1",
		}),

		// Bold text
		createRule([t.strong], {
			fontWeight: "600",
			"& + span": {
				borderLeft: "none !important",
			},
		}),

		// Italic text
		createRule([t.emphasis], {
			fontStyle: "italic",
			"& + span": {
				borderLeft: "none !important",
			},
		}),

		// Strikethrough text
		createRule([t.strikethrough], {
			textDecoration: "line-through",
			"& + span": {
				borderLeft: "none !important",
			},
		}),

		// Inline code and code blocks
		createRule([t.monospace], {
			fontFamily:
				"ui-monospace, SFMono-Regular, SF Mono, Menlo, Consolas, Liberation Mono, monospace",
			// fontSize: "85%",
			backgroundColor: "#F2F0F0",
			borderRadius: "6px",
			padding: "0.2em 0.4em",
		}),

		// Blockquotes
		createRule([t.quote], {
			color: "#9198A1",
			borderLeft: "0.25em solid #3D444D",
			paddingTop: "0.075em",
			paddingBottom: "0.075em",
			marginTop: "-0.075em",
			marginBottom: "-0.075em",
			paddingLeft: "1ch",
			marginLeft: "-1ch",
		}),

		// Link text
		createRule([t.link], {
			color: "var(--link-text-color)",
			textDecoration: "none",
		}),

		// Link URLs and references
		createRule([t.url], {
			color: "var(--link-text-color)",
			textDecoration: "underline",
		}),

		// Lists and bullet markers
		/*
		createRule([t.list], {
			paddingLeft: "2em",
		}),
		*/

		// Horizontal rules
		createRule([t.contentSeparator], {
			display: "inline-block",
			width: "100%",
			// color: "var(--border-color)",
			backgroundImage:
				"linear-gradient(var(--border-color), var(--border-color))",
			backgroundSize: "100% 3px",
			backgroundPosition: "center",
			backgroundRepeat: "no-repeat",
			// margin: "1.5rem 0",
		}),

		// --- Diff & General ---

		// Diff inserted: #008000, Normal
		createRule([t.inserted], {
			color: "#008000",
		}),

		// Diff deleted: #800000, Normal
		createRule([t.deleted], {
			color: "#800000",
		}),

		// Diff changed and invalid tokens: #FF0000, Normal
		createRule([t.changed, t.invalid], {
			color: "#FF0000",
		}),

		// Identifiers and general text: #000000, Normal
		createRule([t.variableName, t.name], {
			color: "#000000",
		}),
	].filter(Boolean),
);

export function nppLight() {
	return [
		nppLightTheme,
		syntaxHighlighting(nppLightHighlightStyle),
		persistentSelectionLayer,
	];
}

export default nppLight;
