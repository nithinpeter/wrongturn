#!/usr/bin/env bash
# Builds what is committed and puts it online. Run setup.sh once before.
#   PROJECT=… PUBLIC_URL=https://… FIREBASE_API_KEY=… FIREBASE_AUTH_DOMAIN=auth.… ./deploy.sh
# FIREBASE_AUTH_DOMAIN is a domain of Firebase Hosting under the same site as PUBLIC_URL.
set -euo pipefail
: "${PROJECT:?}" "${PUBLIC_URL:?}" "${FIREBASE_API_KEY:?}" "${REGION:=us-central1}"
g() { gcloud --project "$PROJECT" --quiet "$@"; }
root=$(git rev-parse --show-toplevel)
image="$REGION-docker.pkg.dev/$PROJECT/cloud/server:$(git rev-parse --short HEAD)"

# Only committed files: nothing from the working folder, such as an .env, can end up in the image.
source=$(mktemp -d)
trap 'rm -rf "$source"' EXIT
git -C "$root" archive HEAD | tar -x -C "$source"
g builds submit "$source" --config "$root/cloud/deploy/cloudbuild.yaml" --substitutions "_IMAGE=$image" \
  --service-account "projects/$PROJECT/serviceAccounts/cloud-builder@$PROJECT.iam.gserviceaccount.com"

g run deploy cloud --region "$REGION" --image "$image" --allow-unauthenticated \
  --service-account "cloud-run@$PROJECT.iam.gserviceaccount.com" --add-cloudsql-instances "$PROJECT:$REGION:db" \
  --cpu 1 --memory 2Gi --concurrency 40 --min-instances "${MIN_INSTANCES:-0}" --max-instances 3 --timeout 120 \
  --set-secrets "DATABASE_URL=database-url:latest" \
  --set-env-vars "PUBLIC_URL=$PUBLIC_URL,FIREBASE_PROJECT_ID=$PROJECT,FIREBASE_API_KEY=$FIREBASE_API_KEY,FIREBASE_AUTH_DOMAIN=${FIREBASE_AUTH_DOMAIN:-}"

# Deletes what is old, also when nobody visits.
job=create
if g scheduler jobs describe clean --location "$REGION" >/dev/null 2>&1; then job=update; fi
g scheduler jobs "$job" http clean --location "$REGION" --schedule '17 */6 * * *' --http-method GET --uri "$PUBLIC_URL/health"
