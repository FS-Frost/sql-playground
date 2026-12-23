import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Database, SqlJsStatic } from "sql.js";
import { SCHEMA_SQL } from "../src/lib/schema-sql";
import { applyStructure, dropTable, previewDrop, previewStructure } from "../src/lib/structure/apply";
import { defaultExpr } from "../src/lib/structure/generate";
import { dependents, loadTable, rows } from "../src/lib/structure/read";
import type { ColumnDraft, TableDraft } from "../src/lib/structure/types";

const STATIC = join(import.meta.dir, "..", "static");
let SQL: SqlJsStatic;
let db: Database;

beforeAll(async () => {
    // static/sql-wasm.js es CommonJS y el package.json declara ESM: se carga una copia .cjs.
    const dir = mkdtempSync(join(tmpdir(), "sqlpg-"));
    const file = join(dir, "sql-wasm.cjs");
    copyFileSync(join(STATIC, "sql-wasm.js"), file);
    const init = createRequire(import.meta.url)(file);
    SQL = await init({ locateFile: (f: string) => join(STATIC, f) });
    rmSync(dir, { recursive: true });
});

beforeEach(() => {
    db = new SQL.Database();
});

const one = (sql: string) => rows(db, sql)[0]?.[0];
const sqlOf = (name: string) => String(one(`SELECT sql FROM sqlite_master WHERE name = '${name}'`));
const dump = () =>
    JSON.stringify([
        rows(db, "SELECT type, name, sql FROM sqlite_master ORDER BY name"),
        rows(db, "SELECT name FROM sqlite_master WHERE type = 'table'").map(([t]) => rows(db, `SELECT * FROM "${t}"`)),
        rows(db, "PRAGMA foreign_keys"),
        rows(db, "PRAGMA legacy_alter_table"),
    ]);

function column(name: string, patch: Partial<ColumnDraft> = {}): ColumnDraft {
    return {
        key: `n${name}`,
        name,
        type: "TEXT",
        notnull: false,
        default: "",
        pk: false,
        unique: false,
        generated: false,
        ...patch,
    };
}

function edit(table: string, change: (d: TableDraft, col: (name: string) => ColumnDraft) => void) {
    const original = loadTable(db, table).structure;
    const { name, columns, autoincrement, indexes, foreignKeys } = structuredClone(original);
    const draft: TableDraft = { name, columns, autoincrement, indexes, foreignKeys };
    change(draft, (n) => draft.columns.find((c) => c.name === n)!);
    return { original, draft };
}

function alter(table: string, change: Parameters<typeof edit>[1]): string[] {
    const { original, draft } = edit(table, change);
    const before = dump();
    const plan = previewStructure(db, original, draft);
    expect(dump()).toBe(before); // la vista previa no deja rastro
    applyStructure(db, original, plan);
    return plan.statements;
}

/** El cambio se rechaza y la base queda idéntica. */
function rejects(table: string, change: Parameters<typeof edit>[1], error: RegExp): void {
    const { original, draft } = edit(table, change);
    const before = dump();
    expect(() => previewStructure(db, original, draft)).toThrow(error);
    expect(dump()).toBe(before);
}

const remove = (name: string) => (d: TableDraft) => {
    d.columns = d.columns.filter((c) => c.name !== name);
};

