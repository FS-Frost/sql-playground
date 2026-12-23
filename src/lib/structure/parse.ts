// Analizador mínimo de CREATE TABLE. Ante cualquier cosa que no reconoce, lanza:
// quien lo usa abre la tabla en solo lectura en vez de adivinar.

export interface Token {
    kind: "word" | "id" | "str" | "num" | "punct";
    /** Valor sin comillas. */
    value: string;
    start: number;
    end: number;
}

export type ClauseKind =
    | "pk"
    | "notnull"
    | "null"
    | "unique"
    | "check"
    | "default"
    | "collate"
    | "fk"
    | "generated";

export interface ParsedFk {
    columns: string[];
    refTable: string;
    refColumns: string[];
    onDelete: string;
    onUpdate: string;
    /** MATCH / DEFERRABLE, textual. */
    tail: string;
}

export interface Clause {
    kind: ClauseKind;
    /** Nombre del CONSTRAINT, si tiene. */
    name: string;
    text: string;
    /** Columnas de PRIMARY KEY / UNIQUE a nivel de tabla. */
    columns: string[];
    autoincrement: boolean;
    /** Expresión del DEFAULT. */
    expr: string;
    fk: ParsedFk | null;
    tokens: Token[];
}

export interface ParsedColumn {
    name: string;
    type: string;
    text: string;
    clauses: Clause[];
}

export interface ParsedTable {
    columns: ParsedColumn[];
    constraints: Clause[];
    /** Lo que sigue al paréntesis de cierre (STRICT, WITHOUT ROWID). */
    suffix: string;
}

const TOKEN_RE =
    /(\s+|--[^\n]*|\/\*[\s\S]*?(?:\*\/|$))|([xX]'[0-9a-fA-F]*')|('(?:[^']|'')*')|("(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\])|(0[xX][0-9a-fA-F]+|(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?)|([\p{L}_\u0080-\uffff][\p{L}\p{N}_$\u0080-\uffff]*)|([^\s'"`[])/uy;

export function tokenize(sql: string): Token[] {
    const out: Token[] = [];
    TOKEN_RE.lastIndex = 0;
    let pos = 0;
    while (pos < sql.length) {
        TOKEN_RE.lastIndex = pos;
        const m = TOKEN_RE.exec(sql);
        if (!m) throw new Error(`SQL no reconocido cerca de: ${sql.slice(pos, pos + 20)}`);
        const start = pos;
        pos = TOKEN_RE.lastIndex;
        const add = (kind: Token["kind"], value: string) => out.push({ kind, value, start, end: pos });
        if (m[2]) add("num", m[2]);
        else if (m[3]) add("str", m[3].slice(1, -1).replace(/''/g, "'"));
        else if (m[4]) {
            const q = m[4][0];
            const inner = m[4].slice(1, -1);
            add("id", q === "[" ? inner : inner.replaceAll(q + q, q));
        } else if (m[5]) add("num", m[5]);
        else if (m[6]) add("word", m[6]);
        else if (m[7]) add("punct", m[7]);
    }
    return out;
}

const CLAUSE_START = new Set([
    "CONSTRAINT",
    "PRIMARY",
    "NOT",
    "NULL",
    "UNIQUE",
    "CHECK",
    "DEFAULT",
    "COLLATE",
    "REFERENCES",
    "GENERATED",
    "AS",
]);
const TABLE_CONSTRAINT_START = new Set(["CONSTRAINT", "PRIMARY", "UNIQUE", "CHECK", "FOREIGN"]);

export function isConstraintKeyword(word: string): boolean {
    return CLAUSE_START.has(word.toUpperCase());
}

class Cursor {
    i = 0;
    constructor(
        readonly sql: string,
        readonly tokens: Token[],
    ) {}

