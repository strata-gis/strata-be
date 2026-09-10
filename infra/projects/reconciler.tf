# Applied by the deployment project after the API/worker revisions have rolled out.
variable "project_id" { type = string }
variable "region" { type = string }
variable "worker_url" { type = string }
variable "invoker_service_account" { type = string }
variable "backend_runtime_service_account" { type = string }
variable "task_handler_secret" {
  type      = string
  sensitive = true
}

resource "google_service_account_iam_member" "project_signed_url_self_signer" {
  service_account_id = "projects/${var.project_id}/serviceAccounts/${var.backend_runtime_service_account}"
  role               = "roles/iam.serviceAccountTokenCreator"
  member             = "serviceAccount:${var.backend_runtime_service_account}"
}

resource "google_cloud_scheduler_job" "projects_reconciler" {
  project          = var.project_id
  region           = var.region
  name             = "strata-projects-reconcile"
  schedule         = "* * * * *"
  time_zone        = "Etc/UTC"
  attempt_deadline = "60s"
  retry_config {
    retry_count          = 3
    min_backoff_duration = "10s"
    max_backoff_duration = "60s"
  }
  http_target {
    uri         = "${trimsuffix(var.worker_url, "/")}/internal/tasks/projects-reconcile"
    http_method = "POST"
    body        = base64encode("{}")
    headers = {
      "Content-Type"         = "application/json"
      "X-Strata-Task-Secret" = var.task_handler_secret
    }
    oidc_token {
      service_account_email = var.invoker_service_account
      audience              = var.worker_url
    }
  }
}
