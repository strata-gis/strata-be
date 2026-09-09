# Applied by the deployment project after the API/worker revisions have rolled out.
variable "project_id" { type = string }
variable "region" { type = string }
variable "worker_url" { type = string }
variable "invoker_service_account" { type = string }
variable "task_handler_secret" {
  type = string
  sensitive = true
}
resource "google_cloud_scheduler_job" "discovery_reconciler" {
  project = var.project_id
  region = var.region
  name = "strata-discovery-reconcile"
  schedule = "* * * * *"
  time_zone = "Etc/UTC"
  attempt_deadline = "60s"
  retry_config {
    retry_count = 3
    min_backoff_duration = "10s"
    max_backoff_duration = "60s"
  }
  http_target {
    uri = "${trimsuffix(var.worker_url, "/")}/internal/tasks/discovery-reconcile"
    http_method = "POST"
    body = base64encode("{}")
    headers = {
      "Content-Type" = "application/json"
      "X-Strata-Task-Secret" = var.task_handler_secret
    }
    oidc_token {
      service_account_email = var.invoker_service_account
      audience = var.worker_url
    }
  }
}