    get done(): boolean {
        return this.i >= this.tokens.length;
    }
    is(...words: string[]): boolean {
        return words.every((w, k) => {
            const t = this.tokens[this.i + k];
            return t?.kind === "word" && t.value.toUpperCase() === w;
        });
    }
    accept(...words: string[]): boolean {
        if (!this.is(...words)) return false;
        this.i += words.length;
        return true;
    }
    isPunct(p: string): boolean {
        const t = this.tokens[this.i];
        return t?.kind === "punct" && t.value === p;
    }
    next(): Token {
        const t = this.tokens[this.i++];
        if (!t) throw new Error("Definición incompleta");
        return t;
    }
    expect(...words: string[]): void {
        if (!this.accept(...words)) this.fail();
    }
    fail(): never {
        const t = this.tokens[this.i];
        throw new Error(`Definición no reconocida${t ? ` cerca de: ${this.sql.slice(t.start, t.start + 20)}` : ""}`);
    }
    name(): string {
        const t = this.next();
        if (t.kind === "num" || t.kind === "punct") {
            this.i--;
            this.fail();
        }
        return t.value;
    }
    /** Consume un grupo entre paréntesis y devuelve los tokens interiores. */
    parens(): Token[] {
        if (!this.isPunct("(")) this.fail();
        const from = ++this.i;
        let depth = 1;
        while (depth > 0) {
            const t = this.next();
            if (t.kind !== "punct") continue;
            if (t.value === "(") depth++;
            else if (t.value === ")") depth--;
        }
        return this.tokens.slice(from, this.i - 1);
    }
    text(from: number, to = this.i): string {
        return to <= from ? "" : this.sql.slice(this.tokens[from].start, this.tokens[to - 1].end);
    }
}

export function splitByComma(tokens: Token[]): Token[][] {
    const out: Token[][] = [[]];
    let depth = 0;
    for (const t of tokens) {
        if (t.kind === "punct") {
            if (t.value === "(") depth++;
            else if (t.value === ")") depth--;
            else if (t.value === "," && depth === 0) {
                out.push([]);
                continue;
            }
        }
        out[out.length - 1].push(t);
    }
    return out;
}

function conflict(c: Cursor): void {
    if (c.accept("ON", "CONFLICT")) c.name();
}

function columnNames(c: Cursor): string[] {
    return splitByComma(c.parens()).map((part) => {
        if (part.length === 0) throw new Error("Lista de columnas vacía");
        return part[0].value;
    });
}

function references(c: Cursor, columns: string[]): ParsedFk {
    const fk: ParsedFk = {
        columns,
        refTable: c.name(),
        refColumns: [],
        onDelete: "NO ACTION",
        onUpdate: "NO ACTION",
        tail: "",
    };
    if (c.isPunct("(")) fk.refColumns = columnNames(c);
    const tail: string[] = [];
    for (;;) {
        const from = c.i;
        if (c.is("ON", "DELETE") || c.is("ON", "UPDATE")) {
            const isDelete = c.is("ON", "DELETE");
            c.i += 2;
            let action: string;
            if (c.accept("SET", "NULL")) action = "SET NULL";
            else if (c.accept("SET", "DEFAULT")) action = "SET DEFAULT";
            else if (c.accept("NO", "ACTION")) action = "NO ACTION";
            else if (c.accept("CASCADE")) action = "CASCADE";
            else if (c.accept("RESTRICT")) action = "RESTRICT";
            else c.fail();
            if (isDelete) fk.onDelete = action;
            else fk.onUpdate = action;
        } else if (c.accept("MATCH")) {
            c.name();
            tail.push(c.text(from));
        } else if (c.is("NOT", "DEFERRABLE") || c.is("DEFERRABLE")) {
            c.accept("NOT");
            c.expect("DEFERRABLE");
            if (c.accept("INITIALLY")) c.name();
            tail.push(c.text(from));
        } else break;
    }
    fk.tail = tail.join(" ");
    return fk;
}

