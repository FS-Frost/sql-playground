import type { Database } from "sql.js";
import { isConstraintKeyword, mentions, tokenize, type Clause, type ParsedTable } from "./parse";
import { isSingleUnique, loadTable, quoteId, quoteText, rows, same, type LoadedTable } from "./read";
import type { ColumnDraft, ForeignKeyDraft, IndexDraft, TableDraft, TableStructure } from "./types";

const FK_ACTIONS = ["NO ACTION", "RESTRICT", "SET NULL", "SET DEFAULT", "CASCADE"];
const LITERAL_WORDS = ["NULL", "TRUE", "FALSE", "CURRENT_TIME", "CURRENT_DATE", "CURRENT_TIMESTAMP"];

/**
 * Lo que escribe el usuario → expresión válida para DEFAULT. Los literales quedan
 * igual, las llamadas a función van entre paréntesis y el texto suelto, entre comillas.
 */
export function defaultExpr(input: string): string {
    const text = input.trim();
    if (!text) return "";
    let tokens;
    try {
        tokens = tokenize(text);
    } catch {
        return quoteText(text);
    }
    const [first, second] = tokens;
    const whole = first && first.start === 0 && tokens[tokens.length - 1].end === text.length;
    if (whole && tokens.length === 1) {
        if (first.kind === "num" || first.kind === "str") return text;
        if (first.kind === "word" && LITERAL_WORDS.includes(first.value.toUpperCase())) return text;
    }
    if (whole && tokens.length === 2 && /^[+-]$/.test(first.value) && second.kind === "num") return text;

    let depth = 0;
    let groups = 0;
    let closedEarly = false;
    for (const [i, t] of tokens.entries()) {
        if (t.kind !== "punct") continue;
        if (t.value === ";") return quoteText(text);
        if (t.value === "(") {
            depth++;
            groups++;
        } else if (t.value === ")" && --depth <= 0) {
            if (depth < 0) return quoteText(text);
            if (i < tokens.length - 1) closedEarly = true;
        }
    }
    if (!whole || groups === 0 || depth !== 0) return quoteText(text);
    return first.value === "(" && first.kind === "punct" && !closedEarly ? text : `(${text})`;
}

