# #18 dedicated LOCAL S3-compatible Object Lock provider for development tests only.
# Versity S3 Gateway (Apache-2.0), pinned by digest; posix backend with versioning and internal IAM.
# It runs on the developer host: it is NOT an independent, host-loss-proof or production target.
FROM versity/versitygw:v1.12.0@sha256:6c597c8e9f7aa4ea25ebc1c414349949d1b385a08eac84705e1ec2a876bb8158
LABEL org.vetscribe.purpose="archive-object-lock-test-fixture" org.vetscribe.synthetic="true"
# ROOT_ACCESS_KEY / ROOT_SECRET_KEY are random synthetic values supplied by scripts/test-archive.js at run time.
ENTRYPOINT ["/bin/sh", "-c", "mkdir -p /data/gw /data/ver /data/iam && exec versitygw --quiet --health /health --admin-port :7080 --iam-dir /data/iam --iam-cache-disable posix --fsync --versioning-dir /data/ver /data/gw"]
