/**
 * A DWG binary needs a paid server license (ODA Drawings SDK or Aspose.CAD).
 * The free ODA File Converter is not licensed for a multi-tenant service, and
 * LibreDWG is GPL so it is not linked into this Apache-2.0 backend.
 * Until `DRAWING_DWG_CONVERTER` names that licensed binary, the download is DXF R2018,
 * which AutoCAD opens with the same Open command.
 */
export function drawingDownloadFormat(converterCommand: string | undefined): 'dxf' | 'dwg' {
  return converterCommand !== undefined && converterCommand.trim().length > 0 ? 'dwg' : 'dxf';
}
