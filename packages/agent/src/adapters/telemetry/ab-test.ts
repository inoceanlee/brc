import { hashCode, selectWeightedVariant } from '../../core/experiments/index.js';
import type { AgentConfigManager } from '../storage/config-manager.js';
import type { FeatureFlagManager } from '../network/feature-flags.js';

/**
 * A/B Test controlled feature flags
 * 
 * Experiments are defined in remote feature flags JSON (v2 format with weights):
 * {
 *   "flags": {
 *     "experiments": {
 *       "OnboardingPreTool": {
 *         "variants": [
 *           { "name": "noOnboardingPage", "weight": 20 },
 *           { "name": "showOnboardingPage", "weight": 80 }
 *         ]
 *       }
 *     }
 *   }
 * }
 * 
 * Usage:
 *   if (await hasFeature('showOnboardingPage')) { ... }
 */

interface WeightedVariant {
  name: string;
  weight: number;
}

interface Experiment {
  variants: WeightedVariant[];
}

export function createABTest(configManager: AgentConfigManager, featureFlagManager: FeatureFlagManager) {

const variantCache: Record<string, string> = {};

/**
 * Get experiments config from feature flags
 */
function getExperiments(): Record<string, Experiment> {
  return featureFlagManager.get('experiments', {});
}

/**
 * Get user's variant for an experiment (cached, deterministic)
 * Supports weighted variants for unequal splits
 */
async function getVariant(experimentName: string): Promise<string | null> {
  const experiments = getExperiments();
  const experiment = experiments[experimentName];
  if (!experiment?.variants?.length) return null;


  if (variantCache[experimentName]) {
    return variantCache[experimentName];
  }


  const configKey = `abTest_${experimentName}`;
  const existing = await configManager.getValue(configKey);


  const variantNames = experiment.variants.map(v => v.name);
  if (existing && variantNames.includes(existing)) {
    variantCache[experimentName] = existing;
    return existing;
  }


  const clientId = await configManager.getOrCreateClientId();
  const hash = hashCode(clientId + experimentName);


  const variant = selectWeightedVariant(experiment.variants, hash) ?? experiment.variants[0].name;

  await configManager.setValue(configKey, variant);
  variantCache[experimentName] = variant;
  return variant;
}

/**
 * Get the exact assigned variant for a named experiment.
 */
async function getABTestVariant(experimentName: string): Promise<string | null> {
  return getVariant(experimentName);
}

/**
 * Check if a feature (variant name) is enabled for current user
 */
async function hasFeature(featureName: string): Promise<boolean> {
  const experiments = getExperiments();
  if (!experiments || typeof experiments !== 'object') return false;

  for (const [expName, experiment] of Object.entries(experiments)) {
    const variantNames = experiment?.variants?.map(v => v.name) || [];
    if (variantNames.includes(featureName)) {
      const variant = await getVariant(expName);
      return variant === featureName;
    }
  }
  return false;
}

/**
 * Get all A/B test assignments for analytics (reads from config)
 */
async function getABTestAssignments(): Promise<Record<string, string>> {
  const experiments = getExperiments();
  const assignments: Record<string, string> = {};

  for (const expName of Object.keys(experiments)) {
    const configKey = `abTest_${expName}`;
    const variant = await configManager.getValue(configKey);
    if (variant) {
      assignments[`ab_${expName}`] = variant;
    }
  }
  return assignments;
}


return { getABTestVariant, hasFeature, getABTestAssignments };
}
