/** A deploy kit that passes every check, for tests to break one rule at a time. */

import type { DeploySpec } from '../../../src/library/deploy-kit/spec.js';

export const DEPLOY_SPEC: DeploySpec = {
  target: 'a container host',
  configPath: 'deploy/service.yaml',
  scriptPath: 'scripts/deploy.sh',
  checklistPath: 'docs/deploy-checklist.md',
  healthPath: '/healthz',
};

export const CONFIG = `# The provider holds the secret values.
services:
  - type: web
    name: shop
    healthCheckPath: /healthz
    envVars:
      - key: PORT
        value: "8080"
      - key: API_TOKEN
        sync: false
`;

export const SCRIPT = `#!/usr/bin/env bash
# Deploys the merged main branch.
set -euo pipefail

if [[ "\${1:-}" != "--confirm-deploy" ]]; then
  echo "Refusing to deploy without --confirm-deploy." >&2
  exit 64
fi

: "\${APP_URL:?set APP_URL to the public URL}"
: "\${API_TOKEN:?set API_TOKEN}"

host-cli deploy --config deploy/service.yaml

for attempt in $(seq 1 30); do
  if curl --fail --silent --show-error --max-time 10 "\${APP_URL}/healthz" >/dev/null; then
    echo "Healthy after \${attempt} attempt(s)."
    exit 0
  fi
  sleep 2
done
echo "Not healthy. Roll back with: host-cli rollback shop" >&2
exit 1
`;

export const CHECKLIST = `# Deploy checklist

- \`PORT\`: the port to listen on. The host sets it.
- \`API_TOKEN\`: create one in the host's dashboard, then \`export API_TOKEN=<your token>\`.
- \`APP_URL\`: the public URL.

## Deploy

    bash scripts/deploy.sh --confirm-deploy

## Roll back

Run \`host-cli rollback shop\`.
`;
