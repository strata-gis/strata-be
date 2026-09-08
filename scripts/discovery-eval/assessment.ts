import { array, object, type Json } from './runtime.js';

// Report experimental completion, requirement coverage and delivery as separate measurements.
export function assessCases(cases: Json[]) {
  const distinct = cases.filter(c => c.cache === 'cold');
  const completed = distinct.filter(c => c.status === 'COMPLETED');
  const acquisitions = distinct.map(c => object(c.acquisition)).filter(a => a.run);
  const coverages = completed.map(c => object(object(c.plan).coverage));
  return {
    completedSearchExperiments: cases.filter(c => c.status === 'COMPLETED').length,
    searchExperiments: cases.length,
    distinctProjects: distinct.length,
    projectsWithCompleteCoverage: coverages.filter(c => c.complete === true).length,
    coveredRequirements: coverages.reduce((total, c) => total + array(c.covered).length, 0),
    requiredRequirements: coverages.reduce((total, c) => total + array(c.required).length, 0),
    attemptedAcquisitions: acquisitions.length,
    succeededAcquisitions: acquisitions.filter(a => object(a.run).status === 'SUCCEEDED').length,
    partialAcquisitions: acquisitions.filter(a => object(a.run).status === 'PARTIAL').length,
    failedAcquisitions: acquisitions.filter(a => object(a.run).status === 'FAILED').length,
    independentGisChecks: acquisitions.reduce((total, a) => total + array(object(a.verification).layers).map(object)
      .filter(l => l.mode === 'file' && l.opened === true).length, 0),
  };
}