describe("base de ejemplo", () => {
    beforeEach(() => {
        db.exec(SCHEMA_SQL);
        db.exec(`INSERT INTO categories (name) VALUES ('Libros'), ('Juegos');
            INSERT INTO products (category_id, sku, name, price, stock_quantity, created_at)
            VALUES (1, 'A1', 'Uno', 12.5, 3, '2026-01-01'), (2, 'B2', 'Dos', 7, 0, '2026-01-02'), (2, 'C3', 'Tres', 1, 0, '2026-01-03');
            DELETE FROM products WHERE sku = 'C3';`);
    });

    test("todas las tablas se interpretan y sin cambios no generan SQL", () => {
        const tables = rows(db, "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'");
        expect(tables).toHaveLength(8);
        for (const [t] of tables) {
            expect(loadTable(db, String(t)).structure.readonlyReason).toBe("");
            expect(alter(String(t), () => {})).toEqual([]);
        }
    });

    test("price a TEXT conserva filas, CHECK, UNIQUE, FK y autoincremento", () => {
        alter("products", (_, col) => (col("price").type = "TEXT"));
        expect(rows(db, "SELECT id, sku, price, typeof(price) FROM products")).toEqual([
            [1, "A1", "12.5", "text"],
            [2, "B2", "7.0", "text"],
        ]);
        const sql = sqlOf("products");
        expect(sql).toContain("CHECK (price >= 0)");
        expect(sql).toContain("CHECK (stock_quantity >= 0)");
        expect(sql).toContain("category_id INTEGER NOT NULL REFERENCES categories(id)");
        const insert = (sku: string, stock: number) =>
            db.exec(`INSERT INTO products (category_id, sku, name, price, stock_quantity, created_at) VALUES (1, '${sku}', 'x', 1, ${stock}, '')`);
        expect(() => insert("A1", 1)).toThrow(/UNIQUE/);
        expect(() => insert("Z", -1)).toThrow(/CHECK/);
        insert("Z", 1);
        expect(one("SELECT max(id) FROM products")).toBe(4); // no reutiliza el 3
    });

    test("renombrar una columna referenciada actualiza las otras tablas y no reconstruye", () => {
        const sql = alter("categories", (_, col) => (col("id").name = "cat_id"));
        expect(sql).toHaveLength(1);
        expect(sqlOf("products")).toMatch(/REFERENCES categories\("?cat_id"?\)/);
        expect(rows(db, "SELECT cat_id, name FROM categories ORDER BY cat_id")).toEqual([[1, "Libros"], [2, "Juegos"]]);
    });

    test("renombrar la tabla y cambiarla a la vez", () => {
        alter("categories", (d, col) => {
            d.name = "rubros";
            col("name").unique = false;
        });
        expect(sqlOf("products")).toMatch(/REFERENCES "?rubros"?/);
        expect(rows(db, "PRAGMA foreign_key_check")).toEqual([]);
    });

    test("tabla que se referencia a sí misma", () => {
        alter("employees", (_, col) => {
            col("id").name = "emp_id";
            col("phone") ?? (col("job_title").notnull = false);
        });
        expect(sqlOf("employees")).toMatch(/REFERENCES employees\("?emp_id"?\)/);
        expect(sqlOf("orders")).toMatch(/REFERENCES employees\("?emp_id"?\)/);
    });

    test("quitar la clave que otra tabla referencia se rechaza", () => {
        rejects("categories", (d, col) => {
            d.autoincrement = false;
            col("id").pk = false;
        }, /clave foránea inválida/);
    });

    test("eliminar una tabla referenciada se bloquea", () => {
        expect(() => previewDrop(db, "categories")).toThrow(/products/);
        dropTable(db, "reviews");
        expect(sqlOf("reviews")).toBe("undefined");
    });
});

