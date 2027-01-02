const SQL_FORMATTER_ID = "sql-formatter";
const SQL_FORMATTER_NAME = "SQL Formatter";

const SUPPORTED_EXTENSIONS = [
	"sql",
	"pls",
	"plsql",
	"mysql",
	"mariadb-sql",
	"postgresql",
	"sqlite",
	"ms-sql",
	"bigquery",
];

export function registerSqlFormatter() {
	if (!window?.acode) return;
	const alreadyRegistered = acode.formatters.some(
		({ id }) => id === SQL_FORMATTER_ID,
	);
	if (alreadyRegistered) return;

	acode.registerFormatter(
		SQL_FORMATTER_ID,
		SUPPORTED_EXTENSIONS,
		async () => {
			const targetFile = editorManager?.activeFile;
			if (!targetFile) return false;
			const { formatActiveFileWithSqlFormatter } = await import(
				/* webpackChunkName: "sqlFormatter" */ "lib/sqlFormatter"
			);
			if (editorManager?.activeFile !== targetFile) return false;
			return formatActiveFileWithSqlFormatter();
		},
		SQL_FORMATTER_NAME,
	);
}
