import type { ProfileModel, Provider } from './schema.js';

function distance(left: string, right: string): number {
  let row = Array.from({ length: right.length + 1 }, (_, i) => i);
  for (let i = 1; i <= left.length; i++) {
    const next = [i];
    for (let j = 1; j <= right.length; j++) {
      next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + Number(left[i - 1] !== right[j - 1]));
    }
    row = next;
  }
  return row[right.length]!;
}

/** Catalogs are advisory snapshots, not authorization or capability checks. */
export function modelCatalogWarnings(models: readonly ProfileModel[], providers: readonly Provider[]): string[] {
  return [...new Set(models.flatMap(model => {
    const provider = providers.find(p => p.id === model.providerId);
    const catalog = provider?.models.map(m => m.name) ?? [];
    if (!catalog.length || catalog.includes(model.model)) return [];
    const similar = catalog.filter(id => Math.abs(id.length - model.model.length) <= 2 &&
      model.model.length <= 128 && id.length <= 128 && distance(id, model.model) <= 2);
    return [`Model "${model.model}" is not in ${provider!.name}'s saved catalog.${similar.length === 1 ? ` Did you mean "${similar[0]}"?` : ''} Custom IDs are allowed; verify the ID before launch.`];
  }))];
}
