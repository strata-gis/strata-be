/**
 * A DWG binary needs a paid server license (ODA Drawings SDK or Aspose.CAD).
 * The free ODA File Converter is not licensed for a multi-tenant service, and
 * LibreDWG is GPL so it is not linked into this Apache-2.0 backend.
 * The sheet download is the DWF written by the Python worker, not this helper.
 * The helper only records when a licensed command would have produced DWG instead of DXF.
 */
export function drawingDownloadFormat(converterCommand: string | undefined): 'dxf' | 'dwg' {
  return converterCommand !== undefined && converterCommand.trim().length > 0 ? 'dwg' : 'dxf';
}
