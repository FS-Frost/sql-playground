import type { Database } from "sql.js";
import { generateAlter, generateCreate } from "./generate";
import { loadTable, quoteId, referencedBy, rows, same } from "./read";
import type { StructurePlan, TableDraft, TableStructure } from "./types";

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

function pragma(db: Database, name: string): number {
    return Number(rows(db, `PRAGMA ${name};`)[0]?.[0] ?? 0);
}

/**
 * Ejecuta `fn` en una transacción con las claves foráneas desactivadas (hay que
 * hacerlo antes del BEGIN) y deja los PRAGMA como estaban.
 */
function transaction<T>(db: Database, commit: boolean, fn: () => T): T {
    const fk = pragma(db, "foreign_keys");
    const legacy = pragma(db, "legacy_alter_table");
    try {
        db.exec("BEGIN;");
    } catch {
        throw new Error("Hay una transacción abierta. Ejecuta COMMIT o ROLLBACK antes de cambiar la estructura.");
    }
    db.exec("ROLLBACK;");

    db.exec("PRAGMA foreign_keys = OFF; PRAGMA legacy_alter_table = OFF; BEGIN;");
    let done = false;
    try {
        const result = fn();
        if (commit) {
            db.exec("COMMIT;");
            done = true;
        }
        return result;
    } finally {
        if (!done) {
            try {
                db.exec("ROLLBACK;");
            } catch {
                // SQLite ya revirtió por su cuenta.
            }
        }
        db.exec(`PRAGMA legacy_alter_table = ${legacy}; PRAGMA foreign_keys = ${fk};`);
    }
}

/** Referencias rotas por par de tablas. */
function brokenReferences(db: Database): { counts: Map<string, number>; error: string } {
    const counts = new Map<string, number>();
    try {
        for (const [table, , parent] of rows(db, "PRAGMA foreign_key_check;")) {
            const key = `${table} → ${parent}`;
            counts.set(key, (counts.get(key) ?? 0) + 1);
        }
        return { counts, error: "" };
    } catch (e) {
        return { counts, error: message(e) };
    }
}

/** Un renombre hace que SQLite revise todas las vistas y triggers; se revierte. */
function schemaError(db: Database): string {
    db.exec("SAVEPOINT revision;");
    try {
        db.exec('CREATE TABLE "_revision" (a); ALTER TABLE "_revision" RENAME TO "_revision2";');
        return "";
    } catch (e) {
        return message(e);
    } finally {
        db.exec("ROLLBACK TO revision; RELEASE revision;");
    }
}

function execute(db: Database, statements: string[]): void {
    const refsBefore = brokenReferences(db);
    const schemaBefore = schemaError(db);
    for (const sql of statements) {
        try {
            db.exec(sql);
        } catch (e) {
            // Sin el prefijo de la tabla temporal, que el usuario no conoce.
            throw new Error(`SQLite rechazó el cambio: ${message(e).replace(/_+nueva_/g, "")}`);
        }
    }
    const refs = brokenReferences(db);
    if (refs.error && refs.error !== refsBefore.error) {
        throw new Error(`El cambio deja una clave foránea inválida: ${refs.error}`);
    }
    for (const [pair, count] of refs.counts) {
        const before = refsBefore.counts.get(pair) ?? 0;
        if (!refsBefore.error && count > before) {
            throw new Error(`El cambio deja ${count - before} fila(s) con referencias rotas (${pair})`);
        }
    }
    const schema = schemaError(db);
    if (schema && !schemaBefore) throw new Error(`El cambio rompe una vista o un trigger: ${schema}`);
}

function checkFresh(db: Database, original: TableStructure): void {
    let signature = "";
    try {
        signature = loadTable(db, original.name).structure.signature;
    } catch {
        // Ya no existe.
    }
    if (signature !== original.signature) {
        throw new Error("La tabla cambió desde que la abriste. Descarta los cambios para recargarla.");
    }
}

function toPlan(db: Database, statements: string[]): StructurePlan {
    if (statements.length < 2) return { statements, script: statements.join("") };
    const lines = ["BEGIN;", ...statements, "COMMIT;"];
    if (pragma(db, "foreign_keys")) {
        lines.unshift("PRAGMA foreign_keys = OFF;");
        lines.push("PRAGMA foreign_keys = ON;");
    }
    return { statements, script: lines.join("\n\n") };
}

/** SQLite acepta claves foráneas hacia tablas que no existen; aquí es un error. */
function checkRefTables(db: Database, original: TableStructure | null, draft: TableDraft): void {
    const tables = rows(db, "SELECT name FROM sqlite_master WHERE type = 'table';").map((r) => String(r[0]));
    tables.push(original?.name ?? draft.name.trim());
    for (const fk of draft.foreignKeys) {
        const before = original?.foreignKeys.find((f) => f.key === fk.key);
        if (before?.refTable === fk.refTable || tables.some((t) => same(t, fk.refTable))) continue;
        throw new Error(`La tabla de referencia "${fk.refTable}" no existe`);
    }
}

/** Genera el SQL y lo prueba completo sin dejar cambios. Lanza si no se podría aplicar. */
export function previewStructure(db: Database, original: TableStructure | null, draft: TableDraft): StructurePlan {
    let statements: string[];
    if (original) {
        if (original.readonlyReason) throw new Error(`La tabla es de solo lectura: ${original.readonlyReason}`);
        checkFresh(db, original);
        statements = transaction(db, false, () => generateAlter(db, original, draft));
    } else statements = generateCreate(draft);
    checkRefTables(db, original, draft);
    transaction(db, false, () => execute(db, statements));
    return toPlan(db, statements);
}

/** Aplica un plan ya previsualizado: todo o nada. */
export function applyStructure(db: Database, original: TableStructure | null, plan: StructurePlan): void {
    if (original) checkFresh(db, original);
    transaction(db, true, () => execute(db, plan.statements));
}

export function previewDrop(db: Database, table: string): StructurePlan {
    const refs = referencedBy(db, table);
    if (refs.length > 0) throw new Error(`No se puede eliminar "${table}": la referencian ${refs.join(", ")}`);
    return toPlan(db, [`DROP TABLE ${quoteId(table)};`]);
}

export function dropTable(db: Database, table: string): StructurePlan {
    const plan = previewDrop(db, table);
    // Sin la revisión de vistas: la interfaz avisa cuáles la usan antes de confirmar.
    transaction(db, true, () => plan.statements.forEach((sql) => db.exec(sql)));
    return plan;
}
