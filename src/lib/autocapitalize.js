import { registerExternalCommand } from "cm/commandRegistry";
import toast from "components/toast";

const TEXT_FILE_PATTERN = /\.(txt|md)$/i;
const AUTOCAPITALIZE_SYNC_EVENTS = [
	"switch-file",
	"file-loaded",
	"new-file",
	"rename-file",
	"int-open-file-list",
];

let initialized = false;

/**
 * Determines whether smart autocapitalize should be enabled for a file.
 * Enabled for extensionless files and plain text / Markdown files (.txt, .md).
 * @param {object|null|undefined} file
 * @returns {boolean}
 */
function shouldEnableAutocapitalize(file) {
	const fileName = String(file?.filename || file?.name || "").trim();
	if (!fileName) return false;
	return !fileName.includes(".") || TEXT_FILE_PATTERN.test(fileName);
}

/**
 * Applies the autocapitalize attribute to a CodeMirror EditorView contentDOM.
 * @param {object|null|undefined} view
 * @param {boolean} enabled
 */
function applyAutocapitalize(view, enabled) {
	const contentDOM = view?.contentDOM;
	if (!contentDOM) return;
	contentDOM.setAttribute("autocapitalize", enabled ? "on" : "off");
}

/**
 * Synchronizes autocapitalize across all active editor panes (falling back to the primary editor).
 * @param {object} editorManager
 */
function syncAutocapitalize(editorManager) {
	if (!editorManager) return;

	const panes = Array.isArray(editorManager.panes) ? editorManager.panes : [];
	if (panes.length) {
		for (const pane of panes) {
			const view = pane?.editor;
			if (!view?.contentDOM) continue;
			const file = pane.activeFile || editorManager.activeFile;
			applyAutocapitalize(view, shouldEnableAutocapitalize(file));
		}
		return;
	}

	if (editorManager.editor?.contentDOM) {
		applyAutocapitalize(
			editorManager.editor,
			shouldEnableAutocapitalize(editorManager.activeFile),
		);
	}
}

/**
 * Initializes smart autocapitalize synchronization and registers the toggle command.
 * @param {object} editorManager
 */
function initSmartAutocapitalize(editorManager) {
	const sync = () => syncAutocapitalize(editorManager);

	editorManager.on(AUTOCAPITALIZE_SYNC_EVENTS, sync);
	sync();

	registerExternalCommand({
		name: "autocapitalize.toggle",
		description: "Toggle autocapitalize",
		readOnly: true,
		requiresView: true,
		exec(view) {
			const targetView = view || editorManager.editor;
			const contentDOM = targetView?.contentDOM;
			if (!contentDOM) return false;

			const nextValue =
				contentDOM.getAttribute("autocapitalize") === "on" ? "off" : "on";
			contentDOM.setAttribute("autocapitalize", nextValue);
			toast(`Autocapitalize: ${nextValue}`, 1200);
			return true;
		},
	});
}

/**
 * Entrypoint for smart autocapitalize initialized from src/main.js.
 * @param {object} editorManager
 */
export default function initAutocapitalize(editorManager) {
	if (initialized || !editorManager) return;
	initialized = true;

	initSmartAutocapitalize(editorManager);
}
