import { Type } from 'typebox';
import { ManagedToolContext } from '../search/search.schema.js';

export const TreesDetectBody = Type.Intersect([
  Type.Object({
    bbox: Type.Tuple([
      Type.Number({ minimum: -180, maximum: 180 }),
      Type.Number({ minimum: -90, maximum: 90 }),
      Type.Number({ minimum: -180, maximum: 180 }),
      Type.Number({ minimum: -90, maximum: 90 }),
    ]),
    region: Type.Literal('lombardia'),
    format: Type.Literal('geojson'),
  }),
  ManagedToolContext,
]);

export const TreesDetectResponse = Type.Object({
  id: Type.String(),
  status: Type.String(),
  format: Type.Literal('geojson'),
  createdAt: Type.String(),
});

export const TreesIdParams = Type.Object({ id: Type.String({ minLength: 1 }) });