describe("reconstrucción", () => {
    beforeEach(() => {
        db.exec(`CREATE TABLE t (
                id INTEGER PRIMARY KEY, -- identificador
                a TEXT COLLATE NOCASE,
                b INT DEFAULT 3,
                "raro, (nombre)" TEXT DEFAULT 'x,y)',
                g AS (b * 2),
                CONSTRAINT positivo CHECK (b > 0), UNIQUE (a, b)
            );
            CREATE TABLE log (n INT);
            CREATE INDEX ix_a ON t (a);
            CREATE INDEX ix_parcial ON t (b) WHERE b > 1;
            CREATE VIEW v AS SELECT a, b FROM t;
            CREATE TRIGGER tg AFTER INSERT ON t BEGIN INSERT INTO log VALUES (new.b); END;
            INSERT INTO t (a, b) VALUES ('uno', 1), ('dos', 2);`);
    });

    test("índices, trigger, vista, columna generada y restricciones siguen funcionando", () => {
        alter("t", (_, col) => (col("raro, (nombre)").notnull = true));
        expect(rows(db, "SELECT * FROM v ORDER BY 2")).toEqual([["uno", 1], ["dos", 2]]);
        expect(rows(db, "SELECT g FROM t")).toEqual([[2], [4]]);
        expect(rows(db, "SELECT name FROM sqlite_master WHERE type IN ('index','trigger') AND sql IS NOT NULL ORDER BY name")).toEqual([
            ["ix_a"], ["ix_parcial"], ["tg"],
        ]);
        expect(sqlOf("ix_parcial")).toContain("WHERE b > 1");
        const sql = sqlOf("t");
        for (const part of ["COLLATE NOCASE", "CONSTRAINT positivo CHECK (b > 0)", "UNIQUE (a, b)", "'x,y)'", "g AS (b * 2)"]) {
            expect(sql).toContain(part);
        }
        db.exec("INSERT INTO t (a, b) VALUES ('tres', 9)");
        expect(rows(db, "SELECT * FROM log")).toEqual([[1], [2], [9]]);
    });

    test("renombrar y reconstruir a la vez actualiza todo lo que usa la columna", () => {
        alter("t", (_, col) => {
            col("a").type = "VARCHAR(20)";
            col("b").name = "cantidad";
        });
        expect(sqlOf("t")).toMatch(/CHECK \("?cantidad"? > 0\)/);
        expect(rows(db, "SELECT * FROM v ORDER BY 2")).toEqual([["uno", 1], ["dos", 2]]);
        db.exec("INSERT INTO t (a, cantidad) VALUES ('x', 5)");
        expect(one("SELECT max(n) FROM log")).toBe(5);
    });

    test("eliminar una columna en uso se rechaza sin tocar nada", () => {
        rejects("t", remove("b"), /ix_parcial.*"b"/);
        rejects("t", (d) => { d.indexes = []; remove("b")(d); }, /No se puede eliminar "b"/);
        rejects("t", remove("a"), /índice "ix_a"/);
        db.exec("CREATE TABLE s (a, b); CREATE VIEW vs AS SELECT a FROM s; CREATE TABLE s2 (a, b); CREATE TRIGGER t2 AFTER INSERT ON s2 BEGIN DELETE FROM log WHERE n = new.a; END;");
        rejects("s", remove("a"), /a/);
        rejects("s2", remove("a"), /a/);
        // También cuando además hace falta reconstruir.
        rejects("s", (d, col) => { col("b").notnull = true; remove("a")(d); }, /vista o un trigger/);
        rejects("s2", (d, col) => { col("b").notnull = true; remove("a")(d); }, /vista o un trigger/);
    });

    test("un CHECK con comillas dobles no se convierte en texto al eliminar su columna", () => {
        db.exec(`CREATE TABLE q (x INT, y INT, CHECK ("x" > 0)); INSERT INTO q VALUES (1, 2)`);
        rejects("q", (d, col) => { col("y").notnull = true; remove("x")(d); }, /CHECK/);
    });

    test("datos incompatibles: se rechaza y la base queda idéntica", () => {
        db.exec("INSERT INTO t (a, b) VALUES (NULL, 5), ('uno', 7)");
        rejects("t", (_, col) => (col("a").notnull = true), /NOT NULL/);
        rejects("t", (_, col) => (col("a").unique = true), /UNIQUE/);
    });

    test("conserva el orden de las filas aunque un índice cubra la tabla", () => {
        db.exec("CREATE TABLE o (a TEXT, b TEXT); CREATE INDEX ix_o ON o (a, b); INSERT INTO o VALUES ('z', 1), ('a', 2), ('m', 3)");
        alter("o", (_, col) => (col("b").type = "INT"));
        expect(rows(db, "SELECT a FROM o ORDER BY rowid")).toEqual([["z"], ["a"], ["m"]]);
    });

    test("restaura los PRAGMA del usuario", () => {
        db.exec("PRAGMA foreign_keys = ON");
        alter("t", (_, col) => (col("a").type = "BLOB"));
        expect(one("PRAGMA foreign_keys")).toBe(1);
        expect(one("PRAGMA legacy_alter_table")).toBe(0);
    });

    test("el script del plan se puede volver a ejecutar tal cual", () => {
        const { original, draft } = edit("t", (_, col) => (col("a").type = "BLOB"));
        const plan = previewStructure(db, original, draft);
        db.exec(plan.script);
        expect(loadTable(db, "t").structure.columns[1].type).toBe("BLOB");
    });

    test("detecta cambios externos y transacciones abiertas", () => {
        const { original, draft } = edit("t", (_, col) => (col("a").type = "BLOB"));
        db.exec("BEGIN");
        expect(() => previewStructure(db, original, draft)).toThrow(/transacción abierta/);
        db.exec("INSERT INTO log VALUES (77); COMMIT");
        expect(one("SELECT count(*) FROM log WHERE n = 77")).toBe(1); // no tocó la transacción ajena
        const plan = previewStructure(db, original, draft);
        db.exec("ALTER TABLE t ADD COLUMN z");
        expect(() => applyStructure(db, original, plan)).toThrow(/cambió desde/);
    });
});

