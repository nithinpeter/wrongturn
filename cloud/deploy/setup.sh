#!/usr/bin/env bash
# Makes everything the cloud needs in one Google Cloud project. Safe to run again.
#   PROJECT=wrongturn-cloud REGION=us-central1 ./setup.sh
set -euo pipefail
: "${PROJECT:?}" "${REGION:=us-central1}"
g() { gcloud --project "$PROJECT" --quiet "$@"; }

g services enable run.googleapis.com sqladmin.googleapis.com secretmanager.googleapis.com \
  artifactregistry.googleapis.com cloudbuild.googleapis.com cloudscheduler.googleapis.com identitytoolkit.googleapis.com firebase.googleapis.com

g artifacts repositories describe cloud --location "$REGION" >/dev/null 2>&1 ||
  g artifacts repositories create cloud --location "$REGION" --repository-format docker

if ! g sql instances describe db >/dev/null 2>&1; then
  # No address is opened to anyone: only Cloud Run reaches it, through Google's own proxy.
  g sql instances create db --region "$REGION" --database-version POSTGRES_17 --edition enterprise --tier "${TIER:-db-g1-small}" \
    --storage-size 10 --storage-auto-increase --backup --enable-point-in-time-recovery --retained-backups-count 7 \
    --deletion-protection
fi
g sql databases describe wrongturn --instance db >/dev/null 2>&1 || g sql databases create wrongturn --instance db

if ! g secrets describe database-url >/dev/null 2>&1; then
  password=$(openssl rand -hex 32)
  printf '{"name":"cloud","password":"%s"}' "$password" |
    curl -fsS -X POST "https://sqladmin.googleapis.com/v1/projects/$PROJECT/instances/db/users" \
      -H "authorization: Bearer $(gcloud auth print-access-token)" -H 'content-type: application/json' -d @- >/dev/null
  printf 'postgres://cloud:%s@/wrongturn?host=/cloudsql/%s:%s:db' "$password" "$PROJECT" "$REGION" |
    g secrets create database-url --data-file=-
fi

# An account that can reach the database and its address.
runner="cloud-run@$PROJECT.iam.gserviceaccount.com"
g iam service-accounts describe "$runner" >/dev/null 2>&1 || g iam service-accounts create cloud-run
g projects add-iam-policy-binding "$PROJECT" --member "serviceAccount:$runner" --role roles/cloudsql.client --condition None >/dev/null
g secrets add-iam-policy-binding database-url --member "serviceAccount:$runner" --role roles/secretmanager.secretAccessor >/dev/null
# Deleting an account here deletes it in Firebase. It may do nothing else there.
g iam roles describe deleteAccounts --project "$PROJECT" >/dev/null 2>&1 ||
  g iam roles create deleteAccounts --project "$PROJECT" --title "Delete Firebase accounts" --permissions firebaseauth.users.delete
g projects add-iam-policy-binding "$PROJECT" --member "serviceAccount:$runner" --role "projects/$PROJECT/roles/deleteAccounts" --condition None >/dev/null

# Another that builds the image. The default one may do nothing in a new project.
builder="cloud-builder@$PROJECT.iam.gserviceaccount.com"
g iam service-accounts describe "$builder" >/dev/null 2>&1 || g iam service-accounts create cloud-builder
g projects add-iam-policy-binding "$PROJECT" --member "serviceAccount:$builder" --role roles/cloudbuild.builds.builder --condition None >/dev/null

# Whoever has an invite's address can join, so it is kept out of the log of requests.
if ! g logging sinks describe _Default --format 'value(exclusions.name)' | grep -q invites; then
  g logging sinks update _Default --add-exclusion 'name=invites,filter=httpRequest.requestUrl:"invite" OR httpRequest.referer:"invite"'
fi
echo "Ready for deploy.sh"
