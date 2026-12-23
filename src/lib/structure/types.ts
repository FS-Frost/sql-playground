// Las columnas se identifican por `key`, no por nombre: así un renombre no rompe
// los índices ni las claves foráneas que las usan.

export interface ColumnDraft {
    key: string;
    name: string;
    type: string;
    notnull: boolean;
    /** Expresión SQL del valor por defecto; vacío = sin default. */
    default: string;
    pk: boolean;
    unique: boolean;
    /** Columna generada: se puede renombrar o eliminar, pero no editar. */
    generated: boolean;
}

export interface IndexDraft {
    key: string;
    name: string;
    unique: boolean;
    /** Keys de columnas, en orden. */
    columns: string[];
    /** Parcial, por expresión o con orden/collation: se conserva, no se edita. */
    locked: boolean;
    sql: string;
}

export interface ForeignKeyDraft {
    key: string;
    name: string;
    /** Key de la columna local. */
    column: string;
    refTable: string;
    /** Vacío = clave primaria de la tabla referenciada. */
    refColumn: string;
    onDelete: string;
    onUpdate: string;
    /** De varias columnas: se conserva, no se edita. */
    locked: boolean;
    sql: string;
}

export interface TableDraft {
    name: string;
    columns: ColumnDraft[];
    autoincrement: boolean;
    indexes: IndexDraft[];
    foreignKeys: ForeignKeyDraft[];
}

export interface TableStructure extends TableDraft {
    createSql: string;
    /** CHECK y UNIQUE compuestos: se muestran y se conservan. */
    constraints: string[];
    triggers: { name: string; sql: string }[];
    /** Motivo por el que la tabla solo se puede mirar. */
    readonlyReason: string;
    /** Huella del esquema de la tabla, para detectar cambios hechos por fuera. */
    signature: string;
}

export interface StructurePlan {
    statements: string[];
    /** Script completo, tal como se puede volver a ejecutar en el editor. */
    script: string;
}