describe("columnas", () => {
    beforeEach(() => db.exec("CREATE TABLE t (a INT, b INT, c INT); INSERT INTO t VALUES (1, 2, 3)"));

    test("intercambiar nombres", () => {
        alter("t", (_, col) => {
            const [a, b] = [col("a"), col("b")];
            a.name = "b";
            b.name = "a";
        });
        expect(rows(db, "SELECT a, b, c FROM t")).toEqual([[2, 1, 3]]);
    });

    test("renombrar al nombre de una columna eliminada", () => {
        alter("t", (d, col) => {
            remove("a")(d);
            col("b").name = "a";
        });
        expect(rows(db, "SELECT * FROM t")).toEqual([[2, 3]]);
        expect(sqlOf("t")).not.toContain("_tmp_");
    });

    test("reemplazar una columna por otra con el mismo nombre", () => {
        alter("t", (d) => {
            remove("a")(d);
            d.columns.push(column("a", { default: "nuevo" }));
        });
        expect(rows(db, "SELECT * FROM t")).toEqual([[2, 3, "nuevo"]]);
    });

    test("cambiar solo mayúsculas en tabla y columna", () => {
        alter("t", (d, col) => {
            d.name = "T";
            col("a").name = "A";
        });
        expect(loadTable(db, "t").structure).toMatchObject({ name: "T", columns: [{ name: "A" }, {}, {}] });
    });

    test("agregar: ALTER simple si basta, reconstrucción si no", () => {
        expect(alter("t", (d) => d.columns.push(column("d", { notnull: true, default: "hola" })))).toEqual([
            `ALTER TABLE "t" ADD COLUMN "d" TEXT NOT NULL DEFAULT 'hola';`,
        ]);
        alter("t", (d) => d.columns.push(column("e", { unique: true }), column("f", { default: "CURRENT_TIMESTAMP" })));
        expect(rows(db, "SELECT a, d, e, f IS NOT NULL FROM t")).toEqual([[1, "hola", null, 1]]);
    });

    test("clave primaria simple, compuesta y de vuelta", () => {
        alter("t", (d, col) => {
            Object.assign(col("a"), { pk: true, type: "INTEGER" });
            d.autoincrement = true;
        });
        expect(sqlOf("t")).toContain("PRIMARY KEY AUTOINCREMENT");
        alter("t", (d, col) => {
            d.autoincrement = false;
            col("b").pk = true;
        });
        expect(sqlOf("t")).toContain('PRIMARY KEY ("a", "b")');
        alter("t", remove("b"));
        expect(loadTable(db, "t").structure.columns.map((c) => c.pk)).toEqual([true, false]);
        expect(rows(db, "SELECT * FROM t")).toEqual([[1, 3]]);
    });

    test("quitar UNIQUE y NULL explícito", () => {
        db.exec("CREATE TABLE u (a TEXT NULL UNIQUE, b TEXT, UNIQUE (b))");
        alter("u", (_, col) => {
            Object.assign(col("a"), { unique: false, notnull: true });
            col("b").unique = false;
        });
        expect(sqlOf("u")).not.toContain("UNIQUE");
        expect(sqlOf("u")).toContain("NOT NULL");
    });

    test("validaciones", () => {
        rejects("t", (_, col) => (col("a").name = "B"), /repetida/);
        rejects("t", (_, col) => (col("a").name = " "), /sin nombre/);
        rejects("t", (_, col) => (col("a").type = "INT); DROP TABLE t; --"), /no es válido/);
        rejects("t", (_, col) => (col("a").type = "INT NOT NULL"), /no es válido/);
        rejects("t", (d) => (d.columns = [column("z")]), /al menos una columna original/);
        rejects("t", (d) => (d.autoincrement = true), /autoincremento/);
    });
});

