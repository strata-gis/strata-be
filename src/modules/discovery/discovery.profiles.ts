import type { DiscoveryWorkflow } from './playbooks.js';

export type GreenProfile = 'public_green_trees' | 'nbs_urban_climate';
export interface DiscoveryProfile {
  id: string; version: number; workflow: DiscoveryWorkflow; title: string;
  required: string[]; complementary: string[];
}
const profiles: DiscoveryProfile[] = [
  { id: 'public_green_trees', version: 1, workflow: 'verde_urbano', title: 'Verde pubblico e alberi',
    required: ['boundary', 'public_green', 'trees', 'ortho'], complementary: ['roads', 'cadastre'] },
  { id: 'nbs_urban_climate', version: 1, workflow: 'verde_urbano', title: 'NBS e clima urbano',
    required: ['boundary', 'land_cover', 'canopy', 'optical', 'thermal', 'population'],
    complementary: ['accessible_green', 'pedestrian', 'constraints'] },
  { id: 'inquadramento', version: 1, workflow: 'inquadramento', title: 'Inquadramento',
    required: ['boundary', 'basemap'], complementary: ['ortho'] },
  { id: 'vincoli', version: 1, workflow: 'vincoli', title: 'Vincoli',
    required: ['boundary', 'constraints', 'protected'], complementary: ['cadastre'] },
  { id: 'fotovoltaico', version: 1, workflow: 'fotovoltaico', title: 'Fotovoltaico',
    required: ['boundary', 'cadastre', 'constraints'], complementary: ['ortho'] },
  { id: 'forestale', version: 1, workflow: 'forestale', title: 'Forestale',
    required: ['boundary', 'land_cover', 'forest'], complementary: ['canopy'] },
];
export function profileFor(workflow: DiscoveryWorkflow, profile?: string) {
  return profiles.find((p) => p.workflow === workflow && (workflow !== 'verde_urbano' || p.id === profile));
}
export function profileHint(intent: string): GreenProfile | undefined {
  const nbs = /\bnbs\b|clima urbano|nature.based|isole.{0,5}calore/iu.test(intent);
  const green = /verde pubblico|censimento.{0,12}(arbor|alber)|alberature|public green/iu.test(intent);
  return nbs === green ? undefined : nbs ? 'nbs_urban_climate' : 'public_green_trees';
}
