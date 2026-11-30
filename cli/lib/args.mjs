// 极简参数解析：--key value / --key=value / --flag；位置参数按顺序保留。
// 不引入依赖，保证 `npx lagent` 在干净环境里也能跑。
export function parseArgs(argv = []) {
  const flags = {};
  const positionals = [];
  for (let index = 0; index < argv.length; index += 1) {
    const token = String(argv[index]);
    if (token === '--') {
      positionals.push(...argv.slice(index + 1));
      break;
    }
    if (token.startsWith('--')) {
      const body = token.slice(2);
      const equal = body.indexOf('=');
      if (equal > 0) {
        flags[body.slice(0, equal)] = body.slice(equal + 1);
        continue;
      }
      const next = argv[index + 1];
      if (next === undefined || (String(next).startsWith('--') && String(next).length > 2)) {
        flags[body] = true;
        continue;
      }
      flags[body] = next;
      index += 1;
      continue;
    }
    if (token.startsWith('-') && token.length === 2) {
      const alias = { h: 'help', v: 'version' }[token.slice(1)] || token.slice(1);
      flags[alias] = true;
      continue;
    }
    positionals.push(token);
  }
  return { flags, positionals };
}

export function stringFlag(flags, name, fallback = '') {
  const value = flags?.[name];
  return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}

export function boolFlag(flags, name) {
  const value = flags?.[name];
  return value === true || value === 'true' || value === '1' || value === '';
}

export function intFlag(flags, name, fallback = 0) {
  const value = Number(flags?.[name]);
  return Number.isSafeInteger(value) && value > 0 ? value : fallback;
}