describe("índices y claves foráneas", () => {
    beforeEach(() =>
        db.exec(`CREATE TABLE p (id INTEGER PRIMARY KEY, x INT, y INT, UNIQUE (x, y));
            CREATE TABLE t (a INT, b INT, r INT REFERENCES p (id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED, FOREIGN KEY (a, b) REFERENCES p (x, y));
            CREATE INDEX ix ON t (a);
            INSERT INTO p VALUES (1, 1, 1); INSERT INTO t VALUES (1, 1, 1);`),
    );

    test("crear, cambiar y eliminar índices no reconstruye", () => {
        const sql = alter("t", (d) => {
            d.indexes[0].columns = [d.columns[1].key, d.columns[0].key];
            d.indexes.push({ key: "n", name: "", unique: true, columns: [d.columns[2].key], locked: false, sql: "" });
        });
        expect(sql).toEqual([
            'DROP INDEX "ix";',
            'CREATE INDEX "ix" ON "t" ("b", "a");',
            'CREATE UNIQUE INDEX "ix_t_r" ON "t" ("r");',
        ]);
        alter("t", (d) => (d.indexes = []));
        expect(loadTable(db, "t").structure.indexes).toEqual([]);
    });

    test("editar una FK conserva DEFERRABLE y la FK compuesta", () => {
        alter("t", (d) => (d.foreignKeys.find((f) => !f.locked)!.onDelete = "SET NULL"));
        expect(sqlOf("t")).toContain('REFERENCES "p" ("id") ON DELETE SET NULL DEFERRABLE INITIALLY DEFERRED');
        expect(sqlOf("t")).toContain("FOREIGN KEY (a, b) REFERENCES p (x, y)");
        rejects("t", (d) => { d.indexes = []; remove("b")(d); }, /No se puede eliminar "b"/);
    });

    test("agregar, mover y eliminar una FK", () => {
        alter("t", (d) => d.foreignKeys.push({ key: "n", name: "fk_b", column: d.columns[1].key, refTable: "p", refColumn: "id", onDelete: "NO ACTION", onUpdate: "CASCADE", locked: false, sql: "" }));
        expect(sqlOf("t")).toContain('CONSTRAINT "fk_b" FOREIGN KEY ("b") REFERENCES "p" ("id") ON UPDATE CASCADE');
        alter("t", (d) => (d.foreignKeys.find((f) => f.name === "fk_b")!.column = d.columns[0].key));
        expect(sqlOf("t")).toContain('CONSTRAINT "fk_b" FOREIGN KEY ("a")');
        alter("t", (d) => (d.foreignKeys = d.foreignKeys.filter((f) => f.locked)));
        expect(rows(db, "PRAGMA foreign_key_list(t)")).toHaveLength(2); // solo la compuesta
    });

    test("una FK que deja filas huérfanas se rechaza", () => {
        db.exec("INSERT INTO t (r) VALUES (NULL); CREATE TABLE h (v INT); INSERT INTO h VALUES (99)");
        rejects("h", (d) => d.foreignKeys.push({ key: "n", name: "", column: "c0", refTable: "p", refColumn: "id", onDelete: "NO ACTION", onUpdate: "NO ACTION", locked: false, sql: "" }), /referencias rotas/);
    });
});

