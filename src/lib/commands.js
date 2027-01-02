import fsOperation from "fileSystem";
import { selectAll } from "@codemirror/commands";
import { focusEditorIfEditable } from "cm/editorReadOnly";
import Sidebar from "components/sidebar";
import confirm from "dialogs/confirm";
import prompt from "dialogs/prompt";
import select from "dialogs/select";
import actions from "handlers/quickTools";
import recents from "lib/recents";
import { getColorRange } from "utils/color/regex";
import helpers from "utils/helpers";
import Url from "utils/Url";
import checkFiles from "./checkFiles";
import config from "./config";
import EditorFile from "./editorFile";
import { loadFileBrowser } from "./lazyImports";
import openFile from "./openFile";
import openFolder from "./openFolder";
import run from "./run";
import saveState from "./saveState";
import appSettings from "./settings";
import showFileInfo from "./showFileInfo";

function getTabCloseSelectionOptions() {
	return {
		unsavedWarning:
			strings["unsaved selected tabs warning"] ||
			"Some selected tabs are not saved. Choose what to do.",
		saveLabel: strings["save selected tabs"] || "Save selected tabs",
		closeLabel: strings["close selected tabs"] || "Close selected tabs",
		saveWarning:
			strings["save selected tabs warning"] ||
			"Are you sure you want to save and close the selected tabs?",
		closeWarning:
			strings["close selected tabs warning"] ||
			"Are you sure you want to close the selected tabs? You will lose the unsaved changes and this action cannot be reversed.",
	};
}

function resolveReferenceFile(referenceFile) {
	const { activeFile, getFile } = editorManager;

	if (!referenceFile) return activeFile;
	if (typeof referenceFile === "string") {
		return getFile(referenceFile, "id") || activeFile;
	}
	if (referenceFile?.id) {
		return getFile(referenceFile.id, "id") || null;
	}

	return referenceFile;
}

/**
 * Resolve a file reference strictly by identity, without falling back to the
 * active file.
 *
 * Used by commands that target one specific tab (e.g. the tab a context menu
 * was opened on). If the referenced file no longer exists, these commands must
 * do nothing instead of silently acting on whatever is currently active — a
 * stale menu would otherwise close the wrong tab.
 * @param {string|object} referenceFile
 * @returns {EditorFile|null}
 */
function resolveExactFile(referenceFile) {
	const { getFile } = editorManager;

	if (!referenceFile) return null;
	if (typeof referenceFile === "string") {
		return getFile(referenceFile, "id") || null;
	}
	if (referenceFile?.id) {
		return getFile(referenceFile.id, "id") || null;
	}

	return referenceFile;
}

export function canSaveFile(file = editorManager.activeFile) {
	return (
		file?.type === "editor" &&
		typeof file.save === "function" &&
		typeof file.saveAs === "function"
	);
}

function getTabsRelativeToFile(side, referenceFile) {
	const file = resolveReferenceFile(referenceFile);
	const files = editorManager.getPaneFiles?.(file) || editorManager.files;
	const activeIndex = files.indexOf(file);

	if (activeIndex === -1) return [];

	switch (side) {
		case "left":
			return files.slice(0, activeIndex);
		case "right":
			return files.slice(activeIndex + 1);
		case "others":
			return files.filter((_, index) => index !== activeIndex);
		default:
			return [];
	}
}

async function closeTabs(files, options = {}) {
	const closableFiles = files.filter((file) => file && !file.pinned);
	if (!closableFiles.length) return false;

	const {
		unsavedWarning = strings["unsaved files warning"],
		saveLabel = strings["save all"],
		closeLabel = strings["close all"],
		saveWarning = strings["save all warning"],
		closeWarning = strings["close all warning"],
	} = options;

	let save = false;
	const unsavedFiles = closableFiles.filter((file) => file.isUnsaved).length;
	if (unsavedFiles) {
		const confirmation = await confirm(strings["warning"], unsavedWarning);
		if (!confirmation) return false;

		const option = await select(strings["select"], [
			["save", saveLabel],
			["close", closeLabel],
			["cancel", strings["cancel"]],
		]);
		if (option === "cancel") return false;

		if (option === "save") {
			const doSave = await confirm(strings["warning"], saveWarning);
			if (!doSave) return false;
			save = true;
		} else {
			const doClose = await confirm(strings["warning"], closeWarning);
			if (!doClose) return false;
		}
	}

	for (const file of [...closableFiles]) {
		if (save) {
			await file.save();
		}

		await file.remove(true, { silentPinned: true });
	}

	return true;
}

