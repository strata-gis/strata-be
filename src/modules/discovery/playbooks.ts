export const DISCOVERY_WORKFLOWS = [
  'inquadramento',
  'verde_urbano',
  'vincoli',
  'fotovoltaico',
  'forestale',
] as const;

export type DiscoveryWorkflow = (typeof DISCOVERY_WORKFLOWS)[number];

export interface DiscoveryPlaybook {
  workflow: DiscoveryWorkflow;
  kinds: string[];
  layerTypes: string[];
}

const PLAYBOOKS: Record<DiscoveryWorkflow, DiscoveryPlaybook> = {
  inquadramento: {
    workflow: 'inquadramento',
    kinds: ['national_statistics', 'regional_geoportal'],
    layerTypes: ['boundary', 'basemap'],
  },
  verde_urbano: {
    workflow: 'verde_urbano',
    kinds: ['cadastre', 'regional_geoportal', 'satellite'],
    layerTypes: ['cadastre', 'land_cover', 'green'],
  },
  vincoli: {
    workflow: 'vincoli',
    kinds: ['regional_geoportal', 'national_catalog'],
    layerTypes: ['constraints', 'protected'],
  },
  fotovoltaico: {
    workflow: 'fotovoltaico',
    kinds: ['cadastre', 'regional_geoportal'],
    layerTypes: ['cadastre', 'constraints'],
  },
  forestale: {
    workflow: 'forestale',
    kinds: ['satellite', 'regional_geoportal'],
    layerTypes: ['land_cover', 'forest'],
  },
};

export function playbookFor(workflow: DiscoveryWorkflow): DiscoveryPlaybook {
  return PLAYBOOKS[workflow];
}

export function isDiscoveryWorkflow(value: string): value is DiscoveryWorkflow {
  return (DISCOVERY_WORKFLOWS as readonly string[]).includes(value);
}
