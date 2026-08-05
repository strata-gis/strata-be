import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

interface AlgorithmContract {
  algorithmId: string;
  unitFile: string;
  unitTest: string;
  integrationFile: string;
  integrationTest: string;
  expected: string;
}

describe('Data Hub algorithm integration contracts', () => {
  it('maps every registered algorithm to existing unit and integration tests', async () => {
    const manifest = JSON.parse(
      await readFile(resolve(process.cwd(), 'tests/algorithm-contracts.json'), 'utf8'),
    ) as { version: number; contracts: AlgorithmContract[] };

    expect(manifest.version).toBe(1);
    expect(manifest.contracts.length).toBeGreaterThan(0);

    const ids = new Set<string>();
    for (const contract of manifest.contracts) {
      expect(contract.algorithmId).not.toBe('');
      expect(ids.has(contract.algorithmId)).toBe(false);
      ids.add(contract.algorithmId);
      expect(contract.expected.trim()).not.toBe('');
      expect(contract.unitFile).not.toBe(contract.integrationFile);

      const [unitSource, integrationSource] = await Promise.all([
        readFile(resolve(process.cwd(), contract.unitFile), 'utf8'),
        readFile(resolve(process.cwd(), contract.integrationFile), 'utf8'),
      ]);
      expect(unitSource).toContain(`it('${contract.unitTest}'`);
      expect(integrationSource).toContain(`it('${contract.integrationTest}'`);
    }
  });
});