function clause(c: Cursor, level: "column" | "table"): Clause {
    const from = c.i;
    const out: Clause = {
        kind: "check",
        name: "",
        text: "",
        columns: [],
        autoincrement: false,
        expr: "",
        fk: null,
        tokens: [],
    };
    if (c.accept("CONSTRAINT")) out.name = c.name();

    if (c.accept("CHECK")) {
        c.parens();
        conflict(c);
    } else if (c.accept("PRIMARY", "KEY")) {
        out.kind = "pk";
        if (level === "table") {
            const inner = c.i;
            out.columns = columnNames(c);
            // PRIMARY KEY(id AUTOINCREMENT) también es válido a nivel de tabla.
            out.autoincrement = c.tokens
                .slice(inner, c.i)
                .some((t) => t.kind === "word" && t.value.toUpperCase() === "AUTOINCREMENT");
        } else if (!c.accept("ASC")) c.accept("DESC");
        conflict(c);
        if (level === "column" && c.accept("AUTOINCREMENT")) out.autoincrement = true;
    } else if (c.accept("UNIQUE")) {
        out.kind = "unique";
        if (level === "table") out.columns = columnNames(c);
        conflict(c);
    } else if (level === "table") {
        c.expect("FOREIGN", "KEY");
        out.kind = "fk";
        const columns = columnNames(c);
        c.expect("REFERENCES");
        out.fk = references(c, columns);
    } else if (c.accept("NOT", "NULL")) {
        out.kind = "notnull";
        conflict(c);
    } else if (c.accept("NULL")) {
        out.kind = "null";
        conflict(c);
    } else if (c.accept("DEFAULT")) {
        out.kind = "default";
        const start = c.i;
        if (c.isPunct("(")) c.parens();
        else {
            if (c.isPunct("+") || c.isPunct("-")) c.i++;
            if (c.next().kind === "punct") {
                c.i--;
                c.fail();
            }
        }
        out.expr = c.text(start);
    } else if (c.accept("COLLATE")) {
        out.kind = "collate";
        c.name();
    } else if (c.accept("REFERENCES")) {
        out.kind = "fk";
        out.fk = references(c, []);
    } else {
        if (c.accept("GENERATED")) c.expect("ALWAYS");
        c.expect("AS");
        out.kind = "generated";
        c.parens();
        if (!c.accept("STORED")) c.accept("VIRTUAL");
    }
    out.text = c.text(from);
    out.tokens = c.tokens.slice(from, c.i);
    return out;
}

function column(sql: string, tokens: Token[]): ParsedColumn {
    const c = new Cursor(sql, tokens);
    const name = c.name();
    const typeFrom = c.i;
    while (!c.done && !(c.tokens[c.i].kind === "word" && isConstraintKeyword(c.tokens[c.i].value))) {
        if (c.isPunct("(")) c.parens();
        else if (c.next().kind === "punct") {
            c.i--;
            c.fail();
        }
    }
    const type = c.text(typeFrom);
    const clauses: Clause[] = [];
    while (!c.done) clauses.push(clause(c, "column"));
    return { name, type, text: c.text(0), clauses };
}

export function parseCreateTable(sql: string): ParsedTable {
    const c = new Cursor(sql, tokenize(sql));
    c.expect("CREATE");
    if (!c.accept("TEMP")) c.accept("TEMPORARY");
    c.expect("TABLE");
    c.accept("IF", "NOT", "EXISTS");
    c.name();
    if (c.isPunct(".")) {
        c.i++;
        c.name();
    }
    const body = c.parens();
    const suffixFrom = c.i;
    c.i = c.tokens.length;
    const out: ParsedTable = { columns: [], constraints: [], suffix: c.text(suffixFrom).replace(/;\s*$/, "") };

    for (const part of splitByComma(body)) {
        const first = part[0];
        if (!first) throw new Error("Definición vacía");
        if (first.kind === "word" && TABLE_CONSTRAINT_START.has(first.value.toUpperCase())) {
            // SQLite permite omitir la coma entre restricciones de tabla.
            const pc = new Cursor(sql, part);
            while (!pc.done) out.constraints.push(clause(pc, "table"));
        } else {
            if (out.constraints.length > 0) throw new Error("Columna después de una restricción");
            out.columns.push(column(sql, part));
        }
    }
    return out;
}

/** ¿El SQL nombra alguno de estos identificadores? */
export function mentions(tokens: Token[], names: Iterable<string>): string | null {
    const wanted = new Set([...names].map((n) => n.toLowerCase()));
    return tokens.find((t) => (t.kind === "word" || t.kind === "id") && wanted.has(t.value.toLowerCase()))?.value ?? null;
}