export default {
	async "run-tests"() {
		const { runAllTests } = await import(
			/* webpackChunkName: "tester" */ "test/tester"
		);
		await runAllTests();
	},
	async "close-all-tabs"() {
		await closeTabs(editorManager.files);
	},
	/**
	 * Close every tab shown in the same tab group (pane tab bar) as the
	 * reference file. In the sidebar layout all tabs belong to one visible
	 * group, so all open files are closed.
	 *
	 * Resolved strictly: if the referenced file is gone (e.g. a stale context
	 * menu), do nothing rather than closing an unrelated group.
	 */
	async "close-tabs-in-group"(referenceFile) {
		const file = referenceFile
			? resolveExactFile(referenceFile)
			: editorManager.activeFile;
		if (!file) return false;

		const { openFileListPos } = appSettings.value;
		const isPaneTabLayout =
			openFileListPos === appSettings.OPEN_FILE_LIST_POS_HEADER ||
			openFileListPos === appSettings.OPEN_FILE_LIST_POS_BOTTOM;
		const files = isPaneTabLayout
			? editorManager.getPaneFiles?.(file) || editorManager.files
			: editorManager.files;
		return closeTabs(files);
	},
	async "close-tabs-to-left"(referenceFile) {
		await closeTabs(
			getTabsRelativeToFile("left", referenceFile),
			getTabCloseSelectionOptions(),
		);
	},
	async "close-tabs-to-right"(referenceFile) {
		await closeTabs(
			getTabsRelativeToFile("right", referenceFile),
			getTabCloseSelectionOptions(),
		);
	},
	async "close-other-tabs"(referenceFile) {
		await closeTabs(
			getTabsRelativeToFile("others", referenceFile),
			getTabCloseSelectionOptions(),
		);
	},
	async "save-all-changes"() {
		const doSave = await confirm(
			strings["warning"],
			strings["save all changes warning"],
		);
		if (!doSave) return;
		editorManager.files.forEach((file) => {
			file.save();
			file.isUnsaved = false;
		});
	},
	"close-current-tab"() {
		editorManager.activeFile?.remove();
	},
	/**
	 * Close the tab of the given file (which may not be the active file).
	 *
	 * Resolved strictly by identity: if an explicit id is provided but that tab
	 * no longer exists (e.g. the menu went stale), this returns false instead of
	 * falling back to the active file and closing the wrong tab.
	 */
	"close-tab"(referenceFile) {
		const file = referenceFile
			? resolveExactFile(referenceFile)
			: editorManager.activeFile;
		if (!file) return false;
		return file.remove();
	},
	"new-pane"() {
		return editorManager.createPane?.();
	},
	"split-pane"() {
		return editorManager.splitPane?.();
	},
	"split-pane-right"() {
		return editorManager.splitPaneRight?.();
	},
	"split-pane-down"() {
		return editorManager.splitPaneDown?.();
	},
	"close-pane"() {
		return editorManager.closeActivePane?.();
	},
	"focus-next-pane"() {
		return editorManager.focusNextPane?.();
	},
	"focus-previous-pane"() {
		return editorManager.focusPreviousPane?.();
	},
	"focus-pane-left"() {
		return editorManager.focusPaneByDirection?.("left");
	},
	"focus-pane-right"() {
		return editorManager.focusPaneByDirection?.("right");
	},
	"focus-pane-up"() {
		return editorManager.focusPaneByDirection?.("up");
	},
	"focus-pane-down"() {
		return editorManager.focusPaneByDirection?.("down");
	},
	"move-tab-to-new-pane"() {
		return editorManager.moveActiveFileToNewPane?.();
	},
	"move-tab-to-new-pane-down"() {
		return editorManager.moveActiveFileToNewPane?.("vertical");
	},
	"toggle-pin-tab"(referenceFile) {
		resolveReferenceFile(referenceFile)?.togglePinned?.();
	},
	console() {
		run(true, "inapp");
	},
	"check-files"() {
		if (!appSettings.value.checkFiles) return;
		checkFiles();
	},
	async "command-palette"() {
		const { default: commandPalette } = await import(
			/* webpackChunkName: "commandPalette" */ "palettes/commandPalette"
		);
		commandPalette();
	},
	"disable-fullscreen"() {
		app.classList.remove("fullscreen-mode");
		this["resize-editor"]();
	},
	"enable-fullscreen"() {
		app.classList.add("fullscreen-mode");
		this["resize-editor"]();
	},
	async encoding() {
		const { default: changeEncoding } = await import(
			/* webpackChunkName: "changeEncoding" */ "palettes/changeEncoding"
		);
		changeEncoding();
	},
	exit() {
		navigator.app.exitApp();
	},
	"edit-with"() {
		const { activeFile } = editorManager;
		if (!activeFile?.uri) return;
		activeFile.editWith?.();
	},
	async "find-file"() {
		const { default: findFile } = await import(
			/* webpackChunkName: "findFile" */ "palettes/findFile"
		);
		findFile();
	},
	async files() {
		const FileBrowser = await loadFileBrowser();
		FileBrowser("both", strings["file browser"])
			.then(FileBrowser.open)
			.catch(FileBrowser.openError);
	},
	find() {
		const editor = window.editorManager?.editor;
		let formattedText = null;
		if (editor) {
			const { from, to } = editor.state.selection.main;
			if (from !== to) {
				const text = editor.state.doc.sliceString(from, to);
				const hasNewlines = /[\r\n]/.test(text);
				const hasBackslashes = text.includes("\\");
				if (hasNewlines || hasBackslashes) {
					const eolSetting = window.editorManager?.activeFile?.eol;
					const newlineChar = eolSetting === "windows" ? "\\r\\n" : "\\n";
					formattedText = text
						.replace(/\\/g, "\\\\")
						.replace(/\r\n|\r|\n/g, newlineChar);
				}
			}
		}
		actions("search");
		if (formattedText !== null) {
			const input = document.querySelector(
				"#footer input, footer input, .search-row input, input[type='search']",
			);
			if (input) {
				input.value = formattedText;
				if (typeof input.oninput === "function") {
					input.oninput();
				} else {
					input.dispatchEvent(new Event("input", { bubbles: true }));
				}
				input.select();
			}
		}
	},
	"file-info"(url) {
		showFileInfo(url);
	},
	async goto() {
		const lastLine = editorManager.editor?.state?.doc?.lines;
		const message = lastLine
			? `${strings["enter line number"]} (1..${lastLine})`
			: strings["enter line number"];
		const res = await prompt(message, "", "number", {
			placeholder: "line.column",
		});

		if (!res) return;
		const [lineStr, colStr] = String(res).split(".");
		editorManager.editor.gotoLine(lineStr, colStr);
	},
	async "new-file"() {
		let defaultName = "untitled";
		const existingNames = new Set(
			(editorManager.files || []).map((f) =>
				(f.filename || f.name || "").trim().toLowerCase(),
			),
		);
		if (existingNames.has("untitled")) {
			let counter = 2;
			while (existingNames.has("untitled-" + counter)) {
				counter++;
			}
			defaultName = "untitled-" + counter;
		}
		let filename = await prompt(
			strings["enter file name"],
			defaultName,
			"filename",
			{
				match: config.FILE_NAME_REGEX,
				required: true,
			},
		);

		filename = helpers.fixFilename(filename);
		if (!filename) return;

		new EditorFile(filename, {
			isUnsaved: false,
		});
	},
	"next-file"() {
		const files =
			editorManager.getPaneFiles?.(editorManager.activeFile) ||
			editorManager.files;
		const len = files.length;
		let fileIndex = files.indexOf(editorManager.activeFile);

		if (!len || fileIndex === -1) return;

		if (fileIndex === len - 1) fileIndex = 0;
		else ++fileIndex;

		files[fileIndex].makeActive();
	},
	"next-file-history"() {
		editorManager.openNextEditorFromHistory?.();
	},
	async open(page) {
		switch (page) {
			case "settings":
				(
					await import(
						/* webpackChunkName: "mainSettings" */ "settings/mainSettings"
					)
				).default();
				break;

			case "help":
				(
					await import(
						/* webpackChunkName: "helpSettings" */ "settings/helpSettings"
					)
				).default();
				break;

			case "problems":
				(
					await import(
						/* webpackChunkName: "problems" */ "pages/problems/problems"
					)
				).default();
				break;

			case "plugins":
				(
					await import(/* webpackChunkName: "plugins" */ "pages/plugins")
				).default();
				break;

			case "file_browser":
				(await loadFileBrowser())();
				break;

			case "about":
				(await import(/* webpackChunkName: "about" */ "pages/about")).default();
				break;

			default:
				return;
		}
		editorManager.editor.contentDOM.blur();
	},
	"open-with"() {
		const { activeFile } = editorManager;
		if (!activeFile?.uri) return;
		activeFile.openWith?.();
	},
	async "open-file"() {
		editorManager.editor.contentDOM.blur();
		const FileBrowser = await loadFileBrowser();
		FileBrowser("file")
			.then(FileBrowser.openFile)
			.catch(FileBrowser.openFileError);
	},
	async "open-folder"() {
		editorManager.editor.contentDOM.blur();
		const FileBrowser = await loadFileBrowser();
		FileBrowser("folder")
			.then(FileBrowser.openFolder)
			.catch(FileBrowser.openFolderError);
	},
	"prev-file"() {
		const files =
			editorManager.getPaneFiles?.(editorManager.activeFile) ||
			editorManager.files;
		const len = files.length;
		let fileIndex = files.indexOf(editorManager.activeFile);

		if (!len || fileIndex === -1) return;

		if (fileIndex === 0) fileIndex = len - 1;
		else --fileIndex;

		files[fileIndex].makeActive();
	},
	"prev-file-history"() {
		editorManager.openPreviousEditorFromHistory?.();
	},
	"read-only"() {
		const file = editorManager.activeFile;
		file.editable = !file.editable;
	},
	recent() {
		recents.select().then((res) => {
			const { type } = res;
			if (helpers.isFile(type)) {
				openFile(res.val, {
					render: true,
				}).catch((err) => {
					helpers.error(err);
				});
			} else if (helpers.isDir(type)) {
				openFolder(res.val.url, res.val.opts);
			} else if (res === "clear") {
				recents.clear();
			}
		});
	},
	replace() {
		this.find();
	},
	"resize-editor"() {
		// TODO : Codemirror
		//editorManager.editor.resize(true);
	},
	async "open-inapp-browser"(url) {
		const { default: browser } = await import(
			/* webpackChunkName: "browserPlugin" */ "plugins/browser"
		);
		browser.open(url);
	},
	run() {
		const { activeFile } = editorManager;
		activeFile?.[
			appSettings.value.useCurrentFileForPreview ? "runFile" : "run"
		]?.();
	},
	"run-file"() {
		editorManager.activeFile?.runFile?.();
	},
	async save(showToast) {
		try {
			const { activeFile } = editorManager;
			if (!canSaveFile(activeFile)) return;
			await activeFile.save();
			if (showToast) {
				toast(strings["file saved"]);
			}
		} catch (error) {
			helpers.error(error);
		}
	},
	async "save-as"(showToast) {
		try {
			const { activeFile } = editorManager;
			if (!canSaveFile(activeFile)) return;
			await activeFile.saveAs();
			if (showToast) {
				toast(strings["file saved"]);
			}
		} catch (error) {
			helpers.error(error);
		}
	},
	"save-state"() {
		saveState();
	},
	share() {
		const { activeFile } = editorManager;
		if (!activeFile?.uri) return;
		activeFile.share?.();
	},
	async "pin-file-shortcut"() {
		const file = editorManager.activeFile;
		if (!file?.uri) {
			toast(strings["save file before home shortcut"]);
			return;
		}

		if (typeof system?.pinFileShortcut !== "function") {
			toast(strings["pin shortcuts not supported"]);
			return;
		}

		const { uri, filename } = file;
		const label = filename;
		const description = filename;

		let id = uri.replace(/[^a-zA-Z0-9]/g, "").toLowerCase();
		if (!id) {
			id = helpers.uuid();
		}
		if (id.length > 40) {
			id = id.slice(-40);
		}
		id = `file-${id}`;

		const shortcut = {
			id,
			label,
			description,
			uri,
		};

		const requestShortcut = new Promise((resolve, reject) => {
			system.pinFileShortcut(
				shortcut,
				() => resolve(true),
				(err) => reject(err),
			);
		});

		try {
			await requestShortcut;
			toast(strings["shortcut request sent"]);
		} catch (error) {
			if (
				typeof error === "string" &&
				error.toLowerCase().includes("not supported")
			) {
				toast(strings["pin shortcuts not supported"]);
				return;
			}
			helpers.error(error);
		}
	},
	async syntax() {
		const { default: changeMode } = await import(
			/* webpackChunkName: "changeMode" */ "palettes/changeMode"
		);
		changeMode();
	},
	async "change-app-theme"() {
		const { default: changeTheme } = await import(
			/* webpackChunkName: "changeTheme" */ "palettes/changeTheme"
		);
		changeTheme("app");
	},
	async "change-editor-theme"() {
		const { default: changeTheme } = await import(
			/* webpackChunkName: "changeTheme" */ "palettes/changeTheme"
		);
		changeTheme("editor");
	},
	"toggle-fullscreen"() {
		app.classList.toggle("fullscreen-mode");
		this["resize-editor"]();
	},
	"toggle-sidebar"() {
		Sidebar.toggle();
	},
	"toggle-menu"() {
		tag.get("[action=toggle-menu]")?.click();
	},
	"toggle-editmenu"() {
		tag.get("[action=toggle-edit-menu")?.click();
	},
	async "insert-color"() {
		const { editor } = editorManager;
		const range = getColorRange();
		let defaultColor = "";

		if (range) {
			try {
				defaultColor = editor.state.doc.sliceString(range.from, range.to);
			} catch (_) {
				defaultColor = "";
			}
		}

		editor.contentDOM.blur();
		const wasFocused = editorManager.activeFile.focused;
		let res;
		try {
			const { default: color } = await import(
				/* webpackChunkName: "colorDialog" */ "dialogs/color"
			);
			res = await color(defaultColor, () => {
				if (wasFocused) {
					focusEditorIfEditable(editor);
				}
			});
		} catch (_) {
			return;
		}

		if (range) {
			editor.dispatch({
				changes: { from: range.from, to: range.to, insert: res },
			});
			return;
		}
		editor.insert(res);
	},
	"word-wrap"() {
		appSettings.update({ textWrap: !appSettings.value.textWrap });
	},
	"line-numbers"() {
		appSettings.update({ linenumbers: !appSettings.value.linenumbers });
	},
	copy() {
		editorManager.editor.execCommand("copy");
	},
	cut() {
		editorManager.editor.execCommand("cut");
	},
	paste() {
		editorManager.editor.execCommand("paste");
	},
	"select-all"() {
		const { editor } = editorManager;
		selectAll(editor);
	},
	"smart-select"() {
		const { editor } = editorManager;
		if (!editor) return;
		const { state } = editor;
		const dispatch = (spec) => {
			editor.dispatch(spec);
			setTimeout(() => {
				if (!editor.state.selection.main.empty) {
					editor.setSelection(true);
					editor.setMenu(true);
				}
				editor.focus();
			}, 100);
		};
		const isLetter = (ch) => /\p{L}/u.test(ch);
		const isAlphaNum = (ch) => /[\p{L}\p{N}]/u.test(ch);
		const isCompoundSep = (ch) => ch === "-" || ch === "." || ch === "_";
		const expandCharRange = (text, offset, predicate) => {
			let start = offset;
			let end = offset;
			while (start > 0 && predicate(text[start - 1])) start--;
			while (end < text.length && predicate(text[end])) end++;
			return start < end ? { from: start, to: end } : null;
		};

		const { from, to } = state.selection.main;
		const doc = state.doc;

		if (from === to) {
			const line = doc.lineAt(from);
			if (line.from === line.to) {
				if (line.number > 1) {
					dispatch({
						selection: {
							anchor: doc.line(line.number - 1).to,
							head: line.to,
						},
					});
				}
				return;
			}
			const offset = from - line.from;
			const range =
				expandCharRange(line.text, offset, isLetter) ||
				expandCharRange(line.text, offset, isAlphaNum);
			if (range) {
				dispatch({
					selection: {
						anchor: line.from + range.from,
						head: line.from + range.to,
					},
				});
			}
			return;
		}

		const fromLine = doc.lineAt(from);
		const endLine = doc.lineAt(to);
		if (fromLine.number === endLine.number) {
			const text = fromLine.text;
			let start = from - fromLine.from;
			let end = to - fromLine.from;
			if (isAlphaNum(text[start])) {
				while (start > 0) {
					if (isAlphaNum(text[start - 1])) {
						start--;
					} else if (
						isCompoundSep(text[start - 1]) &&
						start > 1 &&
						isAlphaNum(text[start - 2])
					) {
						start -= 2;
					} else {
						break;
					}
				}
			}
			if (isAlphaNum(text[end - 1])) {
				while (end < text.length) {
					if (isAlphaNum(text[end])) {
						end++;
					} else if (
						isCompoundSep(text[end]) &&
						end + 1 < text.length &&
						isAlphaNum(text[end + 1])
					) {
						end += 2;
					} else {
						break;
					}
				}
			}
			const compoundFrom = fromLine.from + start;
			const compoundTo = fromLine.from + end;
			if (compoundFrom < from || compoundTo > to) {
				dispatch({
					selection: { anchor: compoundFrom, head: compoundTo },
				});
				return;
			}
		}

		const effectiveEnd =
			to > from + 1 &&
			doc.sliceString(to - 1, to) === "\n" &&
			endLine.length > 0
				? to - 1
				: to;
		const lineEndLine =
			effectiveEnd === to ? endLine : doc.lineAt(effectiveEnd);
		let lineFrom = from;
		if (from !== fromLine.to) {
			lineFrom =
				fromLine.number > 1 ? doc.line(fromLine.number - 1).to : fromLine.from;
		}
		const lineTo = lineEndLine.to;
		if (from !== lineFrom || to !== lineTo) {
			dispatch({
				selection: { anchor: lineFrom, head: lineTo },
			});
			return;
		}

		if (from !== 0 || to !== doc.length) {
			dispatch({
				selection: { anchor: 0, head: doc.length },
			});
		}
	},
	"smart-comment"() {
		const { editor } = editorManager;
		if (!editor) return;
		const { state } = editor;
		if (state.readOnly) return;
		const dispatch = (spec) => {
			editor.dispatch(spec);
			setTimeout(() => {
				if (!editor.state.selection.main.empty) {
					editor.setSelection(true);
					editor.setMenu(true);
				}
				editor.focus();
			}, 100);
		};
		const { from, to } = state.selection.main;
		const doc = state.doc;
		const tokens = state.languageDataAt("commentTokens", from)?.[0];
		const hasLanguageTokens = Boolean(
			tokens?.line || (tokens?.block?.open && tokens?.block?.close),
		);
		const lineToken = hasLanguageTokens ? tokens.line || null : "//";
		const blockTokens = hasLanguageTokens
			? tokens.block?.open && tokens.block?.close
				? tokens.block
				: null
			: { open: "/*", close: "*/" };

		const escapeRegExp = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		const canEscapeClose = Boolean(
			blockTokens && blockTokens.close.length >= 2,
		);
		const closePrefix = canEscapeClose ? blockTokens.close.slice(0, -1) : "";
		const closeLast = canEscapeClose ? blockTokens.close.slice(-1) : "";
		const escapedClose = canEscapeClose ? `${closePrefix} ${closeLast}` : "";
		const escapedLen = escapedClose.length;
		const isEscapedCloseAt = (str, i) =>
			canEscapeClose &&
			i + escapedLen <= str.length &&
			str.startsWith(closePrefix, i) &&
			/\s/.test(str[i + closePrefix.length]) &&
			str.startsWith(closeLast, i + closePrefix.length + 1);
		const escapeBlockClose = (str) => {
			if (!canEscapeClose || !str.includes(blockTokens.close)) {
				return str;
			}
			return str.replaceAll(blockTokens.close, escapedClose);
		};
		const unescapeBlockClose = (str) => {
			if (
				!canEscapeClose ||
				!str.includes(closePrefix) ||
				!str.includes(closeLast)
			) {
				return str;
			}
			const { open, close } = blockTokens;
			let depth = 0;
			let out = "";
			let changed = false;
			for (let i = 0; i < str.length; ) {
				if (str.startsWith(open, i)) {
					depth++;
					out += open;
					i += open.length;
				} else if (isEscapedCloseAt(str, i)) {
					if (depth <= 1) {
						out += close;
						depth = 0;
						changed = true;
					} else {
						out += str.slice(i, i + escapedLen);
						depth--;
					}
					i += escapedLen;
				} else {
					out += str[i];
					i++;
				}
			}
			return changed ? out : str;
		};
		const hasPrematureEscapedClose = (str) => {
			if (
				!canEscapeClose ||
				!str.includes(closePrefix) ||
				!str.includes(closeLast)
			) {
				return false;
			}
			const { open } = blockTokens;
			let depth = 0;
			for (let i = 0; i < str.length; ) {
				if (str.startsWith(open, i)) {
					depth++;
					i += open.length;
				} else if (isEscapedCloseAt(str, i)) {
					if (depth === 0) return true;
					depth--;
					i += escapedLen;
				} else {
					i++;
				}
			}
			return false;
		};

		if (from !== to) {
			const selected = doc.sliceString(from, to);
			if (lineToken && !selected.trim()) {
				const linePrefix = `${lineToken} `;
				dispatch({
					changes: [{ from, to, insert: linePrefix }],
					selection: { anchor: from + linePrefix.length },
					scrollIntoView: true,
				});
				return;
			}

			if (blockTokens) {
				const blockStart = `${blockTokens.open} `;
				const blockEnd = ` ${blockTokens.close}`;
				const escapedBlockEnd = canEscapeClose ? ` ${escapedClose}` : "";
				const startLen = blockStart.length;
				const endLen = blockEnd.length;
				const escapedEndLen = escapedBlockEnd.length;
				const hasBlockBefore =
					from >= startLen &&
					doc.sliceString(from - startLen, from) === blockStart;
				const hasLiteralBlockAfter =
					to + endLen <= doc.length &&
					doc.sliceString(to, to + endLen) === blockEnd;
				const hasEscapedBlockAfter =
					canEscapeClose &&
					to + escapedEndLen <= doc.length &&
					doc.sliceString(to, to + escapedEndLen) === escapedBlockEnd;
				if (
					hasBlockBefore &&
					hasLiteralBlockAfter &&
					!selected.includes(blockTokens.close)
				) {
					const unescaped = unescapeBlockClose(selected);
					if (unescaped === selected) {
						dispatch({
							changes: [
								{ from: from - startLen, to: from, insert: "" },
								{ from: to, to: to + endLen, insert: "" },
							],
							selection: { anchor: from - startLen, head: to - startLen },
							scrollIntoView: true,
						});
					} else {
						dispatch({
							changes: [
								{ from: from - startLen, to: to + endLen, insert: unescaped },
							],
							selection: {
								anchor: from - startLen,
								head: from - startLen + unescaped.length,
							},
							scrollIntoView: true,
						});
					}
					return;
				}
				if (
					hasBlockBefore &&
					hasEscapedBlockAfter &&
					!selected.includes(blockTokens.close) &&
					!hasPrematureEscapedClose(selected)
				) {
					dispatch({
						changes: [
							{ from: from - startLen, to: from, insert: "" },
							{ from: to, to: to + escapedEndLen, insert: "" },
						],
						selection: { anchor: from - startLen, head: to - startLen },
						scrollIntoView: true,
					});
					return;
				}

				const openRe = escapeRegExp(blockTokens.open);
				const closeRe = escapeRegExp(blockTokens.close);
				const wrappedLiteralRe = new RegExp(
					`^([ \\t\\r\\n]*)${openRe}([ \\t]*\\r?\\n|[ \\t]*)([\\s\\S]*?)(?:\\r?\\n[ \\t]*|[ \\t]*)${closeRe}([ \\t]*)$`,
				);
				const wrappedEscapedRe = canEscapeClose
					? new RegExp(
							`^([ \\t\\r\\n]*)${openRe}([ \\t]*\\r?\\n|[ \\t]*)([\\s\\S]*?)(?:\\r?\\n[ \\t]*|[ \\t]*)${escapeRegExp(closePrefix)}\\s${escapeRegExp(closeLast)}([ \\t]*)$`,
						)
					: null;
				const literalMatch = wrappedLiteralRe.exec(selected);
				const escapedMatch =
					!literalMatch && wrappedEscapedRe
						? wrappedEscapedRe.exec(selected)
						: null;
				const wrappedMatch = literalMatch || escapedMatch;
				const isEscapedUnwrap = Boolean(escapedMatch);
				if (
					wrappedMatch &&
					!wrappedMatch[3].includes(blockTokens.close) &&
					(!isEscapedUnwrap || !hasPrematureEscapedClose(wrappedMatch[3]))
				) {
					const [, rawLead, afterOpen, inner, trail] = wrappedMatch;
					const keepLead = afterOpen.includes("\n")
						? rawLead.replace(/[ \t]+$/, "")
						: rawLead;
					const replaceFrom = from + keepLead.length;
					const replaceTo = to - trail.length;
					const resultText = isEscapedUnwrap
						? inner
						: unescapeBlockClose(inner);
					dispatch({
						changes: [{ from: replaceFrom, to: replaceTo, insert: resultText }],
						selection: {
							anchor: replaceFrom,
							head: replaceFrom + resultText.length,
						},
						scrollIntoView: true,
					});
					return;
				}

				const escaped = escapeBlockClose(selected);
				if (escaped === selected) {
					dispatch({
						changes: [
							{ from, to: from, insert: blockStart },
							{ from: to, to, insert: blockEnd },
						],
						selection: { anchor: from + startLen, head: to + startLen },
						scrollIntoView: true,
					});
				} else {
					dispatch({
						changes: [{ from, to, insert: blockStart + escaped + blockEnd }],
						selection: {
							anchor: from + startLen,
							head: from + startLen + escaped.length,
						},
						scrollIntoView: true,
					});
				}
				return;
			}

			if (lineToken) {
				const linePrefix = `${lineToken} `;
				const prefixLen = linePrefix.length;
				const fromLine = doc.lineAt(from);
				const endLine = doc.lineAt(to);
				const startLineNum =
					from === fromLine.to && fromLine.number < endLine.number
						? fromLine.number + 1
						: fromLine.number;
				const endLineNum =
					to === endLine.from && endLine.number > startLineNum
						? endLine.number - 1
						: endLine.number;
				const lines = [];
				for (let num = startLineNum; num <= endLineNum; num++) {
					const line = doc.line(num);
					const firstNonWs = line.text.search(/\S/);
					if (firstNonWs !== -1) {
						lines.push({ line, textStartPos: line.from + firstNonWs });
					}
				}
				if (!lines.length) {
					const line = doc.line(startLineNum);
					lines.push({ line, textStartPos: line.from });
				}
				const allCommented = lines.every(
					({ line, textStartPos }) =>
						line.to >= textStartPos + prefixLen &&
						doc.sliceString(textStartPos, textStartPos + prefixLen) ===
							linePrefix,
				);
				const changes = allCommented
					? lines.map(({ textStartPos }) => ({
							from: textStartPos,
							to: textStartPos + prefixLen,
							insert: "",
						}))
					: lines.map(({ textStartPos }) => ({
							from: textStartPos,
							to: textStartPos,
							insert: linePrefix,
						}));
				let nextFrom = from;
				let nextTo = to;
				for (const change of changes) {
					const delta = change.insert.length - (change.to - change.from);
					if (delta > 0) {
						if (change.from <= from) nextFrom += delta;
						if (change.from < to || change.from <= from) nextTo += delta;
					} else if (delta < 0) {
						if (change.to <= from) nextFrom += delta;
						else if (change.from < from) nextFrom -= from - change.from;
						if (change.to <= to) nextTo += delta;
						else if (change.from < to) nextTo -= to - change.from;
					}
				}
				dispatch({
					changes,
					selection: { anchor: nextFrom, head: nextTo },
					scrollIntoView: true,
				});
			}
			return;
		}

		if (!lineToken && blockTokens) {
			const blockStart = `${blockTokens.open} `;
			const blockEnd = ` ${blockTokens.close}`;
			const escapedBlockEnd = canEscapeClose ? ` ${escapedClose}` : "";
			const startLen = blockStart.length;
			const endLen = blockEnd.length;
			const escapedEndLen = escapedBlockEnd.length;
			const line = doc.lineAt(from);
			const firstNonWs = line.text.search(/\S/);
			if (firstNonWs === -1) {
				const hasBlockBefore =
					from >= startLen &&
					doc.sliceString(from - startLen, from) === blockStart;
				const hasBlockAfter =
					from + endLen <= doc.length &&
					doc.sliceString(from, from + endLen) === blockEnd;
				if (hasBlockBefore && hasBlockAfter) {
					dispatch({
						changes: [{ from: from - startLen, to: from + endLen, insert: "" }],
						selection: { anchor: from - startLen },
						scrollIntoView: true,
					});
					return;
				}
				dispatch({
					changes: [{ from, to: from, insert: blockStart + blockEnd }],
					selection: { anchor: from + startLen },
					scrollIntoView: true,
				});
				return;
			}
			const textStartPos = line.from + firstNonWs;
			const textEndPos = line.to;
			const hasLiteralLineBlock =
				textEndPos - textStartPos >= startLen + endLen &&
				doc.sliceString(textStartPos, textStartPos + startLen) === blockStart &&
				doc.sliceString(textEndPos - endLen, textEndPos) === blockEnd;
			const hasEscapedLineBlock =
				!hasLiteralLineBlock &&
				canEscapeClose &&
				textEndPos - textStartPos >= startLen + escapedEndLen &&
				doc.sliceString(textStartPos, textStartPos + startLen) === blockStart &&
				doc.sliceString(textEndPos - escapedEndLen, textEndPos) ===
					escapedBlockEnd;
			const activeEndLen = hasEscapedLineBlock ? escapedEndLen : endLen;
			const lineInner =
				hasLiteralLineBlock || hasEscapedLineBlock
					? doc.sliceString(textStartPos + startLen, textEndPos - activeEndLen)
					: "";
			if (
				(hasLiteralLineBlock || hasEscapedLineBlock) &&
				!lineInner.includes(blockTokens.close) &&
				(!hasEscapedLineBlock || !hasPrematureEscapedClose(lineInner))
			) {
				const resultText = hasEscapedLineBlock
					? lineInner
					: unescapeBlockClose(lineInner);
				if (resultText === lineInner) {
					dispatch({
						changes: [
							{ from: textStartPos, to: textStartPos + startLen, insert: "" },
							{ from: textEndPos - activeEndLen, to: textEndPos, insert: "" },
						],
						selection: {
							anchor: Math.min(
								textEndPos - startLen - activeEndLen,
								Math.max(textStartPos, from - startLen),
							),
						},
						scrollIntoView: true,
					});
				} else {
					dispatch({
						changes: [
							{ from: textStartPos, to: textEndPos, insert: resultText },
						],
						selection: {
							anchor: Math.min(
								textStartPos + resultText.length,
								Math.max(textStartPos, from - startLen),
							),
						},
						scrollIntoView: true,
					});
				}
			} else {
				const lineText = doc.sliceString(textStartPos, textEndPos);
				const escaped = escapeBlockClose(lineText);
				if (escaped === lineText) {
					dispatch({
						changes: [
							{ from: textStartPos, to: textStartPos, insert: blockStart },
							{ from: textEndPos, to: textEndPos, insert: blockEnd },
						],
						selection: {
							anchor: from >= textStartPos ? from + startLen : from,
						},
						scrollIntoView: true,
					});
				} else {
					dispatch({
						changes: [
							{
								from: textStartPos,
								to: textEndPos,
								insert: blockStart + escaped + blockEnd,
							},
						],
						selection: {
							anchor: Math.min(
								textStartPos + startLen + escaped.length,
								from >= textStartPos ? from + startLen : from,
							),
						},
						scrollIntoView: true,
					});
				}
			}
			return;
		}

		if (!lineToken) return;
		const linePrefix = `${lineToken} `;
		const prefixLen = linePrefix.length;
		const inlinePrefix = ` ${lineToken}`;
		const inlineLen = inlinePrefix.length;
		const isWordChar = (c) => /[\p{L}\p{N}_]/u.test(c);
		const prevChar = from > 0 ? doc.sliceString(from - 1, from) : "";
		const nextChar = from < doc.length ? doc.sliceString(from, from + 1) : "";
		const prevIsWord = prevChar !== "" && isWordChar(prevChar);
		const nextIsWord = nextChar !== "" && isWordChar(nextChar);

		if (prevIsWord && nextIsWord) {
			const line = doc.lineAt(from);
			const firstNonWs = line.text.search(/\S/);
			const textStartPos =
				firstNonWs === -1 ? line.from : line.from + firstNonWs;
			const hasLineAtStart =
				line.to >= textStartPos + prefixLen &&
				doc.sliceString(textStartPos, textStartPos + prefixLen) === linePrefix;
			if (hasLineAtStart) {
				dispatch({
					changes: [
						{ from: textStartPos, to: textStartPos + prefixLen, insert: "" },
					],
					selection: { anchor: Math.max(textStartPos, from - prefixLen) },
					scrollIntoView: true,
				});
			} else {
				dispatch({
					changes: [
						{ from: textStartPos, to: textStartPos, insert: linePrefix },
					],
					selection: { anchor: from + prefixLen },
					scrollIntoView: true,
				});
			}
			return;
		}

		if (
			from >= inlineLen &&
			doc.sliceString(from - inlineLen, from) === inlinePrefix
		) {
			dispatch({
				changes: [{ from: from - inlineLen, to: from, insert: "" }],
				selection: { anchor: from - inlineLen },
				scrollIntoView: true,
			});
			return;
		}
		if (
			from >= prefixLen &&
			doc.sliceString(from - prefixLen, from) === linePrefix
		) {
			dispatch({
				changes: [{ from: from - prefixLen, to: from, insert: "" }],
				selection: { anchor: from - prefixLen },
				scrollIntoView: true,
			});
			return;
		}

		if (prevIsWord && !nextIsWord) {
			dispatch({
				changes: [{ from, to: from, insert: inlinePrefix }],
				selection: { anchor: from + inlineLen },
				scrollIntoView: true,
			});
			return;
		}

		dispatch({
			changes: [{ from, to: from, insert: linePrefix }],
			selection: { anchor: from + prefixLen },
			scrollIntoView: true,
		});
	},
	"cycle-case"() {
		const { editor } = editorManager;
		if (!editor) return;
		const { state } = editor;
		if (state.readOnly) return;
		const dispatch = (spec) => {
			editor.dispatch(spec);
			setTimeout(() => {
				if (!editor.state.selection.main.empty) {
					editor.setSelection(true);
					editor.setMenu(true);
				}
				editor.focus();
			}, 100);
		};
		let { from, to } = state.selection.main;
		const doc = state.doc;
		if (from === to) {
			const range = state.wordAt(from);
			if (!range) return;
			from = range.from;
			to = range.to;
		}
		const text = doc.sliceString(from, to);
		if (!text.trim()) return;
		const lower = text.toLowerCase();
		const upper = text.toUpperCase();
		const getTitle = () =>
			lower.replace(
				/(^|[^\p{L}])(\p{L})/gu,
				(m, prefix, letter) => prefix + letter.toUpperCase(),
			);
		const getSentence = () =>
			lower.replace(
				/(^|[.!?]\s+|[\r\n]+\s*)([¡¿"'([«—]*)(\p{L})/gu,
				(m, prefix, opener, letter) => prefix + opener + letter.toUpperCase(),
			);
		let nextText = lower;
		if (text === lower) {
			nextText = upper;
		} else if (text === upper) {
			const title = getTitle();
			if (title !== upper) {
				nextText = title;
			} else {
				const sentence = getSentence();
				nextText = sentence !== upper ? sentence : lower;
			}
		} else {
			const title = getTitle();
			if (text === title) {
				const sentence = getSentence();
				nextText = sentence !== title ? sentence : lower;
			}
		}
		if (nextText === text) return;
		dispatch({
			changes: [{ from: from, to: to, insert: nextText }],
			selection: {
				anchor: from,
				head: from + nextText.length,
			},
			scrollIntoView: true,
		});
	},
	async rename(file) {
		file = file || editorManager.activeFile;

		if (file.SAFMode === "single") {
			alert(strings.info.toUpperCase(), strings["unable to rename"]);
			return;
		}

		let newname = await prompt(strings.rename, file.filename, "filename", {
			match: config.FILE_NAME_REGEX,
			capitalize: false,
		});

		newname = helpers.fixFilename(newname);
		if (!newname || newname === file.filename) return;

		const { uri } = file;
		if (uri) {
			const fs = fsOperation(uri);
			try {
				let newUri;
				if (uri.startsWith("content://com.termux.documents/tree/")) {
					// Special handling for Termux content files
					const newFilePath = Url.join(Url.dirname(uri), newname);
					const content = await fs.readFile();
					await fsOperation(Url.dirname(uri)).createFile(newname, content);
					await fs.delete();
					newUri = newFilePath;
				} else {
					newUri = await fs.renameTo(newname);
				}
				const stat = await fsOperation(newUri).stat();

				newname = stat.name;
				file.uri = newUri;
				file.filename = newname;

				openFolder.renameItem(uri, newUri, newname);
				toast(strings["file renamed"]);
			} catch (err) {
				helpers.error(err);
			}
		} else {
			file.filename = newname;
		}
	},
	async format(selectIfNull) {
		const { editor } = editorManager;
		const pos = editor.getCursorPosition();

		const didFormat = await acode.format(selectIfNull);
		if (didFormat) {
			// Restore cursor position after formatting (pos.row is now 1-based)
			editor.gotoLine(pos.row, pos.column);
		}
	},
	async eol() {
		if (editorManager.activeFile?.type !== "editor") return;
		const eol = await select(strings["new line mode"], ["unix", "windows"], {
			default: editorManager.activeFile.eol,
		});
		editorManager.activeFile.eol = eol;
	},
	"open-log-file"() {
		openFile(Url.join(DATA_STORAGE, config.LOG_FILE_NAME));
	},
	"copy-device-info"() {
		let webviewInfo = {};
		let appInfo = {};
		const getWebviewInfo = new Promise((resolve, reject) => {
			system.getWebviewInfo(
				(res) => {
					webviewInfo = res;
					resolve();
				},
				(error) => {
					console.error("Error getting WebView info:", error);
					reject(error);
				},
			);
		});
		const getAppInfo = new Promise((resolve, reject) => {
			system.getAppInfo(
				(res) => {
					appInfo = res;
					resolve();
				},
				(error) => {
					console.error("Error getting app info:", error);
					reject(error);
				},
			);
		});

		Promise.all([getWebviewInfo, getAppInfo])
			.then(() => {
				let info = `Device Information:
WebView Info:
		Package Name: ${webviewInfo?.packageName || "N/A"}
		Version: ${webviewInfo?.versionName || "N/A"}

App Info:
		Name: ${appInfo?.label || "N/A"}
		Package Name: ${appInfo?.packageName || "N/A"}
		Version: ${appInfo?.versionName || "N/A"}
		Version Code: ${appInfo?.versionCode || "N/A"}

Device Info:
		Android Version: ${device?.version || "N/A"}
		Manufacturer: ${device?.manufacturer || "N/A"}
		Model: ${device?.model || "N/A"}
		Platform: ${device?.platform || "N/A"}
		Cordova Version: ${device?.cordova || "N/A"}

Screen Info:
		Width: ${screen?.width || "N/A"}
		Height: ${screen?.height || "N/A"}
		Color Depth: ${screen?.colorDepth || "N/A"}

Additional Info:
		Language: ${navigator?.language || "N/A"}
		User Agent: ${navigator?.userAgent || "N/A"}
`;

				// Copy the info to clipboard
				if (cordova.plugins.clipboard) {
					cordova.plugins.clipboard.copy(info);
				}
			})
			.catch((error) => {
				console.error("Error getting device info:", error);
				toast("Failed to get device info");
			});
	},
	async "new-terminal"() {
		try {
			const { TerminalManager } = await import(
				/* webpackChunkName: "terminal" */ "components/terminal"
			);
			await TerminalManager.createServerTerminal();
		} catch (error) {
			console.error("Failed to create terminal:", error);
			window.toast("Failed to create terminal");
		}
	},
	async "running-processes"() {
		const { default: RunningProcesses } = await import(
			"pages/runningProcesses"
		);
		RunningProcesses();
	},
	async welcome() {
		const { default: openWelcomeTab } = await import(
			/* webpackChunkName: "welcome" */ "pages/welcome/welcome"
		);
		openWelcomeTab();
	},
	async "toggle-inspector"() {
		const devTools = (await import("lib/devTools")).default;
		devTools.toggle();
	},
	async "open-inspector"() {
		const devTools = (await import("lib/devTools")).default;
		devTools.show();
	},
	async "lsp-info"() {
		const { showLspInfoDialog } = await import("components/lspInfoDialog");
		showLspInfoDialog();
	},
};
