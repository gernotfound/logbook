import { fileURLToPath } from 'node:url';

/** Only the disposable E2E build owns this transform; no runtime switch and
 * no change to the checked-in selector or to the deployable PWA. */
export function onlineAccountTestBuild() {
  const selectorPath = fileURLToPath(new URL('../src/lib/auth/accountFitnessProtocol.ts', import.meta.url)).replaceAll('\\', '/');
  let selected = false;
  return {
    /** @type {import('vite').Plugin} */
    plugin: {
      name: 'fixture-online-account-build',
      enforce: 'pre',
      transform(code, id) {
        if (id.replaceAll('\\', '/') !== selectorPath) return;
        if (selected || code.split('return 3;').length !== 2) throw new Error('Account protocol selector changed');
        selected = true;
        return code.replace('return 3;', 'return 4;');
      },
    },
    assertSelected() {
      if (!selected) throw new Error('P4 was not selected in the fixture');
    },
  };
}