test("crear una tabla con índice y FK", () => {
    db.exec("CREATE TABLE p (id INTEGER PRIMARY KEY)");
    const plan = previewStructure(db, null, {
        name: 'mi "tabla"',
        autoincrement: true,
        columns: [
            column("id", { type: "INTEGER", pk: true }),
            column("nombre", { notnull: true, unique: true, default: "it's" }),
            column("p_id", { type: "INT" }),
        ],
        indexes: [{ key: "i", name: "ix_n", unique: false, columns: ["nnombre"], locked: false, sql: "" }],
        foreignKeys: [{ key: "f", name: "", column: "np_id", refTable: "p", refColumn: "", onDelete: "CASCADE", onUpdate: "NO ACTION", locked: false, sql: "" }],
    });
    expect(rows(db, "SELECT count(*) FROM sqlite_master")).toEqual([[1]]);
    applyStructure(db, null, plan);
    db.exec(`INSERT INTO "mi ""tabla""" DEFAULT VALUES`);
    expect(rows(db, `SELECT id, nombre FROM "mi ""tabla"""`)).toEqual([[1, "it's"]]);
    const { structure } = loadTable(db, 'mi "tabla"');
    expect(structure).toMatchObject({ autoincrement: true, readonlyReason: "", indexes: [{ name: "ix_n" }], foreignKeys: [{ onDelete: "CASCADE" }] });
});

test("tablas no soportadas quedan en solo lectura", () => {
    db.exec("CREATE TABLE w (a TEXT PRIMARY KEY, b) WITHOUT ROWID; CREATE TABLE s (a INT) STRICT;");
    const { structure } = loadTable(db, "w");
    expect(structure.readonlyReason).toContain("WITHOUT ROWID");
    expect(structure.columns.map((c) => c.name)).toEqual(["a", "b"]);
    expect(() => previewStructure(db, structure, structure)).toThrow(/solo lectura/);
    alter("s", (_, col) => (col("a").type = "TEXT"));
    expect(sqlOf("s")).toMatch(/STRICT$/);
});

test("dependientes de una tabla", () => {
    db.exec("CREATE TABLE a (x); CREATE TABLE b (x); CREATE VIEW va AS SELECT * FROM a; CREATE VIEW vb AS SELECT * FROM b;");
    expect(dependents(db, "a")).toEqual(["va"]);
});

test("defaultExpr", () => {
    const cases: Record<string, string> = {
        "": "",
        "0": "0",
        "-1.5": "-1.5",
        "'hola'": "'hola'",
        null: "null",
        CURRENT_TIMESTAMP: "CURRENT_TIMESTAMP",
        hola: "'hola'",
        "it's": "'it''s'",
        "dos palabras": "'dos palabras'",
        "datetime('now')": "(datetime('now'))",
        "(1 + 2)": "(1 + 2)",
        "(1) + (2)": "((1) + (2))",
        "f(); DROP TABLE t": "'f(); DROP TABLE t'",
        ")(": "')('",
    };
    for (const [input, expected] of Object.entries(cases)) expect(defaultExpr(input)).toBe(expected);
});