function checkType(col: ColumnDraft): void {
    const type = col.type.trim();
    const ok = type === "" || /^[\p{L}_][\p{L}\p{N}_ ]*(\(\s*[+-]?\d+\s*(,\s*[+-]?\d+\s*)?\))?$/u.test(type);
    if (!ok || type.split(/[\s(]+/).some(isConstraintKeyword)) {
        throw new Error(`El tipo "${type}" de la columna "${col.name}" no es válido`);
    }
}

function duplicate(names: string[]): string | null {
    const seen = new Set<string>();
    for (const n of names) {
        if (seen.has(n.toLowerCase())) return n;
        seen.add(n.toLowerCase());
    }
    return null;
}

export function validate(draft: TableDraft, original: TableStructure | null): void {
    if (!draft.name.trim()) throw new Error("La tabla necesita un nombre");
    if (draft.columns.length === 0) throw new Error("La tabla necesita al menos una columna");
    if (draft.columns.some((c) => !c.name.trim())) throw new Error("Hay una columna sin nombre");
    const dup = duplicate(draft.columns.map((c) => c.name.trim()));
    if (dup) throw new Error(`La columna "${dup}" está repetida`);

    const byKey = new Map(draft.columns.map((c) => [c.key, c]));
    const removedName = (key: string) => original?.columns.find((c) => c.key === key)?.name ?? key;

    for (const c of draft.columns) {
        if (original?.columns.find((o) => o.key === c.key)?.type !== c.type) checkType(c);
    }
    if (original && !original.columns.some((c) => !c.generated && byKey.has(c.key))) {
        throw new Error("Debe quedar al menos una columna original; si no, se perderían las filas");
    }
    if (draft.autoincrement) {
        const pk = draft.columns.filter((c) => c.pk);
        if (pk.length !== 1 || pk[0].type.trim().toUpperCase() !== "INTEGER") {
            throw new Error("El autoincremento requiere una única clave primaria de tipo INTEGER");
        }
    }
    for (const ix of draft.indexes) {
        const label = ix.name.trim() || "sin nombre";
        if (!ix.locked && ix.columns.length === 0) throw new Error(`El índice "${label}" no tiene columnas`);
        const missing = ix.columns.find((k) => !byKey.has(k));
        if (missing) throw new Error(`El índice "${label}" usa la columna eliminada "${removedName(missing)}"`);
    }
    for (const fk of draft.foreignKeys) {
        if (!fk.column) throw new Error("Hay una clave foránea sin columna local");
        if (!byKey.has(fk.column)) {
            throw new Error(`Una clave foránea usa la columna eliminada "${removedName(fk.column)}"`);
        }
        if (!fk.refTable) throw new Error("Hay una clave foránea sin tabla de referencia");
        if (!FK_ACTIONS.includes(fk.onDelete) || !FK_ACTIONS.includes(fk.onUpdate)) {
            throw new Error("Acción de clave foránea no válida");
        }
    }
}

function fkSql(fk: ForeignKeyDraft, column: string | null, tail = ""): string {
    return [
        fk.name.trim() && `CONSTRAINT ${quoteId(fk.name.trim())}`,
        column !== null && `FOREIGN KEY (${quoteId(column)})`,
        `REFERENCES ${quoteId(fk.refTable)}${fk.refColumn ? ` (${quoteId(fk.refColumn)})` : ""}`,
        fk.onDelete !== "NO ACTION" && `ON DELETE ${fk.onDelete}`,
        fk.onUpdate !== "NO ACTION" && `ON UPDATE ${fk.onUpdate}`,
        tail,
    ]
        .filter(Boolean)
        .join(" ");
}

function fkChanged(a: ForeignKeyDraft, b: ForeignKeyDraft): boolean {
    return (
        a.name !== b.name.trim() ||
        a.column !== b.column ||
        !same(a.refTable, b.refTable) ||
        !same(a.refColumn, b.refColumn) ||
        a.onDelete !== b.onDelete ||
        a.onUpdate !== b.onUpdate
    );
}

/** Default final de una columna; si no se tocó, conserva el texto original. */
const finalDefault = (before: ColumnDraft, after: ColumnDraft) =>
    after.default === before.default ? before.default : defaultExpr(after.default);

const columnChanged = (a: ColumnDraft, b: ColumnDraft) =>
    a.type !== b.type.trim() || a.notnull !== b.notnull || a.default !== finalDefault(a, b) || a.unique !== b.unique;

function pkChanged(a: TableDraft, b: TableDraft): boolean {
    const keys = (d: TableDraft) =>
        d.columns
            .filter((c) => c.pk)
            .map((c) => c.key)
            .join();
    return keys(a) !== keys(b) || a.autoincrement !== b.autoincrement;
}

function newColumnSql(c: ColumnDraft, extra: string[] = []): string {
    const def = defaultExpr(c.default);
    return [
        quoteId(c.name.trim()),
        c.type.trim(),
        ...extra,
        c.notnull && "NOT NULL",
        c.unique && "UNIQUE",
        def && `DEFAULT ${def}`,
    ]
        .filter(Boolean)
        .join(" ");
}

/** CREATE TABLE del borrador; reutiliza el texto original de todo lo que no cambió. */
function createSql(name: string, draft: TableDraft, current: LoadedTable | null): string {
    const parsed: ParsedTable | null = current?.parsed ?? null;
    const base = current?.structure;
    const newPk = !base || pkChanged(base, draft);
    const pkCols = draft.columns.filter((c) => c.pk);
    const inlinePk = newPk && pkCols.length === 1;
    const pkSql = `PRIMARY KEY${draft.autoincrement ? " AUTOINCREMENT" : ""}`;
    const fkByKey = new Map(draft.foreignKeys.map((f) => [f.key, f]));
    const written = new Set<string>();

    /** Texto de una FK existente, o null si se eliminó o hay que moverla. */
    const existingFk = (key: string, clause: Clause): string | null => {
        const before = base!.foreignKeys.find((f) => f.key === key)!;
        const after = fkByKey.get(key);
        if (!after) return null;
        if (before.locked || !fkChanged(before, after)) {
            written.add(key);
            return clause.text;
        }
        const inline = !key.startsWith("t.");
        if (inline && before.column !== after.column) return null;
        written.add(key);
        const col = draft.columns.find((c) => c.key === after.column)!;
        return fkSql(after, inline ? null : col.name.trim(), clause.fk!.tail);
    };

    const defs = draft.columns.map((col) => {
        const i = base ? base.columns.findIndex((c) => c.key === col.key) : -1;
        const ownPk = inlinePk && col.pk ? [pkSql] : [];
        if (i < 0) return newColumnSql(col, ownPk);

        const before = base!.columns[i];
        const source = parsed!.columns[i];
        const type = col.type.trim();
        const def = finalDefault(before, col);
        const parts: string[] = [];
        for (const [j, c] of source.clauses.entries()) {
            if (c.kind === "pk" && newPk) continue;
            if (c.kind === "notnull" && !col.notnull) continue;
            if (c.kind === "null" && col.notnull) continue;
            if (c.kind === "unique" && !col.unique) continue;
            if (c.kind === "default" && def !== before.default) {
                if (def) parts.push(`DEFAULT ${def}`);
                continue;
            }
            if (c.kind === "fk") {
                const text = existingFk(`c${i}.${j}`, c);
                if (text) parts.push(text);
                continue;
            }
            parts.push(c.text);
        }
        parts.unshift(...ownPk);
        if (col.notnull && !before.notnull) parts.push("NOT NULL");
        if (col.unique && !before.unique) parts.push("UNIQUE");
        if (def && !before.default) parts.push(`DEFAULT ${def}`);

        const untouched =
            type === source.type &&
            parts.length === source.clauses.length &&
            parts.every((p, k) => p === source.clauses[k].text);
        return untouched ? source.text : [quoteId(source.name), type, ...parts].filter(Boolean).join(" ");
    });

    if (newPk && pkCols.length > 1) {
        defs.push(`PRIMARY KEY (${pkCols.map((c) => quoteId(c.name.trim())).join(", ")})`);
    }
    for (const [j, c] of (parsed?.constraints ?? []).entries()) {
        if (c.kind === "pk" && newPk) continue;
        if (c.kind === "unique" && c.columns.length === 1) {
            const col = base!.columns.find((x) => isSingleUnique(c, x.name));
            if (!draft.columns.find((x) => x.key === col?.key)?.unique) continue;
        }
        if (c.kind === "fk") {
            const text = existingFk(`t.${j}`, c);
            if (text) defs.push(text);
            continue;
        }
        defs.push(c.text);
    }
    for (const fk of draft.foreignKeys) {
        if (written.has(fk.key)) continue;
        const col = draft.columns.find((c) => c.key === fk.column)!;
        defs.push(fkSql(fk, col.name.trim()));
    }
    const suffix = parsed?.suffix ? ` ${parsed.suffix}` : "";
    return `CREATE TABLE ${quoteId(name)} (\n    ${defs.join(",\n    ")}\n)${suffix};`;
}

function indexSql(ix: IndexDraft, draft: TableDraft, table: string): string {
    const cols = ix.columns.map((k) => draft.columns.find((c) => c.key === k)!.name.trim());
    const name = ix.name.trim() || `ix_${draft.name.trim()}_${cols.join("_")}`;
    return `CREATE ${ix.unique ? "UNIQUE " : ""}INDEX ${quoteId(name)} ON ${quoteId(table)} (${cols.map(quoteId).join(", ")});`;
}

const indexChanged = (a: IndexDraft, b: IndexDraft) =>
    !a.locked && (a.name !== b.name.trim() || a.unique !== b.unique || a.columns.join() !== b.columns.join());

const withSemicolon = (sql: string) => `${sql.trim().replace(/;$/, "")};`;

export function generateCreate(draft: TableDraft): string[] {
    validate(draft, null);
    const name = draft.name.trim();
    return [createSql(name, draft, null), ...draft.indexes.map((ix) => indexSql(ix, draft, name))];
}

/** Renombres de columnas, usando nombres temporales si el destino está ocupado. */
function renameColumns(original: TableStructure, draft: TableDraft): string[] {
    const t = quoteId(original.name);
    const out: string[] = [];
    const now = new Map(original.columns.map((c) => [c.key, c.name]));
    const taken = (name: string) =>
        [...now.values(), ...draft.columns.map((c) => c.name.trim())].some((n) => same(n, name));
    const rename = (key: string, to: string) => {
        out.push(`ALTER TABLE ${t} RENAME COLUMN ${quoteId(now.get(key)!)} TO ${quoteId(to)};`);
        now.set(key, to);
    };
    const pending = draft.columns.filter((c) => now.has(c.key) && now.get(c.key) !== c.name.trim());
    for (const c of pending) {
        const occupant = [...now].find(([key, name]) => key !== c.key && same(name, c.name.trim()));
        if (!occupant) continue;
        let n = 1;
        while (taken(`_tmp_${n}`)) n++;
        rename(occupant[0], `_tmp_${n}`);
    }
    for (const c of pending) if (now.get(c.key) !== c.name.trim()) rename(c.key, c.name.trim());
    return out;
}

/**
 * SQL para llevar la tabla del original al borrador. Ejecuta los renombres sobre `db`
 * para leer cómo SQLite reescribe el resto: hay que llamarla dentro de una
 * transacción que después se revierta.
 */
export function generateAlter(db: Database, original: TableStructure, draft: TableDraft): string[] {
    validate(draft, original);
    const out = renameColumns(original, draft);
    for (const sql of out) db.exec(sql);

    // Los renombres no cambian el orden, así que las keys siguen siendo las mismas.
    const current = loadTable(db, original.name);
    const cur = current.structure;
    if (!current.parsed) throw new Error(`La tabla es de solo lectura: ${cur.readonlyReason}`);

    // Las FK hacia la propia tabla siguen el renombre de la columna referenciada.
    const foreignKeys = draft.foreignKeys.map((fk) => {
        const ref = same(fk.refTable, original.name) && original.columns.find((c) => same(c.name, fk.refColumn));
        const now = ref && draft.columns.find((c) => c.key === ref.key);
        return now ? { ...fk, refColumn: now.name.trim() } : fk;
    });
    const target: TableDraft = { ...draft, foreignKeys };

    const t = quoteId(cur.name);
    const kept = new Set(target.columns.map((c) => c.key));
    const dropped = cur.columns.filter((c) => !kept.has(c.key));
    const added = target.columns.filter((c) => !cur.columns.some((o) => o.key === c.key));
    const droppedNames = dropped.map((c) => c.name);
    // Un renombre pudo dejar la columna eliminada con un nombre temporal.
    const label = (name: string) => {
        const key = cur.columns.find((c) => same(c.name, name))?.key;
        return original.columns.find((c) => c.key === key)?.name ?? name;
    };

    // Con comillas dobles, SQLite trataría una columna inexistente como texto sin avisar.
    const { columns, constraints } = current.parsed;
    const conserved = [
        ...columns.filter((_, i) => kept.has(cur.columns[i].key)).flatMap((c) => c.clauses),
        ...constraints,
    ].filter((c) => c.kind === "check" || c.kind === "generated" || (c.kind === "unique" && c.columns.length > 1));
    for (const c of conserved) {
        const used = mentions(c.tokens, droppedNames);
        if (used) throw new Error(`No se puede eliminar "${label(used)}": la usa ${c.text}`);
    }
    for (const [j, c] of constraints.entries()) {
        // Las FK simples ya las revisó validate().
        if (!c.fk || !target.foreignKeys.some((f) => f.locked && f.key === `t.${j}`)) continue;
        const used = c.fk.columns.find((n) => droppedNames.some((d) => same(d, n)));
        if (used) throw new Error(`No se puede eliminar "${label(used)}": la usa ${c.text}`);
    }
    for (const ix of cur.indexes) {
        const used = ix.locked && target.indexes.some((x) => x.key === ix.key) && mentions(tokenize(ix.sql), droppedNames);
        if (used) throw new Error(`No se puede eliminar "${label(used)}": la usa el índice "${ix.name}"`);
    }
    if (dropped.length > 0) {
        for (const [name, sql] of rows(db, "SELECT name, sql FROM sqlite_master WHERE type IN ('view', 'trigger');")) {
            const tokens = tokenize(String(sql));
            const quoted = tokens.filter((x) => x.kind === "id");
            const used = mentions(tokens, [cur.name]) && mentions(quoted, droppedNames);
            if (used) throw new Error(`No se puede eliminar "${label(used)}": la usa "${name}"`);
        }
    }

    const fksChanged =
        cur.foreignKeys.length !== target.foreignKeys.length ||
        cur.foreignKeys.some((a) => {
            const b = target.foreignKeys.find((f) => f.key === a.key);
            return !b || fkChanged(a, b);
        });
    const needsRebuild =
        fksChanged ||
        pkChanged(cur, target) ||
        cur.columns.some((a) => {
            const b = target.columns.find((c) => c.key === a.key);
            return b && columnChanged(a, b);
        }) ||
        dropped.some((c) => c.pk || c.unique) ||
        added.some((c) => {
            const def = defaultExpr(c.default).toUpperCase();
            return (
                c.pk ||
                c.unique ||
                def.startsWith("(") ||
                def.startsWith("CURRENT_") ||
                (c.notnull && (def === "" || def === "NULL")) ||
                dropped.some((d) => same(d.name, c.name.trim()))
            );
        });

    const createIndexes = (all: boolean) =>
        target.indexes.flatMap((ix) => {
            const before = cur.indexes.find((x) => x.key === ix.key);
            if (before && !indexChanged(before, ix)) return all ? [withSemicolon(before.sql)] : [];
            return [indexSql(ix, target, cur.name)];
        });

    if (needsRebuild) {
        let temp = `_nueva_${cur.name}`;
        const exists = (name: string) =>
            rows(db, `SELECT 1 FROM sqlite_master WHERE lower(name) = lower(${quoteText(name)});`).length > 0;
        while (exists(temp)) temp = `_${temp}`;
        const cols = target.columns
            .filter((c) => !c.generated && cur.columns.some((o) => o.key === c.key))
            .map((c) => quoteId(c.name.trim()))
            .join(", ");
        out.push(
            "PRAGMA legacy_alter_table = ON;",
            createSql(temp, target, current),
            `INSERT INTO ${quoteId(temp)} (${cols})\nSELECT ${cols} FROM ${t} ORDER BY rowid;`,
        );
        if (cur.autoincrement && target.autoincrement) {
            // Que los id de filas ya eliminadas no se reutilicen.
            out.push(
                `DELETE FROM sqlite_sequence WHERE name = ${quoteText(temp)};`,
                `INSERT INTO sqlite_sequence (name, seq)\nSELECT ${quoteText(temp)}, seq FROM sqlite_sequence WHERE name = ${quoteText(cur.name)};`,
            );
        }
        out.push(
            `DROP TABLE ${t};`,
            `ALTER TABLE ${quoteId(temp)} RENAME TO ${t};`,
            "PRAGMA legacy_alter_table = OFF;",
            ...createIndexes(true),
            ...cur.triggers.map((tr) => withSemicolon(tr.sql)),
        );
    } else {
        for (const ix of cur.indexes) {
            const after = target.indexes.find((x) => x.key === ix.key);
            if (!after || indexChanged(ix, after)) out.push(`DROP INDEX ${quoteId(ix.name)};`);
        }
        for (const c of added) out.push(`ALTER TABLE ${t} ADD COLUMN ${newColumnSql(c)};`);
        for (const c of dropped) out.push(`ALTER TABLE ${t} DROP COLUMN ${quoteId(c.name)};`);
        out.push(...createIndexes(false));
    }

    const name = draft.name.trim();
    if (name !== cur.name) {
        if (same(name, cur.name)) {
            // SQLite rechaza un renombre que solo cambia mayúsculas.
            out.push(`ALTER TABLE ${t} RENAME TO ${quoteId(`_tmp_${name}`)};`);
            out.push(`ALTER TABLE ${quoteId(`_tmp_${name}`)} RENAME TO ${quoteId(name)};`);
        } else out.push(`ALTER TABLE ${t} RENAME TO ${quoteId(name)};`);
    }
    return out;
}
