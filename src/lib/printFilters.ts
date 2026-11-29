import type { ParsedPrint } from "./types";

export function filterPrints(prints: ParsedPrint[], search: string, includeArchived: boolean): ParsedPrint[] {
  const query = search.trim().toLocaleLowerCase();
  return prints.filter((print) =>
    (includeArchived || !print.archived) &&
    [print.displayName, print.fileName].some((name) => name?.toLocaleLowerCase().includes(query))
  );
}
