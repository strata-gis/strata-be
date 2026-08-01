FROM nginx:1.27-alpine

# The official nginx entrypoint expands CHROMA_AUTH_TOKEN in templates at startup.
# Chroma itself runs as a Cloud Run sidecar; only this proxy receives ingress traffic.
COPY default.conf.template /etc/nginx/templates/default.conf.template
