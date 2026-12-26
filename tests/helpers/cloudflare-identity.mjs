// Test-only pins. The operator account must never influence an offline test.
process.env.ARC_CLOUDFLARE_ACCOUNT_ID = "f".repeat(32);
process.env.ARC_CLOUDFLARE_WORKERS_SUBDOMAIN = "arc-fixture";
