import type { Database } from "sql.js";
import { mentions, parseCreateTable, tokenize, type Clause, type ParsedTable } from "./parse";
import type { ColumnDraft, ForeignKeyDraft, IndexDraft, TableStructure } from "./types";

export function quoteId(name: string): string {
    return `"${name.replace(/"/g, '""')}"`;
}

export function quoteText(text: string): string {
    return `'${text.replace(/'/g, "''")}'`;
}

export function same(a: string, b: string): boolean {
    return a.toLowerCase() === b.toLowerCase();
}

export function rows(db: Database, sql: string): unknown[][] {
    return db.exec(sql)[0]?.values ?? [];
}

export interface LoadedTable {
    structure: TableStructure;
    /** null si la tabla es de solo lectura. */
    parsed: ParsedTable | null;
}

/** UNIQUE de una sola columna, a nivel de columna o de tabla. */
export function isSingleUnique(c: Clause, column: string): boolean {
    return c.kind === "unique" && c.columns.length === 1 && same(c.columns[0], column);
}

export function loadTable(db: Database, table: string): LoadedTable {
    const master = rows(
        db,
        `SELECT type, name, sql FROM sqlite_master WHERE lower(tbl_name) = lower(${quoteText(table)}) ORDER BY rowid;`,
    ).map(([type, name, sql]) => ({ type: String(type), name: String(name), sql: sql == null ? "" : String(sql) }));
    const main = master.find((m) => m.type === "table");
    if (!main) throw new Error(`La tabla "${table}" no existe`);

    const info = rows(db, `PRAGMA table_xinfo(${quoteId(main.name)});`);
    const structure: TableStructure = {
        name: main.name,
        columns: [],
        autoincrement: false,
        indexes: [],
        foreignKeys: [],
        createSql: main.sql,
        constraints: [],
        triggers: master.filter((m) => m.type === "trigger").map(({ name, sql }) => ({ name, sql })),
        readonlyReason: "",
        signature: JSON.stringify(master),
    };

    let parsed: ParsedTable | null = null;
    try {
        if (/^\s*CREATE\s+VIRTUAL/i.test(main.sql)) throw new Error("es una tabla virtual");
        parsed = parseCreateTable(main.sql);
        if (mentions(tokenize(parsed.suffix), ["WITHOUT"])) throw new Error("es una tabla WITHOUT ROWID");
        readParsed(structure, parsed);
        verify(structure, info);
    } catch (e) {
        parsed = null;
        structure.readonlyReason = e instanceof Error ? e.message : String(e);
        structure.autoincrement = false;
        structure.constraints = [];
        structure.foreignKeys = [];
        structure.columns = info.map((r, i) => ({
            key: `c${i}`,
            name: String(r[1]),
            type: String(r[2] ?? ""),
            notnull: !!r[3],
            default: r[4] == null ? "" : String(r[4]),
            pk: !!r[5],
            unique: false,
            generated: Number(r[6]) > 1,
        }));
    }

    structure.indexes = readIndexes(db, structure, master);
    return { structure, parsed };
}

function readParsed(s: TableStructure, parsed: ParsedTable): void {
    const tablePk = parsed.constraints.find((c) => c.kind === "pk");
    s.columns = parsed.columns.map((c, i): ColumnDraft => {
        const has = (kind: Clause["kind"]) => c.clauses.find((x) => x.kind === kind);
        return {
            key: `c${i}`,
            name: c.name,
            type: c.type,
            notnull: !!has("notnull"),
            default: has("default")?.expr ?? "",
            pk: !!has("pk") || !!tablePk?.columns.some((n) => same(n, c.name)),
            unique: !!has("unique") || parsed.constraints.some((x) => isSingleUnique(x, c.name)),
            generated: !!has("generated"),
        };
    });
    s.autoincrement = [...parsed.constraints, ...parsed.columns.flatMap((c) => c.clauses)].some(
        (c) => c.kind === "pk" && c.autoincrement,
    );

    const fk = (c: Clause, key: string, columns: string[]): ForeignKeyDraft => {
        const ref = c.fk!;
        const local = s.columns.find((x) => same(x.name, columns[0]));
        if (!local) throw new Error(`clave foránea sobre una columna desconocida: ${columns[0]}`);
        return {
            key,
            name: c.name,
            column: local.key,
            refTable: ref.refTable,
            refColumn: ref.refColumns[0] ?? "",
            onDelete: ref.onDelete,
            onUpdate: ref.onUpdate,
            locked: columns.length > 1,
            sql: c.text,
        };
    };
    parsed.columns.forEach((col, i) =>
        col.clauses.forEach((c, j) => {
            if (c.kind === "fk") s.foreignKeys.push(fk(c, `c${i}.${j}`, [col.name]));
            if (c.kind === "check") s.constraints.push(c.text);
        }),
    );
    parsed.constraints.forEach((c, j) => {
        if (c.kind === "fk") s.foreignKeys.push(fk(c, `t.${j}`, c.fk!.columns));
        if (c.kind === "check" || (c.kind === "unique" && c.columns.length > 1)) s.constraints.push(c.text);
    });
}

/** Lo analizado debe coincidir con lo que SQLite dice de la tabla. */
function verify(s: TableStructure, info: unknown[][]): void {
    const ok =
        info.length === s.columns.length &&
        info.every((r, i) => String(r[1]) === s.columns[i].name && !!r[5] === s.columns[i].pk);
    if (!ok) throw new Error("no se pudo interpretar su definición");
}

function readIndexes(
    db: Database,
    s: TableStructure,
    master: { type: string; name: string; sql: string }[],
): IndexDraft[] {
    const list = rows(db, `PRAGMA index_list(${quoteId(s.name)});`);
    return master
        .filter((m) => m.type === "index" && m.sql !== "")
        .map((m): IndexDraft => {
            const meta = list.find((r) => String(r[1]) === m.name);
            const cols = rows(db, `PRAGMA index_xinfo(${quoteId(m.name)});`).filter((r) => !!r[5]);
            const locked =
                !!meta?.[4] ||
                cols.some((r) => Number(r[1]) < 0 || !!r[3]) ||
                mentions(tokenize(m.sql), ["COLLATE"]) !== null;
            return {
                key: `i:${m.name}`,
                name: m.name,
                unique: !!meta?.[2],
                columns: cols.flatMap((r) => s.columns.find((c) => c.name === r[2])?.key ?? []),
                locked,
                sql: m.sql,
            };
        });
}

/** Otras tablas con una clave foránea hacia esta. */
export function referencedBy(db: Database, table: string): string[] {
    return rows(db, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\';")
        .map((r) => String(r[0]))
        .filter(
            (name) =>
                !same(name, table) &&
                rows(db, `PRAGMA foreign_key_list(${quoteId(name)});`).some((r) => same(String(r[2]), table)),
        );
}

/** Vistas y triggers de otras tablas que nombran a esta. */
export function dependents(db: Database, table: string): string[] {
    return rows(
        db,
        `SELECT name, sql FROM sqlite_master WHERE type IN ('view', 'trigger') AND lower(tbl_name) <> lower(${quoteText(table)});`,
    )
        .filter((r) => mentions(tokenize(String(r[1])), [table]) !== null)
        .map((r) => String(r[0]));
}
