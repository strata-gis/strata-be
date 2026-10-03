// Idempotent deployment support. Credentials stay in memory and are never printed.
import { execFileSync } from 'node:child_process';

const [project, region, service, account] = process.argv.slice(2);
if (!project || !region || !service || !account) throw new Error('Usage: node configure-provider-monitoring.mjs PROJECT REGION SERVICE GCLOUD_ACCOUNT');
const gcloud = (...args) => execFileSync('gcloud', [...args, '--account', account], { encoding: 'utf8' });
const token = gcloud('auth', 'print-access-token').trim();
const deployed = JSON.parse(gcloud('run', 'services', 'describe', service, '--project', project, '--region', region, '--format=json'));
const secret = deployed.spec.template.spec.containers[0].env.find((v) => v.name === 'TASK_HANDLER_SECRET')?.value;
if (!secret) throw new Error('Task handler secret must be configured before scheduling');
async function api(url, method = 'GET', body) {
  const response = await fetch(url, { method, headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}) });
  if (!response.ok) throw new Error(`Cloud API ${method} failed (${response.status})`);
  return response.json();
}
const parent = `projects/${project}/locations/${region}`;
const name = `${parent}/jobs/strata-provider-health`;
const scheduler = `https://cloudscheduler.googleapis.com/v1/${parent}/jobs`;
const existing = (await api(scheduler)).jobs?.find((job) => job.name === name);
const job = { name, description: 'Read-only managed AI provider budget checks; no automatic top-ups.',
  schedule: '*/5 * * * *', timeZone: 'Etc/UTC', attemptDeadline: '60s',
  httpTarget: { uri: `${deployed.status.url}/internal/tasks/provider-health`, httpMethod: 'POST',
    headers: { 'content-type': 'application/json', 'x-strata-task-secret': secret }, body: Buffer.from('{}').toString('base64') } };
await api(existing ? `${scheduler}/strata-provider-health?updateMask=description,schedule,timeZone,attemptDeadline,httpTarget` : scheduler,
  existing ? 'PATCH' : 'POST', job);
const policies = `https://monitoring.googleapis.com/v3/projects/${project}/alertPolicies`;
const title = 'Strata managed AI provider blocked or budget low';
const current = (await api(policies)).alertPolicies?.find((p) => p.displayName === title);
const policy = { displayName: title, enabled: true, combiner: 'OR',
  documentation: { mimeType: 'text/markdown', content: 'Inspect managed_provider_blocked, managed_provider_balance_low and managed_provider_balance_check_failed logs. Respect Retry-After for temporary in-flight budget limits. Funding/key limits require an operator; never change user credits or top up automatically.' },
  conditions: [{ displayName: 'Provider incident', conditionMatchedLog: {
    filter: `resource.type="cloud_run_revision" AND resource.labels.service_name="${service}" AND (jsonPayload.event="managed_provider_blocked" OR jsonPayload.event="managed_provider_balance_low" OR jsonPayload.event="managed_provider_balance_check_failed")`,
  } }], alertStrategy: { notificationRateLimit: { period: '300s' }, autoClose: '1800s' },
  // Preserve operator-configured destinations; a new policy opens console incidents.
  notificationChannels: current?.notificationChannels ?? [],
};
const saved = await api(current ? `https://monitoring.googleapis.com/v3/${current.name}` : policies,
  current ? 'PATCH' : 'POST', { ...policy, ...(current ? { name: current.name } : {}) });
console.log(JSON.stringify({ scheduler: name, alertPolicy: saved.name, notificationChannels: policy.notificationChannels.length }));
