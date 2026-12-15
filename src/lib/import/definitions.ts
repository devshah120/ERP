import { getResource } from "@/lib/resources/registry";
import { getResourceUi } from "@/lib/resources/ui/registry";
import { getImportDefinition } from "./registry";
import { importDefinitionFromUi } from "./derived";
import type { ImportDefinition } from "./types";

/**
 * The import (and Update sheet) columns of a master: its hand-written definition in `IMPORTS`, else
 * the one read from its form. Only masters the generic resource handlers serve.
 */
export function importDefinitionFor(resource: string): ImportDefinition | undefined {
  const own = getImportDefinition(resource);
  if (own) return own;
  if (!getResource(resource)) return undefined;
  return importDefinitionFromUi(getResourceUi(resource));
}
