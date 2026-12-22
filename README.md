# TableVault

View and safely edit tables and users on MySQL, MariaDB and PostgreSQL servers, directly in VS Code.

![TableVault showing a table with a changed cell and a row marked for deletion, not yet executed](images/grid.png)

## Why TableVault

- **Nothing is written by accident.** Changes are only collected. You see every SQL statement first, then confirm.
- **All or nothing.** All statements run in one transaction. Any problem rolls everything back.
- **Other people's work is not overwritten.** A row that changed since it was loaded stops the whole run.
- **Grid instead of SQL editor.** There is deliberately no free-form SQL.
- **Local and private.** TableVault talks to nothing but your database servers.

## Getting started

1. Open **TableVault** in the Activity Bar and choose **Add Connection**.
2. Enter server type, host, port, user and password. Check them with **Test connection**, then **Save and connect**.
3. Expand a database (and a schema on PostgreSQL) and click a table.

Connections start **disconnected** after every start of VS Code. Connect with the plug icon; **Disconnect** also closes the tabs of the connection. Idle network connections are closed after 60 seconds and reopened when needed.

![The connection dialog with server, login and display options](images/connection.png)

## Features

### Edit a table

Double-click a cell (or press Enter or F2), type, and press Enter. Shift+Enter adds a line break, Esc cancels. Add rows, mark rows for deletion or set a cell to NULL, then **Review changes** and **Execute…**.

### Filter and sort

Click a column header to sort. **Filter** adds a filter row; several rows are combined with AND.

| Input | Meaning |
|---|---|
| `text` | column contains "text" (case-insensitive, also for numbers and dates) |
| `=value`, `!=value` | equals / differs |
| `>value`, `<value`, `>=value`, `<=value` | comparison |
| `NULL`, `!NULL` | is (not) NULL |

### Manage users and privileges

Right-click a connection and choose **User Management**: create and delete users, change passwords, grant and revoke privileges.

![User management with the privileges of a user and a queued change](images/users.png)

- **MySQL and MariaDB:** global or per database. These changes cannot run in a transaction; execution stops at the first error and shows what was already executed.
- **PostgreSQL:** per database or per schema, plus role attributes. Granting INSERT also grants USAGE on the schema's sequences. Changes within one database run in one transaction.
- Passwords are masked in the preview and the log. You cannot delete the user you are logged in as or revoke its privileges.

### Change log

**TableVault: Open Change Log** shows every executed change with its undo SQL, one file per month. The files contain changed values **in plain text**; passwords are masked.

### Safety rules

- Rows are addressed only by primary key or a unique NOT NULL key. Views, foreign tables, non-transactional engines (e.g. MyISAM) and tables without such a key are read-only.
- Each statement must match exactly one row, otherwise everything is rolled back.
- Server warnings (MySQL, e.g. truncated values) and a changed table structure abort the run.
- Values are sent as parameters only and read as text, so BIGINT, DECIMAL and dates keep every digit.

## Settings

| Setting | Default | What it does |
|---|---|---|
| `tablevault.pageSize` | `200` | Rows per page. |
| `tablevault.queryTimeoutSeconds` | `30` | Time limit for loading a page (0 = none). |
| `tablevault.changeLog.enabled` | `true` | Writes the change log files. |
| `tablevault.changeLog.retentionMonths` | `12` | Deletes older log files (0 = never). |

## Requirements

- VS Code 1.85 or newer
- A MySQL, MariaDB or PostgreSQL server reachable directly from your machine

TableVault speaks English and German and follows the language of VS Code.

Not included yet: SQL editor, schema editing, export, SSH tunnel and SSL options, editing of binary columns, privileges on single tables or columns, role memberships.

## Privacy

TableVault connects only to the servers you enter. It collects no telemetry. Passwords are kept in VS Code's SecretStorage.

**Connections are not encrypted by TableVault (no SSL/TLS option yet).** Use it only on networks you trust.

## About the name

A vault for your tables: you look inside freely, and nothing changes until you confirm it.

## License

[MIT](LICENSE). Licenses of bundled libraries and icons: [third-party notices](THIRD_PARTY_NOTICES.md).

Want to build it yourself? See `npm ci`, `npm run testdb:up` (needs Docker), `npm test` and `npm run package`. Changes per version are in the [changelog](CHANGELOG.md).
