// fold：压缩/折叠（触发、范围、归档、卡、工作集、剪枝、淡化、冷却）
export { makeBlackholeEngine } from './core.js';
export { trace, traceFilePath, sampleFilePath } from './trace.js';
export { analyze, eventText, normalizeText, planDuplicatePrune, shouldTriggerDedup, buildDedupReceipt, applyDedupCuts, writeDedupSample, diffTokens, canPruneNow } from './dedup.js';
export {
  FADE_MARKER,
  buildFadeMarker,
  codePointLength,
  fadeContent,
  fadeRange,
  pruneDuplicates,
  resolveFadeConfig,
} from './fade.js';
export { planCremation, applyCremation, buildCremateReceipt, cremateSurface, normalizeCremateText } from './cremate.js';
export { buildBaseConfig, parentConfigKeys } from './config-split.js';
export { collectCardRefs, collectRetentionCandidates, readRetiredManifest, retireCandidates } from './retention.js';
export { worksetPath, writeWorkset } from './workset.js';
export { createWorksetPrompt } from './workset-prompt.js';
export { today } from '../region/index.js';
