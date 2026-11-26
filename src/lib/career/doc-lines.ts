/** A line as read from a document, before any structure is inferred. */
export interface DocLine {
  text: string;
  /** e.g. `第 12 段`, `表格 2 第 1 行`, `第 3 行`. Kept as provenance on every paragraph. */
  location: string;
  bold?: boolean;
  /** 1–3 when the document itself marks the paragraph as a heading. */
  headingLevel?: number;
  listItem?: boolean;
  /** Cell texts when the line comes from a table row. */
  cells?: string[];
}

export interface ParsedDocument {
  lines: DocLine[];
  /** Non-fatal things the user should know, e.g. `第 2 页没有可提取的文字，可能是扫描件`. */
  warnings: string[];
}
