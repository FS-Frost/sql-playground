import type { TableDraft, TableStructure } from "$lib/structure/types";

// Borradores sin aplicar, por id de pestaña: sobreviven al cambio de pestaña, no a la recarga.
export interface StructureSession {
    original: TableStructure | null;
    draft: TableDraft;
}

export const structureDrafts = new Map<string, StructureSession>();
