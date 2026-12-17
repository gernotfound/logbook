import { fileURLToPath } from 'node:url';

/** Old-account regressions use an isolated legacy bundle. The ordinary and
 * upgrade Protocol 4 journeys run the same selection as the public build. */
export function legacyAccountTestBuild() {
  const selectorPath = fileURLToPath(new URL('../src/lib/auth/accountFitnessProtocol.ts', import.meta.url)).replaceAll('\\', '/');
  const publicProtocol = 'ACCOUNT_FITNESS_PROTOCOL = 4 as 3 | 4;';
  let selected = false;
  return {
    /** @type {import('vite').Plugin} */
    plugin: {
      name: 'fixture-legacy-account-build',
      enforce: 'pre',
      transform(code, id) {
        if (id.replaceAll('\\', '/') !== selectorPath) return;
        if (selected || code.split(publicProtocol).length !== 2) throw new Error('Public account protocol declaration changed');
        selected = true;
        return code.replace(publicProtocol, 'ACCOUNT_FITNESS_PROTOCOL = 3 as 3 | 4;');
      },
    },
    assertSelected() {
      if (!selected) throw new Error('Protocol 3 was not selected in the isolated legacy fixture');
    },
  };
}
