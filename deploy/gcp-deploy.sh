#!/usr/bin/env bash
# Deploy (or update) VeloArch on Google Cloud Run: a public link protected by the app's own login (one shared
# user name and password, HTTP Basic). The password is set once (setup step 6 at the bottom) and kept on every deploy.
#
#   ./deploy/gcp-deploy.sh            build the image on Cloud Build and deploy it
#   ./deploy/gcp-deploy.sh --no-build redeploy the last image (e.g. after changing settings below)
#
# Layout: one Cloud Run service (max 1 instance, scales to zero), data in a private Cloud Storage bucket mounted at
# /data, image in a private Artifact Registry repository (it contains the confidential AIrchitec engine).
set -euo pipefail

PROJECT="${PROJECT:-rigoletto-veloarch}"
REGION="${REGION:-europe-west1}"
SERVICE="${SERVICE:-veloarch}"
BUCKET="${BUCKET:-rigoletto-veloarch-data}"
RUNTIME_SA="veloarch-run@${PROJECT}.iam.gserviceaccount.com"
TAG="${TAG:-$(git rev-parse --short HEAD)}"
IMAGE="${REGION}-docker.pkg.dev/${PROJECT}/veloarch/veloarch:${TAG}"

cd "$(dirname "$0")/.."
git submodule update --init external/airchitec   # the exploration engine must be in the image

if [[ "${1:-}" != "--no-build" ]]; then
  gcloud builds submit --project "$PROJECT" --region "$REGION" --config deploy/cloudbuild.yaml \
    --substitutions "_TAG=${TAG},_COMMIT=$(git rev-parse --short HEAD)"
fi

gcloud run deploy "$SERVICE" --project "$PROJECT" --region "$REGION" --image "$IMAGE" \
  --service-account "$RUNTIME_SA" --port 5001 --cpu 2 --memory 8Gi --no-cpu-throttling --cpu-boost \
  --min-instances 0 --max-instances 1 --concurrency 80 --timeout 3600 --execution-environment gen2 \
  --add-volume "name=data,type=cloud-storage,bucket=${BUCKET},mount-options=uid=10001;gid=10001;file-mode=644;dir-mode=755" \
  --add-volume-mount volume=data,mount-path=/data \
  --update-env-vars "^@^VELOARCH_DATA_DIR=/data@VELOARCH_WORK_DIR=/tmp/veloarch@VELOARCH_ALLOWED_HOSTS=*.run.app@FORWARDED_ALLOW_IPS=*@AIRCHITEC_DSE_PROFILE=test" \
  --no-iap

gcloud run services describe "$SERVICE" --project "$PROJECT" --region "$REGION" --format 'value(status.url)'

# ---------------------------------------------------------------------------------------------------------------
# One-time setup (done for rigoletto-veloarch). Steps 1-4 and 6 need the Editor role; step 5 needs an admin
# (roles/run.admin or Owner) because it changes who may call the service.
# 1. gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com \
#      iam.googleapis.com cloudresourcemanager.googleapis.com
# 2. gcloud artifacts repositories create veloarch --repository-format=docker --location=europe-west1
# 3. gcloud storage buckets create gs://rigoletto-veloarch-data --location=europe-west1 \
#      --uniform-bucket-level-access --enable-hierarchical-namespace --public-access-prevention
# 4. gcloud iam service-accounts create veloarch-run
#    gcloud storage buckets add-iam-policy-binding gs://rigoletto-veloarch-data \
#      --member=serviceAccount:veloarch-run@rigoletto-veloarch.iam.gserviceaccount.com --role=roles/storage.objectUser
# 5. Make the link reachable without a Google account (the app's login still protects it):
#      gcloud run services update veloarch --region=europe-west1 --no-invoker-iam-check
# 6. The shared login (change the password the same way; everyone then uses the new one):
#      gcloud run services update veloarch --region=europe-west1 \
#        --update-env-vars VELOARCH_AUTH_USER=rigoletto,VELOARCH_AUTH_PASSWORD=<a long random password>
