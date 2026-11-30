export interface WeightedVariant {
  name: string;
  weight: number;
}

export function hashCode(value: string): number {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = ((hash << 5) - hash) + value.charCodeAt(index);
    hash |= 0;
  }
  return Math.abs(hash);
}

export function selectWeightedVariant(variants: readonly WeightedVariant[], seed: number): string | undefined {
  if (variants.length === 0) return undefined;
  const totalWeight = variants.reduce((total, variant) => total + variant.weight, 0);
  if (totalWeight > 0) {
    const roll = seed % totalWeight;
    let cumulative = 0;
    for (const variant of variants) {
      cumulative += variant.weight;
      if (roll < cumulative) return variant.name;
    }
  }
  return variants[seed % variants.length].name;
}

export function variantEnablesMcpUi(variant: unknown, showVariant: string, hideVariant: string): boolean | null {
  if (variant === hideVariant) return false;
  if (variant === showVariant) return true;
  return null;
}
