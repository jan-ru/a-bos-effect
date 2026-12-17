/** The documents `ExternalDocumentsVite.ts` compiles from `ABOS_DOCS_DIR`, by folder label, then path. */
declare module "virtual:abos-external-documents" {
  import type { ExternalModule } from "./ExternalDocuments.js"
  const folders: Readonly<Record<string, Readonly<Record<string, ExternalModule>>>>
  export default folders
}
