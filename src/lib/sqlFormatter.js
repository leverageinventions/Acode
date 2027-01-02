import { getDocText } from "cm/editorUtils";
import toast from "components/toast";
import appSettings from "lib/settings";
import {
	bigquery,
	formatDialect,
	mariadb,
	mysql,
	plsql,
	postgresql,
	sql,
	sqlite,
	transactsql,
} from "sql-formatter";

const MODE_TO_DIALECT = {
	bigquery,
	"mariadb-sql": mariadb,
	"ms-sql": transactsql,
	mysql,
	plsql,
	postgresql,
	sql,
	sqlite,
};

export async function formatActiveFileWithSqlFormatter() {
	const file = editorManager?.activeFile;
	const editor = editorManager?.editor;
	if (!file || file.type !== "editor" || !editor || editor.state.readOnly) {
		return false;
	}

	const modeName = (file.currentMode || "sql").toLowerCase();
	const dialect = MODE_TO_DIALECT[modeName] || sql;
	const doc = editor.state.doc;
	const source = getDocText(doc);

	try {
		const tabWidth =
			typeof appSettings?.value?.tabSize === "number"
				? appSettings.value.tabSize
				: 2;

		let formatted = formatDialect(source, {
			dialect,
			useTabs: !appSettings?.value?.softTab,
			tabWidth,
			expressionWidth: 80,
			keywordCase: "upper",
			dataTypeCase: "preserve",
			functionCase: "preserve",
			identifierCase: "preserve",
		}).replace(/\r\n?/g, "\n");

		if (formatted.length > 0 && !formatted.endsWith("\n")) {
			formatted += "\n";
		}

		if (formatted === source) return true;
		if (editorManager?.activeFile !== file || editor.state.doc !== doc) {
			return false;
		}

		editor.dispatch({
			changes: {
				from: 0,
				to: doc.length,
				insert: formatted,
			},
		});
		return true;
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		toast(message);
		return false;
	}
}
