declare namespace Cloudflare {
  interface Env {
    BLOBS: R2Bucket;
    DB: D1Database;
    PROJECTS: DurableObjectNamespace;
  }
}
