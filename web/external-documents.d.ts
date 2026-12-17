/** The documents `ExternalDocumentsVite.ts` compiles from `ABOS_DOCS_DIR`. */
declare module "virtual:abos-external-documents" {
  import type { ExternalModule } from "./ExternalDocuments.js"
  const modules: Readonly<Record<string, ExternalModule>>
  export default modules
}
