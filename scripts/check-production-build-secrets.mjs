// Check privileged production deployment identities without contacting providers.
export function checkProductionBuildSecrets(cloudflare, firestore) {
  const issues = [];
  const jobs = cloudflare.split('\njobs:\n')[1] ?? '';
  const jobNames = [...jobs.matchAll(/^  ([A-Za-z_][A-Za-z0-9_-]*):[ \t]*$/gm)].map(match => match[1]);
  if (jobNames.join(',') !== 'build,deploy' || /^env:/m.test(cloudflare)) {
    issues.push('Cloudflare: unexpected job outside the reviewed build/deploy boundary');
  }
  const build = cloudflare.match(/^  build:[ \t]*\r?\n([\s\S]*?)(?=^  deploy:[ \t]*$)/m)?.[1];
  const deploy = cloudflare.match(/^  deploy:[ \t]*\r?\n([\s\S]*)$/m)?.[1];
  if (!build || !deploy) {
    issues.push('Cloudflare: expected separate unprivileged build and privileged deploy jobs');
  } else {
    const requiredGate = "(github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main') || " +
      "(github.event_name == 'workflow_run' && github.event.workflow_run.conclusion == 'success' && " +
      "github.event.workflow_run.head_branch == 'main' && github.event.workflow_run.head_repository.full_name == github.repository && " +
      "github.event.workflow_run.event == 'workflow_run')";
    for (const [jobName, section] of [['build', build], ['deploy', deploy]]) {
      const conditions = section.match(/^    if: >-\r?\n((?:      [^\r\n]*(?:\r?\n|$))+)/m)?.[1];
      if (conditions?.trim().replace(/\s+/g, ' ') !== requiredGate) {
        issues.push('Cloudflare: ' + jobName + ' must require the exact trusted main trigger');
      }
    }
    const publicVars = new Set();
    const deployVars = new Set([
      'CLOUDFLARE_ACCOUNT_ID', 'LOGBOOK_RECOVERY_RELEASE_GENERATION',
      'LOGBOOK_RECOVERY_RELEASE_PIN_ATTESTATION', 'LOGBOOK_RECOVERY_PIN_TRUSTED_SPKI',
      'LOGBOOK_RECOVERY_MINIMUM_GENERATION',
      'LOGBOOK_PUBLIC_FITNESS_ADMISSION',
    ]);
    const deploySecrets = new Set(['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_WORKERS_READ_TOKEN', 'CLOUDFLARE_D1_READ_TOKEN']);
    const bindings = section => [...section.matchAll(/\$\{\{\s*(vars|secrets)\.([A-Z][A-Z0-9_]*)\s*\}\}/g)];
    for (const [jobName, section, permittedEnv, permittedVars, permittedSecrets] of [
      ['build', build, new Set(['EXPECTED_SHA', 'LOGBOOK_BUILD_SHA', 'CLOUDFLARE_APP_ORIGIN', 'GH_TOKEN', ...publicVars]), publicVars, new Set()],
      ['deploy', deploy, new Set(['EXPECTED_SHA', 'CLOUDFLARE_APP_ORIGIN']), deployVars, deploySecrets],
    ]) {
      const jobEnv = section.match(/^ {4}env:[ \t]*\r?\n([\s\S]*?)^ {4}steps:/m)?.[1];
      const names = [...(jobEnv?.matchAll(/^ {6}([A-Z][A-Z0-9_]*):/gm) ?? [])].map(match => match[1]);
      if (!jobEnv || names.length === 0 || names.some(name => !permittedEnv.has(name))) {
        issues.push('Cloudflare: ' + jobName + ' contains an unreviewed job-level env binding');
      }
      if (bindings(section).some(([, kind, name]) => !(kind === 'vars' ? permittedVars : permittedSecrets).has(name))) {
        issues.push('Cloudflare: ' + jobName + ' contains an unreviewed GitHub variable or secret binding');
      }
      if (!/^    permissions:\r?\n      contents: read\r?\n      actions: read\r?\n    env:/m.test(section)) {
        issues.push('Cloudflare: ' + jobName + ' must use only reviewed read permissions');
      }
    }
    if (/\bVITE_(?:FIREBASE_[A-Z_]+|RECAPTCHA_ENTERPRISE_SITE_KEY|ACCOUNT_(?:DELETION_API_ORIGIN|INACTIVITY_TRACKING))\b/.test(cloudflare)) {
      issues.push('Cloudflare: retired Firebase/Vercel configuration must not enter the release workflow');
    }
    if (/\bsecrets\b|\bid-token:\s*write\b|\bCLOUDFLARE_API_TOKEN\b|\bCLOUDFLARE_(?:WORKERS|D1)_READ_TOKEN\b/.test(build)) {
      issues.push('Cloudflare: build can access cloud identity instead of remaining unprivileged');
    }
    if (/\bnpm ci\b|\bnpm run build\b|node scripts\/build-cloudflare-assets\.mjs/.test(deploy)) {
      issues.push('Cloudflare: deploy job must not install or compile app dependencies');
    }
    if (!build.includes('actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9') ||
        !deploy.includes('actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333') ||
        !build.includes('cloudflare-production-${{ env.EXPECTED_SHA }}') ||
        !deploy.includes('cloudflare-production-${{ env.EXPECTED_SHA }}') ||
        !/^    needs: build[ \t]*$/m.test(deploy)) {
      issues.push('Cloudflare: verified same-run frontend artifact handoff is missing');
    }
    const download = deploy.indexOf('      - name: Download same-run assets');
    const attest = deploy.indexOf('      - name: Attest private Worker bindings and Recovery release state');
    const lease = deploy.indexOf('      - name: Confirm exact-main lease immediately before publishing');
    const publish = deploy.indexOf('      - name: Deploy Workers Static Assets on thelogbook.me');
    // The admission expectation is a release-check input, not a build or
    // Wrangler configuration flag. Do not let it escape that single step.
    const admissionBinding = 'LOGBOOK_PUBLIC_FITNESS_ADMISSION: ${{ vars.LOGBOOK_PUBLIC_FITNESS_ADMISSION }}';
    const admissionStep = deploy.slice(attest, lease);
    const nextStep = admissionStep.indexOf('\n      - name:', 1);
    const exactAttest = nextStep < 0 ? admissionStep : admissionStep.slice(0, nextStep);
    if (deploy.split('LOGBOOK_PUBLIC_FITNESS_ADMISSION').length !== 3 ||
        !exactAttest.includes('          ' + admissionBinding + '\n') ||
        !exactAttest.includes('run: node scripts/check-cloudflare-release-recovery.mjs frontend')) {
      issues.push('Cloudflare: public fitness admission expectation must be scoped to release attestation');
    }
    if (download < 0 || attest <= download || lease <= attest || publish <= lease ||
        !deploy.slice(lease, publish).includes('test "$(git rev-parse HEAD)" = "${EXPECTED_SHA}"') ||
        !deploy.slice(lease, publish).includes("test \"$(git ls-remote --exit-code origin refs/heads/main | awk '{print $1}')\" = \"${EXPECTED_SHA}\"")) {
      issues.push('Cloudflare: trusted attestation or exact main SHA guard out of order');
    }
  }
  if (!/^\s*service_account: \$\{\{ env\.GCP_FIRESTORE_DEPLOY_SERVICE_ACCOUNT \}\}\s*$/m.test(firestore) ||
      /\bGCP_FIREBASE_DEPLOY_SERVICE_ACCOUNT\b/.test(firestore)) {
    issues.push('Firestore: unexpected WIF service account binding');
  }
  const projectConfig = firestore.match(/^      - name: Require Firestore production configuration\r?\n([\s\S]*?)(?=^      - name: Setup Node\.js)/m)?.[1] ?? '';
  if (!projectConfig.includes('if [ "${FIREBASE_PROJECT_ID}" != "logbook-db-98cc4" ]; then')) {
    issues.push('Firestore: production project must match the pinned project');
  }
  const stepBody = (name, next) => {
    const start = firestore.indexOf('      - name: ' + name);
    const end = firestore.indexOf('      - name: ' + next, start);
    return start < 0 || end <= start ? '' : firestore.slice(start, end);
  };
  for (const [name, next, command] of [
    ['Retire explicitly removed Firestore single-field indexes', 'Deploy Firestore Rules and indexes', 'node scripts/retire-firestore-field-overrides.mjs'],
    ['Deploy Firestore Rules and indexes', 'Verify live Firestore Rules and indexes', 'npx --yes firebase-tools@15.30.2 deploy'],
  ]) {
    const step = stepBody(name, next);
    const fetchMain = step.indexOf('git ls-remote --exit-code origin refs/heads/main');
    const compareSha = step.indexOf('if [ "${current_main}" != "${EXPECTED_SHA}" ]; then', fetchMain);
    const failClosed = step.indexOf('exit 1', compareSha);
    const mutate = step.indexOf(command);
    if (!step.includes('set -euo pipefail') || fetchMain < 0 || compareSha <= fetchMain ||
        failClosed <= compareSha || mutate <= failClosed) {
      issues.push('Firestore: ' + name + ' must recheck exact main SHA before mutation');
    }
  }
  return issues;
}
