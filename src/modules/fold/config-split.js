// fold/config-split：把插件配置拆成「黑洞自己的」和「父类认识的」。
// 以父类 schema 为准：父类 Config.dict 是它认识的键表，只交这些，其余留在黑洞；
// schema 拿不到时退回显式黑名单。2026-12-05 事故（cremate 漏白名单）的修法。

/** 父类认识的配置键；拿不到返回 null（调用方退回黑名单）。 */
export function parentConfigKeys(Base) {
  try {
    const dict = Base?.Config?.dict;
    if (!dict || typeof dict !== 'object') return null;
    const keys = Object.keys(dict);
    return keys.length > 0 ? new Set(keys) : null;
  } catch {
    return null;
  }
}

/**
 * 生成交给父类的配置。
 * @param {object} config 完整插件配置
 * @param {{ Base?: object, BlackholeOnlyKeys?: Set<string> }} options
 * @returns {{ baseConfig: object, parentKeys: Set<string>|null, dropped: string[] }}
 */
export function buildBaseConfig(config = {}, { Base = null, BlackholeOnlyKeys = new Set() } = {}) {
  const parentKeys = parentConfigKeys(Base);
  const baseConfig = {};
  const dropped = [];
  for (const [key, value] of Object.entries(config ?? {})) {
    if (parentKeys) {
      // 父类 schema 说了算：不认识的键一律不进 baseConfig
      if (parentKeys.has(key)) baseConfig[key] = value;
      else dropped.push(key);
    } else {
      if (BlackholeOnlyKeys.has(key)) dropped.push(key);
      else baseConfig[key] = value;
    }
  }
  return { baseConfig, parentKeys, dropped };
}
