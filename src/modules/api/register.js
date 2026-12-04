// api/register：把工具挂到 ctx.tools（注册失败只记日志，不影响压缩）
import { makeBlockTools } from './specs.js';

export function registerBlockTools(scope, config = {}, logger = null, engineStatus = null) {
  if (!scope?.tools?.register) {
    logger?.warn?.('blackhole: tools 服务不在，跳过块工具注册（不影响压缩）');
    return [];
  }
  // 块仓构造失败（没配 stateRoot / blocksRoot）也只跳过工具，不能把 apply() 带崩。
  let specs;
  try {
    specs = makeBlockTools(config, engineStatus);
  } catch (error) {
    logger?.warn?.(`blackhole: 块仓初始化失败，跳过块工具（不影响压缩）：${error?.message ?? error}`);
    return [];
  }
  const registered = [];
  // 生产环境里 scope 是 cordis 的 inject 作用域，带 effect()：注册动作要包在 effect 里，
  // 插件卸载时才会自动注销工具（self-persona 用的就是这个写法）。
  // 测试里的假 scope 没有 effect，直接注册即可。
  const useEffect = typeof scope.effect === 'function';
  for (const spec of specs) {
    try {
      if (useEffect) {
        // effect 的返回值按 cordis 约定要是 disposer；register 若返回 void，补一个空函数，
        // 免得 effect 直接抛「必须返回 disposer」把注册吞掉。
        scope.effect(() => {
          const disposer = scope.tools.register(spec);
          return typeof disposer === 'function' ? disposer : () => {};
        });
      } else {
        scope.tools.register(spec);
      }
      registered.push(spec.name);
    } catch (error) {
      logger?.warn?.(`blackhole: 注册工具 ${spec.name} 失败：${error?.message ?? error}`);
    }
  }
  return registered;
}


